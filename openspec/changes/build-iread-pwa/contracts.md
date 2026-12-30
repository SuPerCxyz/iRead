# 共享实现契约

本文是各实现Agent的共同接口输入。最初设计阶段仅交付文档、尚无端点/迁移/测试，是历史状态；当前已有API与阅读器实现，实际运行/验收状态以根README和tasks为准，本轮四项修订见文末2026-11-10章节。产品行为以10个能力spec为准，实施顺序以唯一tasks为准。用户已确认sidebar-07+shadcn官方组件替换iRead业务内容且保留动态阅读设置；默认样式固定来源、等价集中，用户参数边界见[ui-design](ui-design.md)，本文不另造视觉表。

> 状态注记（2026-11-10）：阶段1–8代码已实现，当前验收以根 README 与 tasks.md 为准；以下保留设计基线。

## 1. 通用协议与身份

| 项目 | 约定 |
|---|---|
| API根 | `/api/v1`；同源JSON接口，字段camelCase；书籍资源/Range为二进制例外 |
| 成功 | `{"data": ...}`；分页列表额外`meta:{nextCursor,total}`，total可以null，不能伪造计数 |
| 失败 | `{"error":{"code":"稳定机器码","message":"可理解的中文","requestId":"非敏感关联ID","details":{}}}`；details仅按错误白名单返回 |
| ID | bookId/taskId/uploadId/resourceId为不透明稳定字符串；不含宿主路径、密码或会话凭据 |
| 版本 | schemaVersion为整数；revision/baseRevision为十进制字符串，避免JS大整数精度丢失；fileVersion为服务端验证的原件SHA-256小写十六进制 |
| 时间 | updatedAt等为UTC的RFC3339时间；进度以服务端提交时间与 revision 对账，客户端时间不能单独决定进度胜负；最后关闭按第 19 节的实际事件时间归并 |
| 输入 | 拒绝未知字段/无效枚举/非有限数/错误版本；每个端点限定body大小，上传使用独立流式限额 |
| 响应 | JSON明确Content-Type；受保护API使用no-store；错误不泄露SQL/堆栈/磁盘路径；不把未知API或资产404改成SPA200 |

JSON端点统一错误表：400 `invalid_request`，401 `unauthenticated`，403 `forbidden`/`invalid_origin`，404 `not_found`，409 `revision_conflict`/状态冲突，412 `precondition_failed`（声明支持If-Match的操作），413 `payload_too_large`，415 `unsupported_media_type`，422 `invalid_file`/`unsupported_locator`，429 `rate_limited`，503 `storage_unavailable`/`parser_unavailable`，500 `internal_error`。限流/可重试故障可带Retry-After，不无限重试。Range的206/304/416按协议，不套成功JSON包裹。

新增公共字段、状态语义或不兼容变化必须同步本契约、spec和调用方；不能由两个Agent各建一种协议。未来依赖锁定版本须重新核对官方文档，不沿用已经清理的试装结果作为事实。

## 2. 单管理员会话与资源安全

| 方法与路径 | 输入 | 成功/失败与规则 |
|---|---|---|
| GET `/auth/status` | 无 | 200 `{initialized,authenticated,csrfToken,csrfExpiresAt,setupTokenRequired,passwordConfigured,oidcEnabled?,oidcConfigError?,profile?}`，为预认证或认证状态提供绑定上下文的 CSRF 令牌。有效配置即返回 `oidcEnabled:true`，空库也可登录。配置错误返回 `oidcConfigError:true`。密码可用性由 passwordConfigured 标识。 |
| GET `/auth/avatar` | 当前有效会话 | 仅返回本次会话对应的 PNG，禁止缓存。无会话 401，缺图 404。 |
| POST `/auth/setup` | `{password}`及CSRF头；配置安装令牌时另需 `{setupToken}` 或 `X-Setup-Token` | OIDC 启用或配置错误时拒绝初始化。201完成唯一管理员初始化并返回认证状态/新csrfToken；未配置令牌时仅回环地址，配置后必须提供正确令牌（错误403 `setup_token_invalid`）；并发仅一个成功，其余409 |
| POST `/auth/password` | `{password}`、有效管理员会话和 CSRF | 仅限首次补设，200 `{passwordConfigured:true}`，已有密码 409 `password_already_set`，校验与 setup 相同。 |
| POST `/auth/login` | `{password}`及CSRF头 | 200认证状态/新csrfToken并建立Cookie；凭据错误401、限流429；不增加用户名体系 |
| POST `/auth/oidc/start` | `{returnTo}`、同源、预认证 Cookie 和 CSRF 头 | 发起与浏览器绑定的短时授权，返回 `data.authorizationUrl`。已设本地密码时可改用密码登录。 |
| GET `/auth/oidc/callback` | 授权码及 state，携带原预认证 Cookie | 仅当一次性授权和配置的管理员身份验证通过才原子创建缺失的管理员并签发 `iread_session`，并以 303 返回安全的同源应用入口。失败提供固定提示。 |
| POST `/auth/logout` | CSRF头 | 204；撤销会话并过期Cookie；无会话但具备有效预认证CSRF上下文时仍204 |

已认证响应的 `profile` 为 `{method:"oidc"|"password"|"development"|"unknown",name?,preferredUsername?,avatarUrl?}`。展示优先使用 preferredUsername，其次 name，缺失时使用管理员等身份回退。avatarUrl 只允许同源固定路径 `/api/v1/auth/avatar`。不把资料写入浏览器持久存储，注销后清除。

密码采用成熟库的安全散列及独立随机salt，不在前端源码、URL、日志或本地存储中保存密码/会话Token。生产仅HTTPS，Cookie为Secure、HttpOnly、SameSite，限制Path/Domain范围；登录刷新会话标识，设置绝对/空闲到期。开发本机例外不能自动延伸成公网部署授权。初始化保护必须在首次公网暴露前完成，不能让任意访客抢先设管理员密码。

CSRF协议：客户端先GET auth/status；未登录时创建短期预认证HttpOnly Cookie上下文，已登录用当前会话，JSON返回绑定该上下文的csrfToken/到期时间。所有非只读操作POST/PUT/DELETE（含setup/login/logout、上传、任务、书签和清理）发`X-CSRF-Token`，验证Cookie绑定/有效期/可信Origin；`Origin:null`拒绝。setup/login不免校验，成功后轮换会话和令牌，前端只在内存持有、过期重新GET，不写URL/日志/本地存储。代理来源仅信明确配置；SameSite不是唯一防线，不开放任意CORS。

该认证/CSRF契约是阶段2接入真实资源前的完整产品门禁。阶段1尚未鉴权的开发骨架只能回环地址访问基础外观/健康，不能接入原件、上传或远程使用，也不能把本机开发例外当作完整API鉴权已完成。预认证CSRF上下文在登录后销毁并创建新会话，不能直接升级匿名会话。[OWASP登录CSRF说明](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#possible-csrf-vulnerabilities-in-login-forms)

资源/原件/缩略图/目录/任务/设置/进度均执行相同会话与书籍归属检查，不能依靠“URL难猜”。受保护原件不放公开静态目录。认证失败停止预取并保留待同步状态，明确引导重新登录，不把错误当空书库。

主动退出撤销可读正文和本机离线资源入口并停止会话任务。未同步进度及偏好保留未确认状态，可等待重新认证后处理非可读队列。离线授权只可按第 23 节打开已下载书，不能创建管理员会话，也不能把已知失效的会话当作离线有效。

## 3. 端点总表与实施阶段

| 阶段 | 方法与路径 | 输出/用途 |
|---|---|---|
| 1 | GET `/healthz`（API根外） | 无敏感信息的就绪结果；真实检查存储，不以进程存在代替就绪 |
| 1 | GET `/health` | `{data:{status,version}}`，失败503；不输出磁盘路径 |
| 1/3 | GET/PUT `/settings/{group}` | group限定appearance/library/reader；分组独立revision，防止无关设置互相冲突 |
| 2 | GET `/books` | 书库分页、搜索、筛选、排序；真实数据 |
| 2 | GET `/books/{bookId}` | 详情、原格式/大小/可读状态、元数据、最近进度摘要；不读取整本内容 |
| 2 | PATCH `/books/{bookId}` | JSON `{title}` 修改显示书名，并同步重命名磁盘原件；成功返回完整详情 |
| 2 | GET/HEAD `/books/{bookId}/download` | 下载当前登记原件；文件名=显示书名+原扩展名，支持 Range/HEAD |
| 2 | POST `/uploads` | 预留单文件上传意图；批量由客户端以有界队列组合 |
| 2 | PUT `/uploads/{uploadId}/content` | 整文件流式上传；非断点续传 |
| 2 | GET `/uploads/{uploadId}` | 上传阶段/对应原件/后台任务状态 |
| 2 | POST `/uploads/{uploadId}/cancel` | 只取消尚未保存原件的上传，不是删除图书 |
| 2 | GET `/tasks/{taskId}` | 后台索引/元数据/缩略图/缓存清理状态 |
| 2 | POST `/tasks/{taskId}/retry` | 仅可重试终态任务重新排队，受revision保护 |
| 2 | POST `/tasks/{taskId}/cancel` | 取消未完成派生任务，保留已保存原件 |
| 3/4/6 | GET `/books/{bookId}/manifest` | 当前fileVersion、能力、目录与格式资源入口 |
| 3/6 | GET `/books/{bookId}/versions/{fileVersion}/resources/{resourceId}` | 已索引且归属该书的章节/附件/漫画页；不接收任意文件路径 |
| 4 | GET/HEAD `/books/{bookId}/versions/{fileVersion}/content` | PDF原始字节读取与Range；阅读所需流接口，不代表原件下载产品入口 |
| 3 | GET/PUT `/books/{bookId}/reader-overrides` | 按 `profile=web` 或 `mobile` 读写稀疏单书覆盖、解析后的值及字段来源；两 profile 共享条件 revision 写入 |
| 3–5 | GET/PUT `/books/{bookId}/progress` | 当前原件版本的格式locator，条件revision写入 |
| 3/4/6 | GET/POST `/books/{bookId}/bookmarks` | 基础定位书签列表/创建，按格式接入稳定locator |
| 3/4/6 | DELETE `/books/{bookId}/bookmarks/{bookmarkId}` | 仅移除书签记录，If-Match保护；不是图书删除 |
| 5 | GET `/cache/usage` | 服务端派生缓存用量/状态；浏览器缓存用量由本机读取再展示 |
| 5 | POST `/cache/clear` | 仅阅读派生缓存清理，202任务结果，绝不删除原件/进度/偏好 |

除`/healthz`外路径均相对`/api/v1`。原件下载与显示书名编辑见 4.1，阶段 14 的单书手动元数据见第 18 节。图书删除、格式转换和上传断点续传仍不属于已确认范围。尚未实现端点不可在UI中伪装已可操作。

## 4. 书库查询与存储模型

`GET /books`参数：`q`、`format`、`readingState`、`sort`、`cursor`、`limit`。q按标题/作者检索，format为受支持格式标识，readingState为unread/reading/finished，sort为recent-added/recent-read/title；游标必须绑定筛选/排序组合，limit有服务端上限。筛选变化重置游标，前端保留每个书库地址的滚动/搜索上下文。封面返回受限缩略图入口，不直接把原图当书架封面。

首页最近阅读由第 19 节的独立查询提供。

| 实体 | 最少字段与约束 |
|---|---|
| books | id、displayTitle、format、status、createdAt、updatedAt；status为indexing/ready/unsupported/error，不能仅凭上传HTTP成功标可读 |
| book_files | bookId、原始文件名/扩展名、sha256、byteSize、内部存储引用、createdAt；当前每书一个原件即可，hash/大小可核验，存储引用不暴露给客户端；显示书名编辑后展示名与存储引用同步更新，sha256 不变 |
| book_metadata | bookId、title、authors、subtitle、coverResourceId、索引版本/提取状态；可手动维护的字段和标记见第 18 节，显示书名由 `PATCH /books/{bookId}` 维护 |
| app_settings | group、schemaVersion、value、revision、updatedAt；每组一行，持久化默认/用户值来源可区分 |
| book_reader_overrides | bookId、fileVersion、schemaVersion、稀疏overrides、revision、updatedAt；不拷贝全局快照 |
| reading_progress | bookId、fileVersion、format、locatorType、locatorPayload、progressPercent、updatedAt、revision；位置与样式版本分离 |
| background_tasks | id、kind、bookId可空、state、attempt、revision、progress、error、createdAt、updatedAt；有并发和超时限制 |
| bookmarks | bookmarkId、bookId/fileVersion、format、locatorType/payload、基础label、revision、createdAt/updatedAt；基础创建/列表/跳转/移除，复杂管理/高亮P1 |
| upload intents | uploadId、clientUploadId、fileName、expectedSize、state、temporaryRef、bookId/taskId可空；可独立表或受约束任务记录，不加多租户模型 |

SQLite迁移版本化并使用事务；启用外键、busy_timeout及适合部署的WAL。三个存储根`/data/books`、`/data/db`、`/data/cache`可配置，规范化后不得相同/相互包含，不允许缓存清理或静态路由越界。配置失败阻止启动而非默默换目录。备份停止写入或使用经验证的一致性机制，不能只拷贝活跃WAL库主文件就宣称备份完整。

最小BookDTO：`{bookId,title,authors:[],format,byteSize,status,cover,progress,readingCapabilities,createdAt,updatedAt}`；cover为null或`{href,mediaType,width,height}`，href指向该书经认证的受限派生资源，未提取时返回null而非假封面。progress为null或`{progressPercent,updatedAt}`。readingCapabilities为`{canRead,unavailableReason,features:[]}`，features只列已实现且格式实际支持的目录/搜索/设置等能力，不能给PDF字体能力。GET books返回200 `{data:BookDTO[],meta:{nextCursor,total}}`；空库是空数组，未实现服务不是假空库。GET book详情200在BookDTO上增加`fileVersion,originalFileName,extension,metadata,indexTaskId`，无记录404；这些信息不触发整本内容读取。

### 4.1 原件下载与书名编辑

**下载**：`GET/HEAD /books/{bookId}/download` 要求有效会话；GET/HEAD 不要求 CSRF。响应为当前登记的原件字节，`Content-Type` 取 `book_files.media_type`（空则`application/octet-stream`），`Content-Disposition: attachment`，文件名为`displayTitle + "." + extension`；使用 `mime.FormatMediaType` 编码，中文/非ASCII名走`filename*`。响应带强`ETag: "<sha256>"`、`Cache-Control: private, no-cache`、`Accept-Ranges: bytes`；GET/HEAD/Range/304由标准库`ServeContent`处理，HEAD只描述完整表示。文件名必须替换`/ \ : * ? " < > |`、NUL与控制字符，折叠空白并去掉首尾点和空格；空结果用`book-<bookId>`，扩展名小写。未知书/文件缺失404，未认证401，方法非GET/HEAD返回405且`Allow: GET, HEAD`；登记大小与实际文件不一致等存储异常返回503 `storage_unavailable`，错误体不包含绝对路径或SQL。该端点与PDF `/versions/{fileVersion}/content`相互独立，后者header语义不变。

**书名编辑**：`PATCH /books/{bookId}`，请求体为严格JSON `{"title":"..."}`，最多64 KiB，只接受`title`；要求CSRF与同源校验。`title`服务端trim后必须为1–500个Unicode字符，拒绝NUL、控制字符与非法UTF-8；空/纯空白/超长/控制字符/非法UTF-8/未知字段/类型不符等**语义校验**统一返回422 `invalid_request`，`details`至少含`field`与`reason`（如`title/required`、`title/too_long`、`title/control_character`、`title/invalid_utf8`、`title/invalid_type`、`extra/unknown_field`）；JSON语法错误返回400，超限413 `payload_too_large`，非JSON Content-Type仍为415 `unsupported_media_type`。未知书404；`books.status=indexing`返回409 `state_conflict`、`details.reason=index_in_progress`，避免与索引读取原件竞争；允许书名重复。成功200返回完整BookDetail。

服务端把`book_files.storage_rel_path`原子重命名为`bookId/<安全书名>.<原扩展名>`：安全规则同上并UTF-8截断到约200字节；目标已存在时追加` (2)`、` (3)`…，绝不覆盖其他文件，保留原权限。随后在一个事务内更新`books.display_title`、`books.updated_at`、`book_files.original_file_name`与`book_files.storage_rel_path`；文件移动成功而数据库失败时把文件移回旧路径并返回500。`fileVersion`仍是内容SHA-256，不因改名变化；所有阅读、下载、重索引读者只使用数据库登记的`storage_rel_path`，不得从SHA重新拼`<sha>.<ext>`。上传初始命名仍为`bookId/<sha256>.<ext>`，旧书保持哈希名直到显式改名，不做批量迁移。改名与下载在服务内串行化，下载要么打开旧路径要么打开新路径，不返回瞬时404。

## 5. 上传、后台任务与原件边界

预留请求：`POST /uploads`输入`{clientUploadId,fileName,byteSize}`，201返回`{uploadId,state:"awaiting-upload"}`。clientUploadId是同一次文件选择意图的稳定随机ID；重发同意图且元信息相同返回已有记录，不重复建书；复用ID但文件名/大小冲突返回409。客户端需持有uploadId，不能仅依赖丢失的最后一次HTTP响应。

`PUT /uploads/{id}/content`发送原始字节流，声明实际字节长度；服务端写隔离临时文件并流式计数/计算SHA-256，不把整文件读入内存。上传意图状态为`awaiting-upload → uploading → stored或duplicate`，中断/校验失败为`failed`，主动取消为`cancelled`，未完成意图可按明确时限`expired`。stored/duplicate/cancelled/expired为终态。客户端发送进度与服务端验证/解析进度分开展示，不将网络100%称为已可阅读。

- 上传中断后整文件重试，丢弃旧临时字节；本方案没有offset、chunk提交或断点续传承诺。并发写同uploadId返回409，重试前查询意图状态。
- 网络响应丢失时先GET意图；已stored使用已持久化的bookId/taskId，不能再次覆盖原件。hash命中已有书籍时持久化终态duplicate，bookId和duplicateOfBookId均为已有书籍ID、taskId为null（不新建任务），content请求200返回该意图；GET必须重现同一结果。filename/size只是早期筛查，不替代服务端hash。
- 保存前校验扩展名、真实MIME/容器、大小、归档路径/链接/条目数/解压量/压缩比/图片像素及超时内存预算。拒绝路径穿越、ZIP bomb、危险链接和超限内容，安全失败不进入可读原件目录。
- 安全通过后原子保存原始扩展名/原始字节并事务登记，再排元数据/封面/目录任务；202返回stored意图，表示原件和数据库登记均完成、任务已接收，不表示解析成功。文件重命名与SQLite提交不是同一事务，须有可恢复提交记录：崩溃后按hash核验并完成登记或隔离未完成文件，不能丢原件或创建假ready记录。
- 已允许导入的书籍格式若暂不支持阅读、受DRM限制或解析失败，原件保留且明确不可读状态；真正危险/错误类型上传可以拒绝。支持格式清单与大小/归档预算在实现配置和错误中明确公布，不靠文件扩展名猜安全。
- 取消与原件最终提交通过同一意图状态锁/提交检查互斥；取消先赢则不能再stored，提交先赢则取消返回409 `upload_completed`。取消awaiting/uploading/failed只清该临时文件，200返回cancelled意图；再次取消仍200。stored/duplicate不可取消，不能借取消删除原件；其派生任务可另行取消。

上传GET与content/cancel返回统一UploadDTO：`{schemaVersion:1,uploadId,clientUploadId,fileName,expectedSize,bytesReceived,state,bookId,duplicateOfBookId,taskId,error,createdAt,updatedAt}`，未产生的关联字段为null，error为null或`{code,message,reason?,retryable}`；reason为失败稳定原因，仅已知时出现，与错误包络的`details.reason`一致；GET成功200、缺记录404。预留201也返回同DTO；同clientUploadId再次预留返回200既有DTO。对failed重试content会从零写临时文件；终态重复content返回409并提示GET，不能自动新建意图。

后台任务state为`queued/running/succeeded/failed/cancelled`，progress为`{phase,completedUnits,totalUnits}`，未知totalUnits为null。TaskDTO为`{schemaVersion:1,taskId,kind,bookId,state,attempt,revision,cancellationRequested,progress,error,createdAt,updatedAt}`；error为null或`{code,message,retryable}`。GET200返回TaskDTO、未知404；retry输入`{baseRevision}`，仅failed或cancelled且retryable时202返回attempt递增的新queued DTO；过时/在途重复409。

cancel输入`{baseRevision}`；queued/running时202返回cancellationRequested=true的DTO，worker在提交前检查，最终为cancelled；已cancelled同revision返回200，已成功或不允许取消返回409。取消接受与成功提交互斥，不能先接受取消又让迟到worker提交成功。索引取消后book转error、原因index_cancelled、retryable=true，保留原件，不永久indexing；retry事务将书籍重新indexing并排任务，成功再ready。执行有界并发/资源上限/超时和故障隔离。

## 6. Manifest与格式资源

共同manifest字段为`{schemaVersion,bookId,fileVersion,format,readingCapabilities,toc,formatData}`。不可读书籍返回明确`book_not_readable`及索引/解析状态，不能传空manifest冒充已打开。统一状态门禁：`ready`且元数据未标记`unsupported/failed`→200且`canRead=true`；索引未就绪→200、`canRead=false`、`unavailableReason=not_ready`；索引失败→409 `index_failed`；EPUB DRM/unsupported→409 `drm_protected`；CBZ unsupported→409 `unsupported_archive`；PDF加密→409 `pdf_encrypted`。CBR的`status=error`→409 `index_failed`，上传期`status=unsupported`仍交给真实RAR解析，可解析→200，解析失败→409真实原因。resourceId来自已验证索引，客户端URL由服务端生成；解析时拒绝穿越/绝对宿主路径/危险协议和未经批准的外部资源，不把用户输入拼Shell或SQL。

| 格式 | formatData与读取边界 |
|---|---|
| EPUB2/3 | spine有序章节资源ID、资源mediaType/入口、内部目录与链接映射；仅取当前/有限附近HTML、CSS、图片、字体，不提供要求整本Blob的默认打开路径 |
| PDF | version固定的contentHref、byteSize、强ETag；PDF.js经URL/独立Worker读取，页面Canvas/文字/注释对象留在格式适配层 |
| CBZ/CBR | pageCount、自然排序page序号→resourceId/尺寸/允许图片变体；只取当前/有限邻页，不要求客户端下载整包；两格式均为首完整版本必需 |

图片变体只能选服务器允许的派生档位，不接收无限任意尺寸生成请求；原件hash不因缩图或索引变化而改变。派生资源带索引/生成版本，旧版本不能污染新资源缓存；索引重建不将稳定locator静默解释成错误章节。

Foliate必须先锁定revision、验证官方自定义chapter/resource loader和章节网络spike；若只能整体取书，则另做资源适配，不能以统一封装降低按需目标。EPUB内容在受限/隔离环境运行，应用/解析器与出版物活动内容的权限分开；WebKit若需allow-scripts，不能只看sandbox属性便声称安全。

内容消息只接受指定iframe/worker实例、当前会话generation/nonce及严格类型白名单；`origin="null"`本身不构成可信身份。禁止内容读取Cookie/主DOM/任意API、任意网络和顶层导航；如需可信引擎脚本，必须验证出版物脚本无法借用其权限。恶意内容/链接/脚本测试先于EPUB接入，无法证明则阻止该加载方式。

### 6.1 在线文档预览

书库 `format` 新增 `md`、`txt`、`docx`、`doc`、`rtf` 与 `odt`。`.md` 和 `.markdown` 都归为 `md`，原件记录和下载继续使用实际扩展名。可预览文档通过 `readingCapabilities.canPreview` 呈现，仍按原有阅读器清单解释 EPUB、PDF、CBZ 和 CBR 的 locator、进度、书签与离线能力。

| 方法与路径 | 规则 |
| --- | --- |
| GET `/books/{bookId}/document-preview` | 返回当前原件版本、格式、预览 `kind` 与认证 `contentHref`。Office 提供派生版本、字节数和页数。索引中、失败或派生缓存待重建返回可区分的状态。 |
| GET/HEAD `/books/{bookId}/versions/{fileVersion}/document-preview` | 读取当前原件对应内容，Office URL 含派生版本参数。Office 使用派生 PDF 的强 ETag，支持 Range。文本以有界 UTF-8 返回。原件下载继续走 `/books/{bookId}/download`。 |

文字预览的同一版本化 URL 另支持认证 GET 查询 `line`、`chunk` 或 `excerpt`，每次一个参数。`line` 和 `excerpt` 使用从 1 开始的源行号，`chunk` 使用从 0 开始的内容窗序号。`line` 返回可定位到所选行的内容窗，`chunk` 返回指定内容窗。内容窗返回当前书籍、原件版本、内容种类、窗序号、总窗数、总行数、源行范围及有界内容。`excerpt` 返回独立的有界原文片段和截断状态。空正文有可用的空窗。版本变化、无效或不适用的窗口请求返回可区分错误。不带窗口参数的请求保持完整文本兼容性，原件下载和 Office Range 合同保持原样。阶段 44。

## 7. PDF原件与HTTP条件请求

顺序为会话/书籍/路径校验→选定原件版本与强ETag→HTTP前置条件→Range处理。成功内容保持原始字节，不透明压缩、不JSON/Base64包裹，文件句柄流式读取；对原件/派生版本失配返回明确404/409状态，不能悄悄切到另一文件。

| 请求 | 预期 |
|---|---|
| GET，无Range | 合法200流；该协议支持不意味着PDF首次打开应无条件全量请求 |
| HEAD | 无body，完整表示的长度/类型/ETag/Accept-Ranges；Range只定义于GET，不能把HEAD当分页传输 |
| GET `Range: bytes=0-65535`，文件足够大 | 206、Content-Range为准确起止/总长、Content-Length=65536、Accept-Ranges: bytes，body逐字节一致 |
| 合法后缀/开放区间 | 返回符合所选原件长度的206；不会越界读取或扩大为随意整本预取 |
| 有效但不可满足区间 | 416，Content-Range含`bytes */总长度`；不得返回SPA HTML |
| 多段范围 | 使用标准库或等价合规multipart/byteranges；滥用/超预算按明确协议策略拒绝或忽略，不把所有合法多段一概当越界 |
| If-None-Match命中 | 对GET/HEAD按规范304，无表示body；条件先于Range处理 |
| If-Match不满足 | 412；这是HTTP前置条件失败，与JSON设置的baseRevision冲突409分开 |
| If-Range强校验命中 | 执行可满足的Range；不匹配时忽略Range并按200处理，客户端版本检查不能因此悄悄续接错误字节 |

ETag/Last-Modified及条件判断以[RFC9110 §13–14](https://httpwg.org/specs/rfc9110.html#conditional.requests)为依据。标准允许某些请求回200，PDF客户端仍必须使用正确URL/版本/Range策略并验证初始与远跳下载量，不能因服务端支持206便声称按需成功。选定Go标准库处理后仍需测200/206/304/412/416、条件组合、字节一致性和代理行为。

## 8. 设置模型、继承与条件写入

分组值统一记录为`{schemaVersion:1,revision:"17",updatedAt:"UTC时间",value:{...}}`；PUT输入`{schemaVersion:1,baseRevision:"17",value:{...}}`。成功以事务比较并生成新revision；409返回当前revision及允许读取的current记录，不写入任何字段。缺baseRevision为400，不把缺省修订当强制覆盖；服务端时间与revision不可由客户端伪造。

| 实体 | 必须承载的业务字段（具体视觉值来自最终模板/格式能力） |
|---|---|
| AppAppearanceSettings | themeMode、lightPreset、darkPreset、强调色、密度、页面宽度、导航紧凑度；浅深两侧支持 pearl、mist、rice、sage、ink、wisteria、rose、oat、celadon；旧单侧预设保留，未写入默认 system + pearl/pearl，已存 template 保留中性外观，详见 ui-design 第 10 节 |
| LibraryViewSettings | 网格/列表、封面密度、作者/百分比/格式/副标题显隐、封面比例/圆角、卡片间距 |
| ReaderGlobalSettings | 按reflow/pdf/comic分组的阅读默认值；只对支持格式启用字段，不含设备预加载档位 |
| BookReaderOverrides | 按同结构存稀疏覆盖字段，缺字段=继承；null不被悄悄解释为恢复默认 |

原文P0的用户自定义强调色/阅读颜色及即时调整已随方案1确认保留；“不要自定义样式”禁止开发者任意改变默认皮肤，不禁止用户显式设置。ui-design第10节统一可用preset/token、用户参数范围、默认继承和对比度规则；前后端消费同一版本化定义，非法输入不应用、不保存，禁止分散设计常量。

服务端对同一请求中同时显式给出的`#rrggbb`颜色对执行WCAG 2.1校验：`reflow.text`/`reflow.background`、`reflow.link`/`reflow.background`、`reflow.selection`（背景）/`reflow.text`（前景）对比度均须≥4.5:1；预设名、`inherit`及未同时给出的继承值不在服务端计算。不足返回422 `invalid_request`，`details`含`field`、`pair`、`foreground`、`background`、`ratio`、`minimum`；保存和读取边界都拒绝非法值，不静默应用。

文字字段至少fontFamily/publisherFont、fontSize/weight、lineHeight、paragraphSpacing、textIndent/align、horizontal/verticalMargin、maxWidth、pagination/scroll、columns、animation、background/text/link/selection、publisherCSSMode；PDF分layoutMode(single/continuous/horizontal)与zoomMode(fit-width/fit-page/manual)，manualScale存比例，fit的effectiveScale仅计算；另有gap/background，双页P1。PDF无显式覆盖时默认`zoomMode="manual"`、`manualScale=1.0`（100%），`fieldSources`标`built-in`；旧数据或旧客户端提交的`fit-width`仍原样读取、不自动改写。服务端保留已废弃的toolbarVisible字段仅用于旧JSON兼容校验，前端不再读取、发送或据此渲染中间工具栏。漫画有direction、single/double/continuous、fit-screen/fit-width/original、gap/background。PDF不伪改内嵌字号/行高，反色默认关闭并提示失真。

设备预加载值不是三级阅读偏好的字段：只写本机`iread.device-preferences.v1`的schemaVersion/preloadProfile，按origin/浏览器存储分区生效；服务器全局reader和单书overrides拒绝该字段，避免跨设备覆盖。各端可选不同档，失败保留会话内选择；详见ui-design第10节。

settings组使用本节value包络；单书覆盖使用明确的领域DTO例外：`GET/PUT`按查询参数`profile=web|mobile`返回该视口的稀疏覆盖与继承结果，省略`profile`默认`web`，非法值422 `invalid_request`且`details.field=profile`。GET返回200 `{data:{schemaVersion:1,bookId,fileVersion,profile,revision,updatedAt,overrides,effectiveValues,fieldSources,globalRevision,builtInVersion}}`，fieldSources逐字段为built-in/global/book。尚无覆盖时overrides为空对象、revision为"0"、updatedAt为null；effectiveValues仍按当前默认解析。全局reader设置仍只有一份，单书覆盖按web（视口≥768px）与mobile（<768px）两套profile隔离。

单书存储JSON为`{"schemaVersion":1,"profiles":{"web":{...},"mobile":{...}}}`，两profile共享同一本书的revision与CAS；客户端只提交group overrides，`profiles`不是可提交字段。读取无`profiles`的旧版顶层`{reflow,pdf,comic}`时，该值作为两个profile的回退；首次按profile写入时复制到两个profile并只替换目标profile，另一profile不丢数据。旧客户端无`profile`按`web`处理，不破坏`mobile`。

PUT单书覆盖的精确输入为`{schemaVersion:1,fileVersion,baseRevision,overrides}`，无额外value层，成功200返回与GET相同DTO及新revision/updatedAt；`profile`只来自查询参数，PUT只替换该profile，另一profile与共享revision一起保留。fileVersion与该书当前原件不符409，未知/不支持字段422，过时baseRevision409且不写；字段缺省表示移除该覆盖，null拒绝，不能把effectiveValues整体写回。“恢复此书默认”提交空overrides或删选定覆盖；“设为全局默认”显式写对应全局组，不隐式删除其他书覆盖。字段同事务提交，继承全局变化只重算effectiveValues，不伪增单书revision。

客户端先应用当前选择/本地镜像，再防抖串行保存；每次编辑有本机mutation序号，迟到响应只能确认自己的序号，不能替换新预览。断网/存储失败有不同提示，保留未保存值；重新登录/联网先读服务端revision再对账，冲突显示选择而不自动改baseRevision覆盖。载入服务器值是显式放弃本地待同步编辑；重试保存保留用户意图并明确基于最新记录。布局变化按稳定locator恢复原文，不能用重排缓存的旧页号当位置。

## 9. 精准locator与同步

进度记录共同字段：`{schemaVersion,bookId,fileVersion,format,locatorType,locatorPayload,progressPercent,updatedAt,revision}`。页号统一1起算；比例/相对偏移为0–1；progressPercent为0–100仅展示，不能用于唯一定位或“最大值胜出”。所有数必须有限，页号/章节必须存在于同fileVersion的manifest。

| locatorType | locatorPayload最少内容 |
|---|---|
| epub-cfi / epub-anchor | 稳定CFI或等价文本锚点、spine资源ID/href、章节内比例；文本quote/context可作辅助，不用纯页号代替 |
| pdf-page | page、页内归一化offset、relativeViewport；zoom/layout状态可关联到独立视图偏好，不改变原文内容 |
| comic-page | page、direction、mode；与自然排序manifest一致 |

PUT progress携带baseRevision和clientMutationId。服务端原子比较；同mutationId已提交可确认已有结果，旧revision的不同意图409而非覆盖。跨端/多标签不得单凭客户端时间或更大百分比判定；故意向后阅读是合法新位置。格式/fileVersion不匹配返回422/409并要求重新加载，不能把旧位置应用到另一个原件。

基础写入体为`{schemaVersion:1,fileVersion,baseRevision,clientMutationId,format,locatorType,locatorPayload,progressPercent}`，第 21 节增加 `restart` 和 `restartRevision`。书籍未明确重读时仍用原保存和幂等摘要。bookId取路径、updatedAt/revision由服务端生成；成功200返回`{data:进度记录}`，与GET相同。首次从无记录创建使用baseRevision="0"；GET未读书籍200返回`{data:null}`，不伪造已读百分比。除revision_conflict外，非法locator为422，原件版本失配为409 `file_version_conflict`。

本地IndexedDB记录已确认快照和待同步队列，节流更新；章节切换、退出、visibilitychange/pagehide尽力立即提交，不能依赖beforeunload或承诺后台一定执行。恢复先显示可确认的最近本地位置，再与服务端对账；有冲突必须保留双方信息及明确选择，不闪回第1页。样式schema/版本单独存储，排版缓存失效不清网络资源或进度。

### 基础定位书签

BookmarkDTO为`{schemaVersion:1,bookmarkId,bookId,fileVersion,format,locatorType,locatorPayload,label,revision,createdAt,updatedAt}`，定位符校验复用本节规则，不用百分比代替。GET bookmarks可带fileVersion/cursor/limit，200 `{data:BookmarkDTO[],meta:{nextCursor}}`，默认当前原件、按createdAt降序与ID稳定排序；空列表是真空态，不造记录。

POST输入`{schemaVersion:1,fileVersion,format,locatorType,locatorPayload,clientMutationId,label?}`，新建201 `{data:BookmarkDTO}`；label缺省由章节/页码生成纯文本。同clientMutationId重试或同原件规范化locator重复创建返回200已有记录，不重复插入；未知书404、非法locator422、fileVersion冲突409。当前会话跳转消费DTO的locator，无需另设跳转API或重新打开整本书。

DELETE使用`If-Match: "<revision>"`及CSRF头，无请求body；revision作为该书签表示的强ETag约定，匹配后204移除记录，过时412不删、缺头400、已不存在204。校验会话/书籍归属优先，不能以别书bookmarkId移除记录；删除只影响书签，不影响原件/进度/偏好。初始revision为"1"，本轮不提供编辑/高亮API；读取的revision供条件移除使用。离线/失败不伪报成功，客户端保留草稿或列表并明确重试；移除失败保持条目。创建/移除后刷新对应书签查询，旧版本不可静默落到第1页。

## 10. 统一调度、缓存与事件

共享原则不强制同一资源粒度。唯一边界为openBook(bookId,fileVersion)、setVisibleLocation(location,direction,velocity)、requestVisibleResources(priority=critical)、prefetchAround(location,profile)、cancelObsoleteRequests()、getResourceFromCache(key)、saveProgress()/restoreProgress()、disposeBookSession()。location携带第9节locator和可见资源标识；profile为三档之一；velocity为有符号逻辑单位/秒，direction为forward/backward/stationary，适配器负责从像素等实际输入换算。

openBook异步返回会话身份；可见请求异步返回带资源描述/身份的句柄；prefetchAround返回可取消任务集合；cache读取返回命中句柄或null；save返回提交确认/冲突结果，restore返回已确认及待对账位置或null；dispose幂等并使该会话所有后续提交无效。取消以AbortSignal/任务cancel传递，调用方能区分cancelled与network/parse错误；在途去重的消费者取消只移除该订阅，最后一个消费者离开才取消底层请求。

- 会话身份为bookId/fileVersion/sessionGeneration；所有异步结果/worker消息含该身份与requestId，提交渲染/进度前再核对。AbortSignal表示取消，不作为用户文件损坏；dispose后拒绝迟到回写，清理监听/观察器/计时器/Canvas/ImageBitmap/Worker引用。
- 网络key包含bookId/fileVersion/resourceKind/resourceId/字节区间/派生版本；渲染key另含styleRevision/viewport/zoom/rotation。原件改变隔离旧资源；改字号只失效重排缓存，不重复下载同章节。相同在途key合并请求，不同消费者取消需引用管理，不能误杀仍可见的请求。
- 三层分别为网络资源缓存、短期渲染缓存、受限持久缓存；每层独立字节/对象/时间/LRU上限和清理职责，不能将Canvas等大对象无限放入元数据Query。
- 节省前1/后1、均衡前2/后4、极速前3/后6是候选窗口，按设备保存且依据方向/速度调整；刚离开的页有保护期以便快速反向命中。移动并发2/桌面3–4只是原文测试起点，Canvas预算另算，移动先仅当前及1–2邻页，再用性能证据校准。
- critical可见区域优先，邻近次之，远端prefetch最低；快速跳页取消/降级旧任务，停在一页不能不断扩大下载范围。失败按资源局部重试，解压/重计算移出React主线程；视口远处DOM/Canvas回收。
- 内部事件为session-opened/location-changed/resource-queued|started|hit|completed|cancelled|failed/cache-evicted/progress-saved|conflict/session-disposed；每事件包含身份、时间和必要计数，不广播秘密或完整正文。性能面板订阅低频采样，不按每像素滚动重渲染整站。

## 11. 缓存清理、PWA与安全更新

GET cache usage 报告服务端派生字节、条目和任务状态。`byKind` 由后台同一统计结果提供 `covers`、`comic`、`documents` 的 `{bytes,entries}`，无缓存时仍提供零值。总量来自相同分项。浏览器仅展示可实际测得的本机资源字节/条目和估算标识，StorageManager 整个 origin 用量不能伪装成准确阅读缓存。POST clear 输入 `{scope:"reading-derived"}`，只允许应用管理的派生区，202 返回 taskId。

清理流程：冻结/取消过期预取→推进cacheGeneration→安全删除派生条目→报告部分失败/成功→重新读取用量。迟到旧任务不得重新填回被清的generation。不能清原件、进度、单书偏好或全局设置；重新阅读可按需重建。客户端资源CacheStorage/IndexedDB仅清对应资源store，不能用清整个origin数据替代。部分失败可重试，UI不虚报零用量。

SW 预缓存仅包含版本化 Shell 静态资产、本地安装图标及阅读引擎的构建依赖。认证 API、原件/章节/页面资源及线上 Range 继续绕过通用缓存。主动下载与 PDF 本地 Range 仅依第 23 节的独立书包工作。[Workbox Range 官方说明](https://developer.chrome.com/docs/workbox/serving-cached-audio-and-video)

新SW进入waiting后只提示；用户阅读期间不自动skipWaiting或刷新，退出阅读且待保存状态已处理后由用户选择应用更新。页面/worker版本不一致时不能让旧缓存key污染新实现。iOS后台JS可能暂停，仅前台预取、后台尽力存位置、前台恢复；不能承诺持续后台下载。[vite-plugin-pwa更新模式](https://vite-pwa-org.netlify.app/guide/prompt-for-update.html)

## 12. Agent交接与验收证据

后端输出端点/状态/字段与安全路径测试；格式Agent输出资源粒度/网络记录/locator/能力声明；调度Agent输出命中/取消/内存/释放证据；前端输出真实操作→请求→状态→业务结果→反馈和模板一致性；Q独立审查。共享API/schema/样式/根配置指定唯一写入者，无读写冲突才并行。

未来必须覆盖：四格式原件hash；中断/损坏/加密/超限/恶意归档；200/206/304/412/416和代理/SW；EPUB改字号仍原段落；PDF100→101→100→99→101与10→500→20；三级设置/单书恢复；断网/退出/跨端revision；缓存清理与重建；1000–3000本书库、100/300MB PDF、30–60分钟内存释放；真实iPhone Safari/PWA与Android Chrome/PWA。报告记录环境/浏览器/样本、实测数、未验项；模拟WebKit不能替代真机。

## 官方依据与项目决定边界

- HTTP条件与Range语义：[RFC9110](https://httpwg.org/specs/rfc9110.html#range.requests)。JSON baseRevision/409、API字段和上传两步状态机是本项目决定，不冒称HTTP标准要求。
- 会话与Cookie边界：[OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)；具体库、密码参数和Cookie落地在安全阶段按版本验证，不在文档假称已配置。
- 上传验证：[OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)。项目原件/缓存/进度保护来自产品明确要求。
- Workbox部分响应限制与Vite-PWA更新资料见第11节；PDF.js和Foliate必须在接入前核对实际锁定版本及网络能力，不凭本契约宣称某库已经支持自定义loader或移动隔离。

## 阶段2实现决策（tasks 2.1–2.5）

本节是冻结后的阶段2共享实施契约，只补充原文未明确的落地细节；上文已确认的产品行为、端点语义与安全门禁继续有效。迁移文件已进入仓库，认证、上传、书库和任务 HTTP 处理已接入；数据库表存在仍不代表对应能力已验收，任何 UI 或文档不得仅凭表或端点存在宣称完整可用。字段/约束/索引的最终事实以 `server/internal/store/migrations/0002_auth.sql`、`0003_library.sql` 和下列规定为准。

### 13.1 数据库与迁移

- 沿用 `schema_migrations` 与 `app_settings`，`0001_init.sql` 不改写；新增 `0002_auth.sql`（`users`、`sessions`、`auth_contexts`）和 `0003_library.sql`（`books`、`book_files`、`book_metadata`、`background_tasks`、`upload_intents`）；`0005_upload_error_reason.sql` 为 `upload_intents` 增加可空 `error_reason`，旧行保持 NULL。
- 每个迁移文件在独立事务中执行并在同一事务登记版本；失败整文件回滚，不登记版本。重复启动只跳过已登记版本，旧库升级必须保留 `app_settings` 与既有外观数据。
- 所有时间列为 UTC RFC3339Nano 文本；API 输出仍按第1节使用 UTC RFC3339。SQLite 开启 `foreign_keys=1`、`busy_timeout(5000)`、WAL；阶段2保持单进程/单连接写入假设。
- `users.id` 固定为 `admin`，`password_scheme` 固定为 `argon2id`。`sessions.id`/`auth_contexts.id` 保存原始 cookie token 的 SHA-256 hex（64 字符，服务端生成小写），不保存原始 token。`books.id`、`background_tasks.id`、`upload_intents.id` 为 32 位 hex。
- `book_files.sha256` 为 64 位小写 hex 且全局 `UNIQUE`，同时作为该原件的 fileVersion；`book_files`、`book_metadata` 对 `books` 使用 `ON DELETE CASCADE`。`background_tasks` 对书籍级联删除，`upload_intents` 的 `book_id`/`duplicate_of_book_id`/`task_id` 不设外键，避免取消/清理时误删上传审计或原件。
- `background_tasks` 的部分唯一索引 `UNIQUE(book_id) WHERE state IN ('queued','running')` 保证同一本书最多一个活动任务；`cache.clear` 的 `book_id` 为 NULL，不占用该槽位。任务进入终态后，同一本书可再排新任务。
- 阶段2 `Store.Check` 必须实际读取所有必需表（`app_settings`、`users`、`sessions`、`auth_contexts`、`books`、`book_files`、`book_metadata`、`background_tasks`、`upload_intents`）并检查 `schema_migrations` 非空；健康检查失败只返回通用 `storage_unavailable`/`unavailable`，不得输出数据库路径、SQL 或目录结构。

### 13.2 认证、Cookie、CSRF与限流

- 密码使用 Argon2id：`m=65536 KiB, t=3, p=2`，16 字节独立随机 salt，32 字节 key，输出标准 PHC 字符串；比较使用 `crypto/subtle` 等常量时间实现。密码长度为 ≥10 个 Unicode 字符且 ≤128 字节，不裁剪、不强制大小写/数字/符号组合。
- 会话 Cookie `iread_session`：32 字节随机值的 base64url，`Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`；`IREAD_PUBLIC_ORIGIN` 为 HTTPS 或请求经 HTTPS 终止时追加 `Secure`。空闲 7 天、绝对 30 天；登录轮换会话 ID，退出撤销会话并过期 Cookie。
- 预认证 Cookie `iread_preauth` 有效期 15 分钟，属性同上，仅用于 `GET /auth/status` 建立 CSRF 绑定上下文；登录成功后销毁预认证上下文并创建新会话，不得把匿名会话直接升级为已认证会话。
- `GET /api/v1/auth/status` 公开且 `Cache-Control: no-store`：`{initialized,authenticated,csrfToken,csrfExpiresAt,setupTokenRequired}`；无会话时创建预认证上下文。`setupTokenRequired` 只表示服务端是否配置 `IREAD_SETUP_TOKEN`，不包含令牌本身。响应不得包含原始会话 ID、密码散列或内部路径。
- `POST /api/v1/auth/setup` 仅在未配置安装令牌时要求 `RemoteAddr` 回环；配置 `IREAD_SETUP_TOKEN` 后必须通过请求体 `setupToken` 或 `X-Setup-Token` 提供令牌，使用常量时间比较，缺失/错误返回 403 `forbidden`、`details.reason=setup_token_invalid`，此时允许非回环来源。成功 201；已初始化返回 409 `already_initialized`，并发 setup 只允许一个成功。反向代理/容器部署必须设置令牌，或在初始化完成前确保 setup 外部不可达；令牌不得写入 URL、日志或响应。`POST /api/v1/auth/login` 未初始化返回 409 `not_initialized`，密码错误返回 401 `unauthenticated`；`POST /api/v1/auth/logout` 成功 204，无会话但持有有效预认证 CSRF 上下文时仍返回 204。
- CSRF：所有非只读方法（含 setup/login/logout、上传、任务、书签、设置、清理）必须带 `X-CSRF-Token`。服务端校验 Cookie 绑定、令牌 hash、有效期与 `Origin`；`Origin:null` 拒绝。校验失败返回 403 `forbidden`，`details.reason` 为 `csrf_invalid` 或 `csrf_expired`；来源不可信返回 403 `invalid_origin`。只有明确配置的可信代理才允许改写来源，不开放任意 CORS。
- 登录失败与 setup 均按客户端 IP 限流 5 次/15 分钟，成功认证后清零；超限返回 429 `rate_limited` 并带 `Retry-After`。限流不替代密码散列、CSRF 或会话失效检查。
- 所有 `/api/v1/*`（除 `GET /health`、`GET /auth/status`、`POST /auth/setup`、`POST /auth/login`）要求有效会话；外观设置同样需要会话，非只读还需 CSRF。静态 Shell 不要求认证；未认证的未知 API 返回 401 JSON，不返回 SPA。
- `IREAD_PUBLIC_ORIGIN` 默认 `http://127.0.0.1:8080`，用于可信 Origin 与 Secure Cookie 判定。当前服务端已读取该配置；HTTPS/公网鉴权仍须真实部署验收，不得仅凭配置存在宣称完成。

### 13.3 上传两步协议、限制与原子保存

- `POST /api/v1/uploads` 接受 JSON（上限 64 KiB）`{clientUploadId,fileName,byteSize}`，成功 201 `{uploadId,state:"awaiting-upload"}`；同一 `clientUploadId` 且文件名/大小一致返回 200 既有 DTO，冲突返回 409 `state_conflict`。`PUT /api/v1/uploads/{uploadId}/content` 发送原始字节，不接受 multipart（否则 415 `unsupported_media_type`）。
- 单文件上限 1 GiB（1073741824 字节）；客户端批量上限 50、并发上传 2；服务端并发写入 4；意图 TTL 24 小时；单次上传空闲超时 5 分钟、总超时 30 分钟。所有限额为服务端强制，客户端参数不能放宽。
- `PUT` 必须提供与实际发送字节一致的 `Content-Length`，且与意图 `expectedSize` 相同；缺失或不一致返回 400 `invalid_request`，超过 1 GiB 返回 413 `payload_too_large`。读取使用 `io.LimitReader(max+1)`，流式计算 SHA-256，不得把整文件读入内存。
- 临时文件固定为 `<IREAD_BOOKS_DIR>/.staging/<uploadId>.part`（`books` 指 books 存储根，不再重复嵌套 `books/`），以 `O_CREATE|O_EXCL|O_WRONLY`、权限 `0600` 创建；`uploadId` 不得由客户端拼接为路径。并发写同一 uploadId 返回 409 `state_conflict`。
- 重复判定以 SHA-256 + 字节大小命中现有 `book_files` 为准；命中后意图进入 `duplicate`，`bookId` 与 `duplicateOfBookId` 均为已有书籍 ID，`taskId=null`，删除临时文件，content 请求返回 200，不新建书、不建任务。仅文件名/大小相同不能判重复。GET 必须重现同一终态。
- 原子保存顺序：数据库事务登记意图/书籍/文件 → `os.Rename` staging 到最终原件路径并 fsync 目标目录 → 再提交事务写入 `stored`、书籍 `indexing` 和 `queued` 任务。`commit_phase` 取 `none/prepared/renamed/committed`；崩溃恢复按该阶段和 hash/大小核验完成登记或隔离未完成文件，任何情况下不得在原件未落盘时标记 `ready`。
- 意图状态机：`awaiting-upload → uploading → stored|duplicate|failed|cancelled|expired`。stored/duplicate/cancelled/expired 为终态；failed 的 content 重试从头写临时文件；stored/duplicate 再发 content 返回 409 并提示 GET；无断点续传、无 offset/chunk 提交。
- 取消：`awaiting-upload`/`uploading`/`failed` 可转 `cancelled` 并清理临时文件，重复取消返回 200；`stored`/`duplicate` 返回 409 `upload_completed`，不得借取消删除原件。取消与最终提交使用同一状态锁/提交检查互斥，取消先赢则不能再 stored，提交先赢则取消 409。
- 校验限制：ZIP 条目 ≤20,000；总解压量 ≤4 GiB；单条目 ≤1 GiB；`uncompressed > 16 MiB && ratio > 100:1` 拒绝；归档路径 ≤1024 字节且拒绝绝对路径、`..`、盘符和 NUL；图片 ≤1 亿像素且单边 ≤32,767；校验超时 60 秒。EPUB/CBZ 必须通过 ZIP 安全检查，PDF 必须通过结构解析；加密/DRM 的 EPUB/PDF 仍保存原件但标记 `unsupported`，不是 422，也不排 `book.index` 任务。
- 阶段2格式校验边界：EPUB 需 ZIP 签名、`mimetype` 存在且解压后严格等于 `application/epub+zip`（允许被压缩或不在首个条目，读取上限 64 字节）、`container.xml` 与 OPF 可解析；PDF 需 `%PDF-` 签名且 xref/trailer/页数可解析；CBZ 需 ZIP 安全、图片可按自然序识别且通过像素限制，首图可作为封面来源；任何格式都不得修改或转换原件字节。
- PDF 首屏封面（阶段10）：`IREAD_PDF_COVER=auto`（默认）时用 `pdftoppm -f 1 -l 1 -jpeg -r 80 -scale-to 800 -singlefile` 渲染第一页，5 秒预算，输出 ≤10 MiB，临时文件随机命名于容器 tmp，以非 root 执行，不接受任何客户端渲染参数；渲染失败/超时/工具缺失只 WARN，封面保持 `null` 且 `extraction_status` 仍可为 `ok`。`off` 完全跳过渲染。封面仍走既有 grid 400×600 / detail 800×1200 JPEG 派生与 `covers/<bookId>/<indexVersion>/` 路径。
- CBR 阶段2只验证 RAR4/RAR5 签名与文件大小；通过后保存原件并标记 `unsupported`，不创建 `book.index` 任务、不做深度 RAR 解析、不生成页面、不宣称可读。深度 RAR 解析和漫画阅读属于阶段6。
- 上传/校验错误使用第1节统一包络：413 `payload_too_large`；扩展名、声明媒体类型或请求形态不受支持为 415 `unsupported_media_type`；允许格式的内容签名不符、容器损坏或安全校验失败为 422 `invalid_file`，`details.reason` 仅限 `server/internal/formats` 已定义的白名单：`mime_mismatch`、`empty_file`、`corrupt_container`、`encrypted_archive`、`archive_path_traversal`、`archive_symlink`、`archive_entry_limit`、`archive_uncompressed_limit`、`archive_compression_ratio`、`image_pixel_limit`、`pdf_encrypted`、`parser_timeout`。`extension_not_allowed` 由上传层映射为 415，不出现在 422；未知 reason 不得由实现临时扩展。422 校验失败必须把同一 reason 写入 `upload_intents.error_reason`，记录不含内容/绝对路径的 WARN 日志，并在 GET UploadDTO 的 `error.reason` 中返回；重试、取消、提交或转为其他失败时清空该字段，旧记录 NULL 必须可读。

### 13.4 封面端点

- 封面读取为 `GET /api/v1/books/{bookId}/cover?variant=grid|detail&v=<indexVersion>`；`variant` 只接受 `grid`/`detail`，其他值返回 400 `invalid_request`，服务端不接受任意尺寸/裁剪参数。
- 端点要求有效会话并校验书籍归属；只服务已索引且 `v` 等于当前 `books.index_version` 的派生封面。旧 `v` 返回 404 `not_found`，不得回退到新版本或原图；无封面/尚未提取时返回 404，`BookDTO.cover` 为 `null`。
- 响应使用强 ETag 和 `If-None-Match`：命中返回 304 无 body；成功响应 `Cache-Control: private, no-cache`，不得进入公共缓存或静态目录。封面是受限派生资源，原图不得直接作为书架缩略图。
- 阶段2 `readingCapabilities.canRead=false`、`unavailableReason='reader_not_available'`，即使书籍状态为 `ready` 也不得显示“开始阅读”或伪装阅读器已接入。

### 13.4.1 在线元数据抓取（阶段10）

- 目标：上传索引完成后可自动补全缺失元数据与封面；无网络、无 API key 或 provider 限流时只降级，不改变本地元数据与 `ready` 状态，不把索引任务标为失败。
- 内置 provider：`google`（Google Books Volumes，免 key 有配额，`IREAD_GOOGLE_BOOKS_KEY` 可选）、`openlibrary`（搜索与 `/isbn/{isbn}.json`，免 key）、`douban`（`/isbn/{isbn}/` HTML 白名单解析，默认关闭，`IREAD_DOUBAN_ENABLED=1` 开启）。启用顺序由 `IREAD_METADATA_PROVIDERS` 决定，未知名称启动失败；`IREAD_METADATA_AUTO=on|off` 默认 `on`。
- 预算：单 provider 请求 8 秒，整轮 15 秒；自动抓取使用独立 20 秒预算，不继承索引任务取消。单 provider 失败不影响其他 provider，失败只记录 source 名，不记录 URL、认证头或 key。
- 只填空字段：抓取与 `apply` 都只在 `book_metadata` 目标字段为 `NULL`/空白、`authors_json` 为空数组时写入；`books.display_title` 仅在 `display_title_user_set=0` 且本地 `metadata.title` 仍为空（即显示名来自文件名 fallback）时升级为正式书名。用户 `PATCH /books/{bookId}` 后 `display_title_user_set=1`，在线元数据永不覆盖。
- 文件名 fallback 清洗：去扩展名、`(z-library.sk, 1lib.sk, z-lib.sk)`/`(z-lib.org)` 等来源标记、前导 `\d+-` 序号、重复空白，以及仅当与 `authors` 匹配时的结尾 `(作者)`；保留书名主体与系列括号，不覆盖用户改名。
- 外部 provider：`metadata_providers` 存 `{name,baseUrl,authHeader,authValue,enabled,priority,allowPrivate}`；`authValue` 只写不读，任何响应只返回 `hasAuthValue`，日志不记录。契约 `GET {baseUrl}/search?title=&author=&isbn=` → `{"results":[Candidate...]}`，可选 `GET {baseUrl}/isbn/{isbn}` → 单个 Candidate。默认拒绝 localhost/私网/链路本地/云元数据（含 `169.254.169.254`），只有 `allowPrivate=true` 的源才允许内网主机；封面下载必须与允许私网的源同主机才放宽，其余一律严格白名单。
- 字段来源优先级：`GET/PUT /api/v1/metadata/field-priority` 存 `{title,author,cover,series}` 的来源顺序，仅用于候选排序配置；实际写入仍遵循“只填缺失字段”。
- 缓存：`metadata_cache(query_key,source,response_json,fetched_at)`，默认 7 天。内置源键沿用规范化 ISBN/标题/作者与来源名；自定义源在查询键加入 ID 与配置更新时间，来源名与对外反馈保持原值。缓存键不含地址或凭据。更新时间在每次更新时单调推进，配置变动后的下一次检索不复用旧配置结果。
- 端点：`POST /books/{id}/metadata/refresh`（抓取并只填空字段，返回 `filledFields/coverFilled/metadataSource/coverSource/fetchedAt/failedSources/candidateCount`）、`GET /books/{id}/metadata/candidates?q=`、`POST /books/{id}/metadata/apply`（只写显式给出的字段）、`GET/POST/PUT/DELETE /api/v1/metadata-providers`（别名 `/api/v1/metadata/providers`）。
- 阶段 15 的来源设置继续读取 `GET /api/v1/metadata-providers` 的 `{builtin,providers}`，使用原有鉴权；创建、更新、删除仍校验同源和 CSRF。`PUT` 省略 `authHeader` 时保留已有认证头，显式空字符串移除。含已配置凭据的源改动地址或认证头时，`PUT` 必须给 `authValue` 指定新值或显式发送空字符串清除；省略或 `null` 仅可在连接不变时保留原值。接口仍只返回 `hasAuthValue` 表达凭据状态。
- 封面下载：仅 `http/https`、≤10 MiB、10 秒超时、通过 SSRF 校验、必须可解码为图片；写入与索引相同的 grid/detail 派生路径，`cover_resource_id` 仍为 `cover:<indexVersion>`，不递增 `books.index_version`，不影响阅读器 manifest 版本语义。已有封面时不再写入。
- 失败语义：provider 全失败或无网时 `refresh` 仍返回 200，`filledFields=[]`、`failedSources` 列出实际失败源，本地元数据与 `ready` 不变；非法/被 SSRF 拒绝的 `baseUrl` 或 `coverUrl` 返回 422 `invalid_request`（`details.reason=blocked_url`）。

### 13.5 后台任务状态机

- 使用 SQLite 持久队列，阶段2固定单 worker（可配置值上限为 1），FIFO，空闲时阻塞等待；启动时按 `lease_until` 恢复 `running` 任务：租约已过期的重新排队，未过期的不得被第二个进程抢占。任务执行必须有超时、资源上限和故障隔离，单个坏文件不得永久阻塞队列。
- `kind` 仅 `book.index`/`cache.clear`。`book.index` 阶段固定为 metadata → toc → cover → finalize；`progress.totalUnits` 未知时为 null，不得伪造总数。封面失败不阻塞书籍 `ready`，以 `book_metadata.extraction_status='partial'` 反映。
- 状态只允许 `queued → running → succeeded|failed|cancelled`。`attempt`、`revision` 初始为 1；retry 复用同一 `taskId`，`attempt` 与 `revision` 各加 1，仅 `failed` 或 `cancelled` 且 `retryable=true` 可 retry，成功返回 202 queued DTO；过时 `baseRevision` 返回 409 `revision_conflict`，仍在途或状态不允许返回 409 `state_conflict`。
- cancel 请求携带 `baseRevision`：`queued`/`running` 返回 202 且 `cancellationRequested=true`，worker 在阶段边界和最终提交前检查；已 cancelled 的同 revision 请求返回 200；已 succeeded 或不允许取消返回 409 `state_conflict`。取消接受与成功提交互斥，不得先接受取消又提交成功。
- 索引取消后书籍转 `error`，原因 `index_cancelled`、retryable=true，保留原件，不得永久停在 `indexing`；retry 事务将书籍重新置 `indexing` 并排任务，成功后才转 `ready`。
- TaskDTO 的 `revision` 为十进制字符串；progress 为 `{phase,completedUnits,totalUnits}`；error 为 null 或 `{code,message,retryable}`。任务失败/取消不得修改已保存原件或伪造派生结果。

### 13.6 阶段2错误码汇总

| HTTP | code | 阶段2使用场景 |
|---|---|---|
| 400 | `invalid_request` | JSON/字段/枚举/长度/Content-Length/`baseRevision` 无效 |
| 401 | `unauthenticated` | 无有效会话、密码错误 |
| 403 | `forbidden` | CSRF 失败，`details.reason=csrf_invalid` 或 `csrf_expired` |
| 403 | `invalid_origin` | Origin 缺失/不可信或为 `null` |
| 404 | `not_found` | 未知书籍/上传/任务/封面、旧封面版本 |
| 409 | `already_initialized` | 已完成管理员初始化后再次 setup |
| 409 | `not_initialized` | 未初始化时 login |
| 409 | `upload_completed` | 对 stored/duplicate 意图取消或重复 content |
| 409 | `state_conflict` | 并发写同一 uploadId、retry/cancel 与当前状态冲突等非 revision 状态冲突 |
| 409 | `revision_conflict`/`file_version_conflict` | `baseRevision` 过时、原件版本失配 |
| 413 | `payload_too_large` | JSON 超过 64 KiB 或文件超过 1 GiB |
| 415 | `unsupported_media_type` | multipart、扩展名/声明媒体类型不受支持 |
| 422 | `invalid_file` | 内容签名/容器/归档/图片/超时校验失败，reason 见 13.3 |
| 422 | `unsupported_locator` | 后续阅读资源接口的非法定位符 |
| 429 | `rate_limited` | 登录/setup 超过 5 次/15 分钟，带 `Retry-After` |
| 500 | `internal_error` | 未预期服务端错误，不泄露 SQL/路径/堆栈 |
| 503 | `storage_unavailable`/`parser_unavailable` | 存储或解析能力不可用 |

所有错误仍使用 `{error:{code,message,requestId,details}}`；`details` 只放白名单字段（如 `reason`、`current`）。限流与可重试故障可带 `Retry-After`，客户端不得无限重试；认证失败不得被 UI 显示为空书库或成功。

## 阶段3–6阅读器实现决策（tasks 3.1–6.5）

本节冻结阶段3–6共享阅读器 schema 与数据层落地细节，补充上文第6、8、9节；产品行为、HTTP路径、错误包络和安全门禁继续以上文与各能力spec为准。以下 schema/数据层细节是最初落地基线：`server/internal/store/migrations/0004_reader.sql` 与 `server/internal/store/store_reader.go` 仍是数据事实来源；当前 manifest/进度/书签/设置 HTTP、资源服务与清理调度已接入，阅读引擎与共享 ReaderShell 在 `web/`，阶段8独立 E2E/Q 尚未收口。**表存在、数据层可测，仍不代表完整功能已验收**。未注册端点仍按未实现处理，UI 不得提前宣称可读。

### 14.1 迁移与表边界

- `0004_reader.sql` 只新增阅读器表，不改写 `0001`–`0003`；迁移仍在独立事务中执行并在同一事务登记 `schema_migrations`，失败整文件回滚，重复启动只跳过已登记版本。`0003` 旧库升级保留书库/原件/任务/上传数据。
- `book_manifests`：`book_id` 主键并级联删除，`file_version` 为 64 位小写 hex，`format` 限定 `epub|pdf|cbz|cbr`，`index_version>=0`，`schema_version` 默认 1，`manifest_json` 保存完整 manifest。
- `reading_progress`：`book_id` 主键并级联删除，保存 `file_version/format/locator_type/locator_payload/progress_percent(0–100)/client_mutation_id/revision(>=1)/updated_at`；索引 `(updated_at DESC, book_id)` 支撑 recent-read。
- `progress_mutations`：主键 `(book_id, client_mutation_id)`，保存 `request_hash/revision/response_json/created_at`；每书保留最近 200 条且不超过 30 天。清理函数只按调用触发，不建立定时调度。
- `bookmarks`：`bookmark_id` 为 32 位 hex 主键；`UNIQUE(book_id, client_mutation_id)` 与 `UNIQUE(book_id, file_version, locator_key)`；索引 `(book_id, created_at DESC, bookmark_id DESC)`；删除书籍级联删除，删除书签不影响原件/进度/设置。
- `book_reader_overrides`：`book_id` 主键并级联删除，`schema_version` 默认 1，`overrides_json` 默认 `{}`，`revision` 默认 0 且无记录时 `updated_at` 为 NULL。该表**不存 fileVersion、不复制全局设置快照**；单书覆盖按书长期有效，不因原件重索引而失效。这是本阶段冻结决策，覆盖第4节该实体最低字段列表中的 `fileVersion` 表述；PUT 中的 fileVersion 仅作为当前原件校验条件。
- `Store.Check` 实际读取新增五表；健康检查仍只返回通用存储错误，不输出数据库路径、SQL 或表结构。

### 14.2 Locator 与 fileVersion

- 进度/书签共用的 locator 形状以第9节和第3–6阶段决策为准：EPUB 为 `epub-cfi`，CFI 失效回退 `epub-anchor`；PDF 为 `pdf-page`（页码 1 起算、页内 offset 0–1、relativeViewport、视图状态）；漫画为 `comic-page`（页码、direction、mode、fit）。`locatorPayload` 必须是 JSON 对象，所有数有限。
- `progressPercent` 为 0–100 的展示值，不参与唯一定位。PDF/漫画可用 `(page-1)/max(1,pageCount-1)*100` 重算，最后一页为 100；EPUB 使用书内 fraction，不用页号代替。
- 书签 `locator_key` 由 DTO/格式层生成：EPUB 优先规范化 CFI 的 SHA-256，无 CFI 用 anchor+exact；PDF 用 `page + round(pageOffset*10000)`；漫画用 `page`。不得用百分比充当 key。
- `fileVersion` 是原件 SHA-256 小写 hex，与 `book_files.sha256` 同身份。是否等于当前原件由调用方/DTO/资源层校验，store 只校验文本形状；进度/书签持久化 fileVersion，单书设置只把请求中的 fileVersion 当作当前原件校验条件，不落库。
- 旧 fileVersion 的书签可以继续列出，但 UI 必须标记“原件已更新，不可直接跳转”，不得静默跳第 1 页。

### 14.3 Manifest 与资源 URL

- 索引成功后由服务端写入当前 manifest；`GET /books/{bookId}/manifest` 返回 `{schemaVersion,bookId,fileVersion,format,indexVersion,readingCapabilities,toc,formatData}`，无 manifest 不得用空对象伪装可读。
- `resourceId = sha256(规范化归档路径)[:32]`；资源 URL 固定为 `GET /api/v1/books/{bookId}/versions/{fileVersion}/resources/{resourceId}`，PDF 原件流为 `.../content`，漫画变体为 `?variant=screen|original`。只接受枚举/hex，fileVersion 必须等于当前原件，不接收任意宿主路径。
- EPUB `formatData` 用 `rendition/spine/resources` 描述按需章节与附件；PDF 用 `contentHref/byteSize/etag/pageCount`；漫画用 `pageCount/pages[]` 描述自然排序页与允许变体。资源服务、Range、ETag 和缓存策略属于后续端点实现，本数据层不生成 URL。

### 14.4 进度数据层语义

- GET 无记录返回 `{data:null}`，不伪造百分比；有记录返回 `{schemaVersion:1,bookId,fileVersion,format,locatorType,locatorPayload,progressPercent,updatedAt,revision}`，`revision` 为十进制字符串。
- PUT 输入 `{schemaVersion:1,fileVersion,baseRevision,clientMutationId,format,locatorType,locatorPayload,progressPercent}`；首次写入 `baseRevision:"0"`，成功后 revision 从 1 开始并每次成功写入递增 1。`updatedAt/revision` 由服务端生成，客户端不能伪造。
- store 以事务比较 `baseRevision`。过时 revision 返回 `revision_conflict` 并带当前记录；无记录但 `baseRevision!="0"` 同样冲突且 current 为 null。`fileVersion` 失配由调用方在进入 store 前返回 `file_version_conflict`，store 不读取当前原件推断版本。
- 幂等：`request_hash` 由 store 对 fileVersion/format/locatorType/规范化 locatorPayload/progressPercent/baseRevision 计算 SHA-256。同 `clientMutationId` 且同 hash 直接返回已存快照（revision 不递增）；同 id 不同请求体返回 `state_conflict` 并带当前进度。幂等记录与进度写入同事务提交。
- 清理：`PruneProgressMutations(bookID)` 删除该书 30 天前或排名在前 200 之外的记录；不自动定时执行，也不删除当前进度行。
- 书库联动：`recent-read` 按 `reading_progress.updated_at DESC` 排序，无进度书籍排后；`finished` 建议按 `progressPercent>=99.5` 或最后一页判断。该查询属于书库/阶段2.6放开范围，本数据层只提供索引与存储。

### 14.5 书签数据层语义

- POST 新书签返回 201 与 `revision:"1"`；同 `clientMutationId` 重试或同 `(bookId,fileVersion,locatorKey)` 重复创建返回 200 与已有记录，不重复插入。label 为空时由 DTO/格式层按章节/页码生成纯文本。
- GET 按 `createdAt DESC, bookmarkId DESC` 的 keyset 分页，默认当前 fileVersion；`fileVersion` 过滤和 cursor 由调用方传入，store 多取一条判断 `hasMore`。空列表是真空态。
- DELETE 使用 `If-Match: "<revision>"`，只删除书签记录：revision 匹配返回 204；过时返回 412 `precondition_failed` 且不删除；书签不存在/不属于该书返回 404 `not_found`；**本阶段冻结为 404，替代第9节早先“已不存在204”的表述**。缺 If-Match 由 HTTP 层返回 400。

### 14.6 单书阅读设置

- 三级继承为 built-in → 全局 `app_settings.reader` → 本书 `book_reader_overrides` 的指定profile；单书只存稀疏覆盖，缺字段继承，`null` 拒绝，空对象表示恢复该profile的本书默认。全局变化只重算 `effectiveValues/fieldSources`，不增加单书 revision。全局设置仍只有一份，单书覆盖按 web（视口≥768px）与 mobile（<768px）两套 profile 隔离；两 profile 共享同一 book revision 与 CAS。
- GET 无记录返回 `{schemaVersion:1,bookId,fileVersion,profile:"web",revision:"0",updatedAt:null,overrides:{}}`；`profile` 省略默认 `web`，非法值 422；`fileVersion` 由 DTO 按当前原件补齐，`effectiveValues/fieldSources/globalRevision/builtInVersion` 由设置解析层补齐。存储JSON为`{"schemaVersion":1,"profiles":{"web":{...},"mobile":{...}}}`；无`profiles`的旧版顶层覆盖同时作为两profile的回退。
- PUT 输入 `{schemaVersion:1,fileVersion,baseRevision,overrides}`，`profile` 来自查询参数且只替换该profile；旧客户端无`profile`按`web`处理，另一profile原样保留。首次按profile写入时把旧版顶层覆盖复制到两profile。`fileVersion` 与当前原件不符返回 409 `file_version_conflict`；未知/不支持字段、`profiles`信封或 `null` 返回 422；过时 baseRevision 返回 409 `revision_conflict` 并带当前profile的 current；成功 revision 递增 1 并返回与 GET 相同 DTO。不把 `effectiveValues` 整体写回单书。
- store 只接受 schemaVersion 1 的 JSON 对象；`overrides` 任意层级出现 `null`、数组/标量或尾随内容均拒绝。设备预加载档位不属于此表，仍只写本机 `iread.device-preferences.v1`。

### 14.7 Revision、时间与错误码

- API 的 `revision/baseRevision` 为十进制字符串；数据库为 int64。时间入库为 UTC RFC3339Nano（固定 9 位小数），API 输出 UTC RFC3339。
- 数据层错误映射：`ErrBookNotFound`→404；`ErrBookmarkNotFound`→404；`ProgressRevisionConflictError`/`ReaderOverridesRevisionConflictError`→409 `revision_conflict`（details.current）；`ProgressStateConflictError`→409 `state_conflict`；`BookmarkRevisionConflictError`→412 `precondition_failed`；`ErrReaderInvalidInput`→400/422（locator 语义不合法时由 DTO 映射 `unsupported_locator`）；`ErrReaderRevisionLimit`→409 `revision_conflict`。
- 阅读器补充错误码沿用第1节包络：`book_not_readable` 409、`file_version_conflict` 409、`state_conflict` 409、`unsupported_locator` 422、`variant_unavailable` 409、`cache_clear_failed` 503、`parser_timeout` 422/503。`details` 只允许白名单字段（如 `reason`、`current`）。
- 历史阶段未实现项：本节当时仅完成数据层，HTTP/资源/Range/引擎等尚未接入。当前实现已推进，须以README/tasks与真实行为为准；仍不得以表或store方法存在宣称完整功能已验收。


## 2026-11-10 内部阅读器修订约束

复用现有reader-settings/settings/reader与revision协议，不新增HTTP路径或SQLite字段；单书web/mobile profile复用既有`book_reader_overrides.overrides_json`信封存储。版本化本机设置草稿仅含bookId/fileVersion、用户改动/待同步值、baseRevision与本机世代，不含密码/会话凭据。默认自动保存仅写book；global由显式动作写本次用户字段，不被自动清空或覆盖。重置废弃旧世代，迟到响应不能盖新选择。EPUB事件桥与PDF活动命中属于内部适配器类型，不放宽内容安全或改变资源按需边界。


补充内部读取元数据：PDF清单总页数为0仅表示索引时未知，ReaderShell可在当前引擎ready后读取正式getPageCount，按engine/bookId/fileVersion所有权解析UI导航和locator，不回写HTTP/SQLite；换书、换版本或旧mount迟到结果不得覆盖当前文档。Slider标签接线限reader私有Root-ref适配，官方组件及模板守卫保持原样。

## 阶段9阅读统计与书架实现决策

本节补充上文第1、6、8节，冻结 `0006_reading_stats_shelves.sql` 的数据边界与 HTTP 形状；产品行为以 `specs/reading-stats-shelves/spec.md` 为准。服务端只保存客户端上报的阅读会话并聚合，不采集心跳、不回溯历史、不伪造时长。

### 15.1 迁移与约束

- `0006_reading_stats_shelves.sql` 只新增表与 `book_metadata` 列，不改写 `0001`–`0005`；`ALTER TABLE book_metadata ADD COLUMN series TEXT NULL / series_index REAL NULL CHECK(series_index IS NULL OR series_index >= 0)`，旧行保持 `NULL`，`created_at/updated_at` 等既有数据不变。
- `reading_sessions`：`session_id` 为 32 位 hex 主键；`profile IN ('web','mobile')`；`duration_seconds` 限 0–1800；`book_id` 级联删除；索引 `(started_at)` 与 `(book_id, started_at DESC)`。
- `collections`：`collection_id` 为 32 位 hex 主键；`name` 长度 1–100（服务端 trim 后校验）；`sort_order` 默认 0；索引 `(sort_order, created_at, collection_id)`。
- `collection_books`：主键 `(collection_id, book_id)`，两侧均级联删除；`position` 默认 0，`added_at` 为 UTC；索引 `(book_id, collection_id)` 支撑书籍侧反查。
- `smart_scopes`：本期只建表（`scope_id/name/rule_json/sort_order/created_at/updated_at`），内置六类规则写死在 store，不读写该表；后续自定义规则编辑器再启用。
- `reading_goals`：`year` 主键（1970–9999），`target_books` 限 0–100000；`targetBooks=0` 表示清除目标（删除行）。这是本期年度目标的持久化来源，不塞进 `app_settings`。
- `Store.Check` 增加五张新表；健康检查仍只返回通用存储错误，不暴露表结构或 SQL。

### 15.2 阅读会话与会话校验

- `POST /api/v1/reading/sessions`，JSON `{bookId,profile,startedAt,endedAt,durationSeconds,pagesDelta?}`；成功 `201 {data:{sessionId,bookId,profile,startedAt,endedAt,durationSeconds,pagesDelta,createdAt}}`。
- 认证 + CSRF/Origin 必须有；`bookId` 非 32 位 hex 或不存在 → 404；`profile` 非 `web|mobile` → 422；时间非 RFC3339 → 422；`endedAt <= startedAt` → 422；`durationSeconds` 不在 0–1800 → 422；未知 JSON 字段/类型不符 → 422；JSON 语法错误 → 400；非 JSON Content-Type → 415；超过 64 KiB → 413。错误 `details` 只含 `field`/`reason`，不含 SQL 或表名。
- `sessionId` 与 `createdAt` 由服务端生成；客户端不能指定。服务端不因会话重叠或重复提交做去重，本期不提供幂等键。

### 15.3 统计口径与连续天数

- `GET /api/v1/reading/stats?range=week|month|year&tz=<IANA>`，认证后返回 `{readingDays,totalSeconds,currentStreak,longestStreak,finishedBooks,inProgressBooks,byDay:[{date,seconds}],byBook:[{bookId,title,seconds}],yearGoal:null|{target,finished,percent},range,tz}`；`range` 默认 `week`，`tz` 默认 `Asia/Shanghai`，非法值分别 400。
- 区间为本地自然周（周一 00:00）/自然月/自然年至今；`byDay` 只含区间内有会话的日期，`date` 为本地 `YYYY-MM-DD`，`seconds` 为区间内时长之和。`byBook` 按区间时长降序，最多 10 本，标题取 `books.display_title`。
- `readingDays` 只统计区间内有正时长会话的本地日期数，不等于连续天数；`totalSeconds` 只含区间内会话。`durationSeconds=0` 的会话可保存（页数变化审计）但不计入阅读天数、时长与连续天数。`currentStreak/longestStreak` 基于全部历史会话的本地日期集合计算：今天有会话则从今天倒数，否则从昨天开始（当天结束前不中断）；`longestStreak` 取历史最长连续段。
- `finishedBooks/inProgressBooks` 是实时书架口径（全量，不按区间），分别复用第 21 节完成判定和内置在读范围。当前人工读完无需已有进度，已确认从头重读的零进度属于在读。
- `yearGoal` 使用 `reading_goals` 当年目标；未设置或 `target=0` 返回 `null`。`finished` 对年度时区区间内有完成证据的书籍去重计数。旧版 `reading_progress.updated_at` 只在迁移时承接为来源已标识的近似证据；正常同位保存不改写完成时间。`percent` 四舍五入为整数，可能超过 100。
- 旧阅读时长不补：没有实际会话行的行为不计入任何时长/连续天数。

### 15.4 书架与智能范围

- `GET /api/v1/shelves` → `{system:[{key,label,count}]×6, collections:[CollectionDTO], series:[{name,count}]}`；`system` 顺序固定为 `reading/unread/finished/recent/quick/metadata_missing`，count 为实时联表统计。
- 内置规则：`reading` = 当前未完成，且有正进度或已确认重读；`unread` = 当前未完成、未确认重读，且无进度或进度为 0；`finished` = 统一完成表达式，包含无进度的人工完成；`recent` = `books.created_at` 在最近 30 天内；`quick` = `page_count BETWEEN 1 AND 300`，或页数未知/为 0 且 `byte_size < 5 MiB`；`metadata_missing` = 无封面 `cover_resource_id`，或 `authors_json` 为空数组/空串，或 `series` 为 `NULL`/空白。
- `GET/POST /api/v1/collections`、`GET/PATCH/DELETE /api/v1/collections/{id}`：`CollectionDTO={collectionId,name,description,icon,color,sortOrder,bookCount,createdAt,updatedAt}`；`name` 去空白后 1–100 字符，空/超长/含 NUL → 422；空 PATCH 视为无变化并返回当前记录；未知 ID → 404；DELETE 成功 204 且级联清归属，不删除书籍。
- `PUT /api/v1/collections/{id}/books`，JSON `{add?:[],remove?:[],order?:[]}`，单事务执行且全部幂等：重复 add 不改变已有 position；order 只更新已存在归属的 position；remove 不存在视为成功；任一书/收藏不存在 → 404 并整体回滚。成功 `200 {collectionId,bookIds:[...]}`，数组按 position/added_at/book_id 排序。
- `GET/PUT /api/v1/books/{bookId}/collections`：GET 返回 `{bookId,collections:[...]}`；PUT `{collectionIds:[...]}` 用给定集合替换归属（幂等，保留已有 position），未知书籍或收藏 → 404。
- `GET /api/v1/books` 在既有 `q/format/readingState/sort/cursor/limit` 之外增加 `collection={id}`、`scope={key}`、`series={name}`，可与搜索/格式/排序/分页组合；非法 `scope` → 400，非法/未知 `collection` → 404（保持与收藏资源一致），空或超 200 字符的 `series` → 400。游标 payload 绑定新增三项，任一变化返回 400 要求重置游标。

### 15.5 系列与作者聚合

- 索引任务写入 `book_metadata.series/series_index`：EPUB 优先 `calibre:series` + `calibre:series_index`，其次 EPUB3 `belongs-to-collection`（`collection-type=series` 时）与 `group-position`；CBZ/CBR 按原始文件名解析 `第N卷/册/集/部`、`Vol./Volume N`、`#N`，去掉卷号后的文本作为系列名，纯卷号文件名不生成数字系列；PDF 本期不提取（保持 `NULL`）。
- 系列名为 trim 后 ≤200 字符；无系列时保持 `NULL`，不进入 `GET /api/v1/series` 与 `?series=` 过滤，也不因无系列被标记索引失败。
- `GET /api/v1/series` → `{items:[{name,count}],total}`，按系列名不区分大小写升序；`GET /api/v1/authors` → `{items:[{name,count}],total}`，通过 `json_each` 展开 `authors_json`，空作者不计入。

### 15.6 年度目标

- `GET /api/v1/reading/goals?year=YYYY`：有记录返回 `{year,targetBooks,updatedAt}`，无记录返回 `{data:null}`；`year` 缺省为服务端默认时区的当年，非法 → 400。
- `PUT /api/v1/reading/goals`，JSON `{year,targetBooks}`：`year` 1970–9999、`targetBooks` 0–100000，越界/缺失 → 422；`targetBooks=0` 删除目标并返回 `{year,targetBooks:0}`。写操作需 CSRF。

## 16. 阅读选区、书摘、已读分布和在线翻译

端点使用既有 JSON 包络与认证，PUT 和 POST 还须通过同源及 CSRF 校验。fileVersion 为原件 SHA-256。

- `GET /api/v1/books/{bookId}/annotations?before={id}` 按标注编号倒序返回 `{items,next}`，每页最多 100 条。标注含 `id,bookId,bookTitle,fileVersion,available,locatorType,locatorPayload,rects,quote,highlighted,saved`。原件版本更新后旧记录仍可列出，`available=false`。
- `PUT /api/v1/books/{bookId}/annotations` 使用 `{fileVersion,locatorType,locatorPayload,rects,quote,field,value}`。EPUB 使用范围 CFI，PDF 使用页码定位与按页 PDF 坐标矩形 `{page,left,bottom,right,top}`。同一本书同一原件的同一选区可重复提交。已知页面总数的 PDF 拒绝越界页码和矩形。
- `PUT /api/v1/books/{bookId}/annotations/{annotationId}` 使用 `{field,value}`，field 为 `highlighted` 或 `saved`，一次只变更一个状态。成功返回更新后的标注，两项均关闭时仍返回 `data:null`；阶段 19 的独立笔记可继续保留该条目。旧版本可以关闭原有状态，尝试打开时返回 `409 file_version_conflict`。
- `GET /api/v1/excerpts?bookId={bookId}&before={id}` 只列出收藏的选区。两个参数均可省略，首屏同时返回可筛选的 `books:[{id,title}]`。册级书库收藏保持自己的 API。
- `GET/PUT /api/v1/books/{bookId}/reading-coverage` 返回 `{fileVersion,total,ranges,sections}`，区段为从 1 起算的闭区间 `[start,end]`，目录边界为 `{page,titles}`。新版本没有样本时返回 `total:0,ranges:[],sections:[]`。PUT 与同版本数据取并集，拒绝过期版本和越界页。固定页书籍采用实际页码，EPUB 使用稳定虚拟页，不从续读百分比倒推。
- `POST /api/v1/translate` 使用 `{text,to}`，text 最多 2,000 字，to 为 `en` 或 `zh-Hans`，原文采用另一语种。成功返回 `{text}`，服务限流返回 `429 translation_busy`，失败或超时返回 `503 translation_unavailable`。用户主动触发，Go 仅向当前服务发送 `{source_lang,target_lang,text_list:[text]}`，读取 `translations[0].text`。服务端可通过 `IREAD_TRANSLATION_URL` 配置完整地址，默认 `https://mtrans.soocoo.xyz/imme`。可选 `IREAD_TRANSLATION_TOKEN` 随显式配置的地址作为 `token` 查询参数传给上游。禁止重定向，读取响应限 64 KiB，请求最长 15 秒，选段与令牌不得写入日志。

## 17. 书库入口与整本书收藏

- 手动书架复用 `/api/v1/collections` 和 `/api/v1/books/{bookId}/collections` 及其原有字段和编号。保留 `/library?collection={id}`、`/library?shelf=collection:{id}`、`?scope=`、`?series=` 与现有对应 `shelf` 链接。
- 书库归属编辑读取 `GET /api/v1/books/{bookId}/collections`，按用户改动调用既有 `PUT /api/v1/collections/{id}/books` 的 `add` 或 `remove`。部分失败时仍刷新实际结果，保留待重试项。原有全量替换端点继续兼容。
- `PUT /api/v1/books/{bookId}/favorite` 接收 JSON `{favorite:boolean}`，成功返回 `{bookId,favorite}`。所有写入要求认证、同源与 CSRF；未知书籍返回 404，重复设置同一值不新增关系或改变计数。
- 书籍列表和详情增加 `favorite:boolean`，`GET /api/v1/shelves` 增加 `favoritesCount`。整书收藏、书架归属与书摘各自持久化。
- `/library?shelf=favorites` 使用 `GET /api/v1/books?favorites=true`，可组合既有筛选、排序和分页。省略或 `favorites=false` 表示普通结果。过滤值参与原有游标比对，既有游标缺少该字段时按 false 处理。

## 18. 书籍管理与手动元数据

- 详情使用原有 `indexTaskId` 和任务状态决定整理命令。书库入口可通过查看详情进入该任务，原任务读取、确认和条件写入端点继续使用。
- `PATCH /api/v1/books/{bookId}/metadata/manual` 要求认证、同源和 CSRF。严格 JSON 对象最多 64 KiB，只接收 `subtitle`、`authors`、`publisher`、`publishedAt`、`language`、`identifier`、`series`、`seriesIndex` 和第 22 节的 `description`。成功返回 `{bookId,updatedFields}`。未知书籍 404，语法错误 400，未知字段、空更新、非法类型或字段值 422，超过请求体上限 413，非 JSON 415。
- 除简介外，文本字段 trim 后为 1–500 个 Unicode 字符，也允许 `null` 清空。出版时间沿用现有文本值。`authors` 接受最多 20 个有效文本名字，`[]` 或 `null` 清空。`seriesIndex` 是 0–1,000,000 的有限数字或 `null`。单行字段拒绝控制字符。省略字段维持原值及其标记。
- 0010 新增 `book_manual_metadata_fields`，以 `(book_id, field)` 标记手动设定或清空的字段，书籍移除时级联。值仍位于 `book_metadata`，更新与标记同事务提交。在线补缺、候选应用和原件重新整理保留有标记的字段。老库保持未标记字段的原处理规则。
- 既有 `POST /metadata/refresh` 与 `/metadata/apply` 的请求和响应保持兼容。`filledFields` 记录本次在线事务实际补写的文本字段，原有独立显示书名和封面结果继续使用各自返回值。手工编辑通过原身份和版本访问书籍，显示书名及文件路径仍走原更名端点。

## 19. 最近阅读与最后关闭时间

- `GET /api/v1/reading/recent` 要求有效会话，返回最多三条 `{book,lastClosedAt,latestActivityAt}`。`book` 沿用列表书籍 DTO，关闭和活动时间使用 RFC 3339，未记录关闭时为 `null`。仅选择有确切进度保存或关闭时间且当前能阅读的书籍，活动取两种事件中较新者，按活动时间和书籍 ID 倒序。
- `PUT /api/v1/books/{bookId}/last-closed` 要求认证、同源和 CSRF。严格 JSON `{closedAt}` 提交 RFC 3339 的事件时刻，不能早于 Unix 纪元或晚于服务端当前时刻五分钟以上。有效的新、重复或更早事件均返回 204，书籍不存在返回 404。该资源与阅读进度及阅读会话分离。
- 0011 的 `reading_closes` 每书一条，随书籍级联删除。只在事件时间晚于已保存值时替换；已有库为未记录，迁移不改写已有进度。

## 20. 章节、选段和笔记

- `GET/PUT /api/v1/books/{bookId}/chapter-favorites` 提供当前书的目录收藏状态与按原始目录节点设定收藏。写入含 `{fileVersion,source,path,saved}`，来源为 `epub-toc` 或 `pdf-outline`，路径是原始树各层从 0 起算的序号。EPUB 按当前清单解析章名路径和 `epub-anchor`；PDF 额外提交真实目录 `titles` 与内部目标 `locator:{page,left?,top?}`，校验版本、页码和有限坐标。按 `(bookId,fileVersion,source,path)` 去重。外链、纯分组和无目标节点不产生收藏；PDF 回看时核对当前原件解析出的目录路径和目标。
- `GET/PUT /api/v1/books/{bookId}/chapter-favorites/{chapterId}` 按数字 ID 读取真实章名路径、定位、书名、版本及 `available`；写入分别用 `{saved}` 或 `{note}`。`PUT /annotations` 可用 `note` 代替 `{field,value}` 为已有真实选区创建或编辑笔记；`PUT /annotations/{annotationId}` 可单独提交 `{note}`。`note` 是最多 8 KiB 的纯文本，空白清空，每次只更新一个状态。新选区在有可靠目录上下文时另保存章节路径；旧选段响应保留所有既有字段，附加 `note`、`sectionTitles` 只在有值时出现。
- `GET /api/v1/reading-entries` 返回 `{items,next,books?}`。可用 `bookId` 按书过滤，默认只含章节及选段收藏和有笔记的记录。阶段 51 允许单书及全库 `view=all`，加入仅划线记录。首页的 `books` 为该视图可选书目。可选 `q` 为去除首尾空白后最多 500 个字符的字面子串，匹配选文、笔记和章节标题，ASCII 大小写不敏感。每页最多 100 条，下一页在 `before` 原样传上页 `next`。两类记录按统一创建序号降序，重复编辑不改变位置。迁移前条目保留原相对顺序，之后新增条目返回 UTC `createdAt`。旧版类型游标在对应记录存在时可继续使用。`/api/v1/excerpts` 保持仅返回收藏选段。
- 0012 新字段与章节记录随书籍清理。收藏和笔记事务内各自更新，重复写入不重复创建；只当没有任何保留状态才清理。迁移包含保护有笔记选段的删除触发器；旧服务关闭两个标志的删除请求保留原 ID 及笔记。版本变更后禁用回跳、新收藏及非空笔记写入，保留明确撤销已有状态和清空笔记。新路由沿用认证，所有 PUT 必须通过同源及 CSRF；非法路径、正文或目标拒绝写入。

## 21. 手动读完、撤销与重读

- `PUT /api/v1/books/{bookId}/completion` 使用 `{manualFinished:boolean}`，要求认证、同源和 CSRF，返回 `{finished,manualFinished}`。重复设置或撤销幂等，未知书籍返回 404。书库、详情和最近阅读返回这两个布尔字段。`finished` 延续自然达标判定，并包含当次人工完成。撤销人工标记只清除当次标记及其可撤销的完成事件，原本自然达标仍计为读完。书库 `readingState=finished`、`scope=finished`、智能书架和首页总数使用同一判定。
- 0013 独立保存完成时间和来源，并记住已确认重读的当前原件和起点进度 revision。按现有自然达标规则和可识别的旧进度保存时间填入旧证据，不把旧时间写成真实完成时刻。年度查询对时区区间内的完成记录按书去重；从头重读不会删除早先的读完历史。
- 现行 `PUT /api/v1/books/{bookId}/progress` 接受可选 `restart: true`。其余字段、请求幂等和响应向后兼容。省略该字段的请求继续使用原摘要规则。重读使用真实 EPUB 起点或固定格式首页定位、当前原件以及 `baseRevision`。非起点、过期原件和修订冲突均不改变事务状态；重复提交同一重读 mutation 只完成一次。已确认的重读与起点进度同事务保存，结束当次人工标记的活动状态，并保留其完成历史。重读与普通保存都不直接更改阅读时长、关闭记录、读过区段或笔记。
- 同一位置的自动保存、重试及退出不能产生新的自然完成事件。固定格式单页重读维持在读，首页与末页重合或相同定位发出不同 mutation 都不触发自动完成；读者可主动标记读完。重读响应未知时复用同一 mutation 或以服务端确认结果读回，不另起一轮。
- 发生明确重读的当前原件，进度读取和响应额外返回 `restartRevision`，该轮次的普通写入需要同值。旧标签不能借新的共享 revision 继续写原位置，缺失或过期轮次返回 `409 revision_conflict` 与当前记录，可采用服务器或刷新。相同旧 mutation 的已接受重放仍优先返回原结果。未重读书保持原请求和提示行为。
- EPUB 重读起点使用当前清单第一个线性章节的 `epub-anchor`。清单既没有标记线性的章节又能阅读时，使用第一条正文顺序记录。锚点包含与清单一致的 `spineIndex`、`resourceId` 和 `href`，片段和引文均为空，`chapterProgress` 与 `progressPercent` 均为 0。首次重读和已有轮次仍停在真实起点时可以提交该定位，普通未重读请求沿用原 anchor 规则。PDF、CBZ 和 CBR 使用 `page: 1`、`pageOffset: 0`，PDF 的 `relativeViewport` 与 `view` 必须为空。
- 重读等待确认时，普通进度同步只读服务端基准，不发送、替换或删除原有本机队列。确认后才启用新轮次普通同步；未确认并返回后，再按普通阅读打开可以恢复原队列。

## 22. 详情内容、阅读日志、相关书与试读

- `GET /api/v1/books/{bookId}` 原字段兼容，增加可空 `metadata.description`、`personalReview:{rating,review}` 与 `readingActivity:{totalSeconds,lastCompletion}`。`lastCompletion` 可空，非空时为 `{at,source}`，来源 `manual`、`progress` 或 `legacy`。仅 `legacy` 使用可验证的旧进度保存时间。详情右侧只显示通过校验位的 ISBN；非 ISBN 的原始 identifier 仍保留给元数据编辑。
- 0014 加法增加 `book_metadata.description` 和按书保存的个人评分、书评。简介的手动数据仍用第 18 节 PATCH，接受最多 10,000 个 Unicode 字符的多行文本或 `null`。手动设置和主动清空都沿用标记，整理和补缺时保留。旧记录无可信简介时为空。
- `PATCH /api/v1/books/{bookId}/review` 在认证、同源和 CSRF 下接收严格 JSON `{rating?,review?}`。至少有一项，`rating` 为 1–5 的整数或 `null`，`review` 为最多 10,000 个 Unicode 字符的多行文本或 `null`。响应 `{rating,review}`，未知书籍 404，正文损坏 400，非法字段或值 422，超限 413，非 JSON 415。只更新提供的字段，清空与省略的行为分别明确。
- `GET /api/v1/books/{bookId}/reading-log?limit=&cursor=` 返回 `{items,nextCursor}`。沿用真实会话的 `startedAt`、`endedAt`、`durationSeconds` 和已存 `pagesDelta`。按 `endedAt`、`sessionId` 倒序，游标只用于本书，查询失败保留已取得的条目。没有会话时是空列表，未存的按次阅读百分比维持缺失。
- `GET /api/v1/books/{bookId}/related` 返回最多 6 个其他书籍的 `bookId`、`title`、`cover` 和真实 `reasons`。原因类型为 `series`、`author`、`shelf`，分别对应本地同系列、共作者、共手动书架；没有匹配时是空列表。读取接口沿用认证和书籍存在校验。
- `/read/{bookId}?preview=1` 沿用阅读器深链，独立挂载真实引擎，从头翻页并返回本书详情。试读不初始化、修改或冲送正式阅读本地队列，也不触发服务端进度、重读、计时、关闭、区段、书签、标注或持久书籍设置写入。应用级关闭同步在试读期间保留本书待补交的正式事件，退出试读后恢复。

## 23. 整本离线包与条件同步

- `/library?downloaded=1` 查看这个浏览器的完整下载。详情文件区提供下载状态、进度、占用、取消、重试和移除，封面「更多」直达同一区域。普通 HTTP 保持在线阅读，并说明下载所需受信源。删除本机包保留原件、书摘和未确认阅读数据。
- 下载使用已授权的同源书籍、清单、资源及进度接口。独立本地目录记录原件版本、授权世代和资源库存。原件和完整性校验后，当前尝试与授权世代仍匹配才提交。取消、配额或资源失败只影响本次尝试。下载中断和已知失效的版本均不能作为完整包装入阅读器。
- `/read/{bookId}?offline=1` 沿用已知阅读路由。联网时验证真实管理员会话和原件版本，开发无密码模式不授予本机离线许可。实际传输失败时，当前受信源必须持有可读取且未撤销的本地许可和本书完整版本。HTTP 401、403、404、5xx 或取消沿用对应错误路径。明确未认证、认证资源 401 和主动退出同步撤销本地许可，跨标签与异步清理失败时保持拒绝。本机许可只保存授权世代。
- PDF 下载以当前原件 SHA 绑定的强 ETag 校验 `206`、`Content-Range`、各段长度及覆盖范围，未重新计算整份 SHA。本机 `HEAD`、`206` 和不满足范围时的 `416` 只服务该 PDF 引擎的书包请求。EPUB 和漫画完整下载全部阅读资源。通用 SW 的线上 API 和 Range 保持直通。
- 正式离线阅读保存实际定位的本地快照和原条件进度队列。关闭使用第 19 节真实离开事件。重新认证后，现有 API 按原文件版本、`baseRevision`、幂等 mutation 与本次 `restartRevision` 确认。遇到更新原件、失效认证或真正冲突，保留已有本机待同步位置与相应提示。试读位置不进入队列。

## 24. EPUB 自定义字体

- `GET /api/v1/reader-fonts` 返回字体列表 `[{id,name,format}]`。`POST` 接收一个 `multipart/form-data` 的 `font` 文件，成功返回相同结构的单个字体。ID 是原始字节的 SHA-256 小写十六进制。重复上传返回已保存的字体。格式和字节错误返回 400，超过 32 MiB 返回 413。
- `GET /api/v1/reader-fonts/{fontId}` 返回认证范围内的 `font/woff2`、`font/ttf` 或 `font/otf` 字节，私有且不缓存。未知 ID 返回 404。`DELETE` 对同一有效 ID 重试返回 204。上传和删除沿用同源与 CSRF 校验。文件原子写入数据库卷的 `fonts` 目录，原有 SQLite 表结构保持兼容。
- `reflow.fontFamily` 支持原枚举或 `custom:<fontId>`，沿用全局和单书修订保存与恢复。文件不可用时按设备字体渲染，已保存 ID 可在字体重新上传后继续生效。可用字体以通过浏览器验证的 Blob 应用于 EPUB 正文，沿用现有 CSP。下载书包无需增加字体资源。

## 25. 文档进度和目录导入（阶段 48–49）

- `GET /api/v1/books/{bookId}/document-preview` 另返回 `position` 和 `revision`，无进度时为 null 和 0。`PUT /api/v1/books/{bookId}/document-position` 接收 `{fileVersion,previewVersion?,baseRevision,position}`。TXT/Markdown 位置为 `{kind:"line",line,chunk,offset}`，行号从 1 开始，块从 0 开始。Office 位置为 `{kind:"page",page,offset}`，页码从 1 开始，必须传派生版本。offset 范围 0–1。成功返回 `{position,revision}`，相同位置重试不增加修订。版本或修订冲突返回 409，重新查询后选择，越界返回 400。
- `GET /api/v1/imports` 返回 `{enabled,running,scanned,imported,duplicates,unchanged,failed,errors,finishedAt?}`。导入目录只能由部署者设置，POST 同一路径启动一次扫描，返回 202 和状态。未配置或已有任务执行时返回 409。错误列表最多 50 条 `{file,reason}`，仅含文件名。自动和手动扫描复用已有上传校验与索引。新增路由沿用管理员认证，写操作要求同源和 CSRF。

## 26. 设备、任务与内容隐私（阶段 45、52）

- `GET /api/v1/auth/sessions` 返回真实管理员会话的 `{items:[{id,userAgent,current,createdAt,lastSeenAt,expiresAt}]}`。管理标识独立于登录令牌和存储的会话摘要。用 `DELETE /api/v1/auth/sessions/{id}` 撤销其他会话，成功返回 204。当前会话返回 409，须经退出登录操作。撤销会话无法即时清除一台已离线设备的本地数据。
- `GET /api/v1/tasks` 返回 `{items,next}`，每页 50 项，按创建时间倒序，支持可选的 `state` 和 `before`。task 与单项接口结构一致。下一页将 next 作为不透明字符串通过 URL 编码传给 before。重试、取消沿用单项修订接口。
- `GET/PUT /api/v1/settings/privacy` 读取或提交 `{offline:boolean}`，`GET/PUT /api/v1/books/{bookId}/privacy` 读取或提交 `{private:boolean}`。任一启用都拒绝对应内容外联。POST 翻译增加可选 `bookId`，旧调用缺少标识且存在私密书时拒绝。隐私拒绝返回 403 `content_offline`。
- `GET /api/v1/settings/privacy/activity` 返回最近 100 条权限决定 `{items:[{bookId?,action,allowed,createdAt}]}`，action 为 metadata、candidates、cover、translation 或 siyuan。保留上限 500 条，随书删除。日志不含查询词、正文、地址或授权信息。

## 27. 备份、设备与封面预览（阶段 45、52、53）

- `GET /api/v1/books/{bookId}/privacy` 增加 `metadataQuery:{title,author,isbn}`，预览当前匹配字段。`POST /api/v1/books/{bookId}/cover-preview` 接收 `{url}`，仅接受最近十分钟本书实际返回的候选，最多缓存 128 个候选标识。服务端校验权限与来源后返回 JPEG，不持久化封面。候选失效需重新检索。私网封面须匹配启用且已授权来源的名称、协议、主机及端口，不跟随重定向。应用后两种尺寸 JPEG 与元数据引用在同一事务保存，随数据库备份，重建索引或清缓存仍保留。
- `GET /api/v1/backups` 返回任务状态、进度、孤立数及已发布的备份摘要。`POST /api/v1/backups` 以 `{operation:"create"}` 创建，`{operation:"verify"|"restore",id}` 校验或恢复既有备份至独立新目录，202 仅表示任务启动，轮询至 running 为 false 后检查 success。`GET /api/v1/backups/{id}/manifest` 导出清单。启用需要独立可写目录 `IREAD_BACKUP_DIR`。
- `GET /api/v1/devices` 返回设备列表，`POST /api/v1/devices` 接收 `{name,kind?,bookId?}`，成功 201 返回 `{id,name,kind,createdAt,password,bookId?,expiresAt?}`，密码仅在此时可见。`DELETE /api/v1/devices/{id}` 撤销并返回 204。管理接口要求真实登录会话。OPDS 设备以独立 HTTP Basic 凭据请求 `GET /opds` 和 `GET /opds/books/{id}`，按 Atom 获取分页目录和授权原件；全局内容离线或单书隐私优先。设备凭据不能调用管理员 API。

## 28. 全文、系列及批量操作（阶段 49–51）

- `GET /api/v1/search/index` 提供 `{running,checked,total,indexed,pending,failed,skipped}`。POST 启动后台增量索引，返回 202。版本不符时隐藏旧索引，重建成功才提供新结果。
- `GET /api/v1/search?q=…&before=…` 按 1–120 个字符字面匹配，每页 50 项。返回 `{items:[{bookId,title,format,fileVersion,indexVersion,kind,number,excerpt}],next}`。kind 为 chapter、line 或 page，number 从 1 开始。续页使用同一查询和上页 next。单次查询限时 10 秒。
- `GET /api/v1/tags` 提供 `{items:string[]}`。书籍详情增加 tags、series、seriesIndex。书库列表支持 tag 精确过滤和 trash=true 查看回收站。系列详情 `GET /api/v1/series/detail?name=…` 返回 `{name,items:[{bookId,title,format,seriesIndex?,finished,progressPercent?,coverHref?}]}`，按数字卷号排序，空值在后。
- `POST /api/v1/books/batch` 接收 `{bookIds,action,tag?}`。每次 1–1000 本，按去重后的 ID 返回 `{updated}`。任一 ID 不存在则 404 并回滚全部操作。action 支持 favorite、unfavorite、finish、unfinish、tag、untag、trash、restore。finish 和 unfinish 只更新手动状态，tag 和 untag 要求 1–60 字的标签。回收保留数据及管理员直接访问，隐藏常规列表、书摘、全文及设备访问，禁止相关内容联网。

## 29. 隔离、进度及笔记授权（阶段 45、47、53）

- 登录后的 `GET /api/v1/system/writer` 提供 writer，可为 available、missing 或 isolation_unavailable。缺少隔离时转换任务报 document_isolation_unavailable。
- `PUT /api/v1/books/{bookId}/annotations` 保持既有定位字段，允许以 `expected:{id,highlighted,saved,note}` 和 `desired:{highlighted,saved,note}` 替代单字段修改。两组字段全部必填。空笔记使用空串，新建的 expected.id 为 0。比较失败返回 409 annotation_conflict。删除全部状态返回 null。
- 书籍详情增加 trashed。系列项增加 status、canRead、canPreview。batch 返回 updated 为去重后处理的图书数量，含状态已经一致的图书。
- 设备创建新增 kind，默认 opds。kobo 要求 bookId，password 是 15 分钟可用一次的配送码，`POST /kobo` 表单字段为 code。无效码返回 403，兑换故障返回 500，无法打开原件时保留下载错误状态码。以上错误均保留 HTML 表单，不回显输入。成功兑换后原码已消费。koreader 仅接受 `/kosync` 下的登录、读取和写入，不开放注册。管理员 `GET /api/v1/devices/{id}/progress` 获取最近 100 项 `{items:[{document,progress,percentage,device,device_id,timestamp}]}`，百分比为 0–1，时间戳为秒。
- `GET /api/v1/notes/siyuan` 返回 `{configured,enabled,notebookId}`，PUT 接收 `{enabled}`，POST 接收 `{bookIds,title,markdown}` 并返回 `{id}`。仅真实会话可调用，服务端按配置固定目标，拒绝重定向。内容外联记录新增 siyuan。无法确认写入时 502 notes_unconfirmed，不自动重试。

## 30. 进度重置、整理迁移和容量（阶段 48、49、51、52）

- `GET /api/v1/books/{bookId}/reading-reset` 读取 `{fileVersion,baseRevision,canReset,canUnread,canUndo,cleared}`。POST 回传原件版本、不透明的 baseRevision 字符串及 action，支持 reset（保留手动已读）、unread（标未读并保留历史完成证据）、undo（恢复最近一次快照）。返回相同结构。新进度或手动完成状态更改使撤销失效，冲突返回 409 reset_conflict。重置后标准阅读器重新以修订字符串 0 保存，文档位置为空且修订号增加，必须使用最新数值。
- 书籍详情增加 progressCleared 和 editions。每个版本提示包含 bookId、title、format 和 reason（identifier 或 title-author），最多 20 项。只提示相似，不跨版本迁移数据。
- `GET /api/v1/library/organization` 导出 `{version:1,items:[{sha256,title,tags,favorite}]}`，仅含有收藏或标签的未回收图书。POST 同结构另加 apply，false 预览，true 补充，以原件 SHA-256 匹配，跳过缺失图书。返回 `{matched,unmatched,addedTags,addedFavorites}`。不改书名，不移除已有标签和收藏。每次导入上限 16 MiB、五万本、十万项标签。
- `GET /api/v1/cache/usage` 增加可选 disk（totalBytes、availableBytes，缓存卷）及 comicScreen（hits、misses，自进程启动后适屏 JPEG 派生缓存请求）。不计算浏览器缓存和原件命中。
- `GET /api/v1/reading-entries` 接受 tag，以书籍标签精确过滤结果和首页书名列表，可与 q 和 bookId 组合。

## 31. 动态书架和校验反馈（阶段 49、52）

- `GET /api/v1/library/saved-filters` 返回 `{items:[{id,name,params}]}`。PUT 传 `{name,params}`，同名同条件重复保存无副作用，名称 1–60 个字符，最多 500 项。params 为书库页面筛选字符串，支持 q、tag、format、readingState、shelf、sort、limit。DELETE 传查询参数 id。写入和删除均返回完整列表。
- 备份状态的 missing 和 damaged 分别提供缺失与损坏计数。新建快照以及恢复至新目录时清除会话、设备和关联进度、思源授权。原运行目录的数据不受影响。

## 阅读与设备接口补充（阶段 56–61）

### 可重排阅读与偏好

- 书库列表、详情、筛选和原件接口使用真实 `format`，新增 `mobi`、`azw3`、`fb2`、`fb2.zip`。原件上限 64 MiB，按实际文件签名、内容及解压预算校验。超大意图返回 413，格式错误、加密、解析超限分别可返回 422 和 `corrupt_container`、`encrypted_archive`、`archive_uncompressed_limit`。
- 新增四种格式的清单、可读资源、进度、选区、章节笔记、书签和设置沿用 EPUB 协议。清单及阅读位置 `format=epub`，`fileVersion` 仍为原件 SHA-256，章节资源以白名单 XHTML 和本地图片返回。无整本转码的 EPUB 副本。
- `pdf.layoutMode` 和 PDF 定位器的 `view.layoutMode` 新增 `double`（从第 1 页配对）及 `book`（单独封面）。`comic.mode` 及漫画定位器增加 `webtoon`。布尔偏好 `comic.trimMargins` 默认关闭，切换版式仍保留原件页码。

### 书签与章节

- 书签 DTO 增加 `category`，默认空字符串。管理员 `POST /api/v1/books/{bookId}/bookmarks/batch` 接收 `{items:[{bookmarkId,revision}],action,label?,category?}`。revision 为十进制字符串，同一本书每批 1–200 项。edit 支持单条改名（1–200 字符）及单条或批量改分类（最多 60 字符，空串清除）。delete 不带编辑字段。成功返回 `{count}`，任一修订失效返回 409，整批回滚。
- `GET /api/v1/books/{bookId}/chapter-favorites?view=all` 返回当前版本的 `{fileVersion,items}`，含未收藏但有笔记的完整章节条目。保留不带参数的轻量收藏列表。
- 同路径 PUT 可用 `expected:{id,saved,note}` 与 `desired:{saved,note}` 代替顶层 saved，保留原格式的路径、定位和文件版本。0 表示预期不存在。事务比较后覆盖收藏和笔记，空笔记且未收藏时删除。冲突分别为 `409 annotation_conflict` 或 `409 file_version_conflict`，重新读取后显式选择。

### 扫描和设备

- `GET /api/v1/imports` 新增 `unchanged`，为 duplicates 中按文件身份直接跳过的数量。文件身份摘要和图书关联跨进程保留，移除源文件不会删除原件。
- 管理员 `POST /api/v1/devices/{id}/exchange` 接收 `{bookId,document,action:"preview"}`，返回 `{token,localPage,remotePage,pageCount,canPull,canPush,reason}`。显式选择 pull 或 push 时携带相同上下文与 token，分页图书按 1 起算，不能映射时拒绝。版本、撤销、隐私或任一进度已变不得继续，重新获取预览。
- `POST /api/v1/devices` 支持 `kind:"kobo-sync"`。创建响应额外返回一次性显示的完整 endpoint，含凭据，禁止日志记录。该端点下 GET `/v1/initialization` 和 `/v1/library/sync` 支持同步初始化与分批目录，使用 `X-Kobo-SyncToken`，有余项时 `X-Kobo-Sync: continue`。GET `/v1/library/{Ids}/metadata`、GET/PUT `/v1/library/{Ids}/state`、登记的原件和封面链接仅对已授权非私密 EPUB 开放。Kobo 定位独立保存。管理员 DELETE 设备后凭据失效，备份和恢复不带设备及关联状态。既有 kind=kobo 的一次性浏览器单书领取保留。

## 阶段 67 增量协议

以下均沿用 /api/v1 前缀和原鉴权、CSRF 及响应封装。

- GET /books/{bookId}/reading-log 保留 cursor、limit、items、nextCursor。新增可选 from、to（YYYY-MM-DD，含首尾）、tz（IANA，默认 Asia/Shanghai）、sort（newest 默认、oldest、duration 最长优先）。按 endedAt 本地日归属。第一页提供 summary 的 totalSeconds、totalSessions、totalPages、activeDays、firstAt、lastAt、longestSeconds、averageSeconds，首尾为最早开始和最近结束或 null，平均取整数秒。trend 按日期升序列出有记录的 {date,totalSeconds,sessions}。筛选变化后重取首页。
- POST /books/batch 可附 series 指定原系列名。存在不在该系列或已回收的卷返回 409 series_conflict，不写任何条目。updated 仍表示去重后处理量。
- GET /books/{bookId}/annotations 保留 before，新增互斥的 page（从 1 起）、spineIndex（从 0 起）、id。PDF 任一矩形命中即返回；无匹配时 items 为空。标注和 reading-entries 中的 selection 增加 color（yellow 默认、green、blue、pink）。GET /reading-entries 的 color 仅命中该色高亮。type=highlight|note|saved|chapter 分别筛选高亮、笔记、收藏或章节。保留 view=all 以包含纯高亮。首页 counts:{highlighted,notes,saved} 统计当前全部筛选条件匹配的所有条目，可重叠，books 继续提供该视图和书籍标签下的可选书名。PUT 标注支持 field=highlighted 且 value=true 时提供 color；按编号可仅提交 color。expected、desired 可选颜色，旧客户端省略时不比较或覆盖颜色。漫画使用 comic-page，rects 为空，quote 由服务器固定为“第 X 页”，支持 note 和 saved。
- POST /metadata-providers/{id}/test 请求体为 {}，仅测试已启用的自定义来源。成功返回 {ok:true,elapsedMs,matches}，空结果也可成功，不返回候选、认证资料或内部错误。备份接口保持现有语义。

## 网络小说

所有路径均在 `/api/v1/novels` 下，沿用既有认证、CSRF、data/error 信封。站点标识为 ixdzs8、69shuba、piaotia、qidian、fanqie、qimao、zongheng。资源 ID 为不透明字符串，时间为 UTC RFC3339，修订号为整数。未保存修订号为 0。
- GET 根路径列出 items 和 sites。POST /preview 预览，POST 根路径确认入库。提交 url，可指定 novelId 加源，manual 可提供 schemaVersion=1、url、title、author、summary、partial、chapters，章节包含 title、url 和可选 text、locked。PUT /sites/{site} 设置 enabled。
- GET /{id} 返回作品，DELETE 移除。GET /{id}/sources/{sourceId}/chapters 返回 items。POST /{id}/refresh 提交 sourceId。DELETE /{id}/sources/{sourceId} 不允许移除当前源。GET /{id}/chapters/{chapterId} 仅读本地；POST 传空对象按需抓取，传 text 保存可见纯文本。DELETE /{id}/cache 清理联网正文。
- PUT /{id}/progress 提交 sourceId、chapterId、offset（0 至 1）、anchor、baseRevision，冲突 409 progress_conflict。GET/PUT /{id}/preferences 读写 value 和修订号。GET/PUT /{id}/annotations 列出或保存书签、笔记和划线。DELETE /{id}/annotations/{markId}?baseRevision=n 删除。偏好和标注写入均比较 baseRevision。

### 网络小说数据与限制

- 作品为 `{id,title,author,summary,sourceId,sources,progress,updatedAt}`。来源为 `{id,site,url,title,author,count,partial,manual,checkedAt,lastError,latestTitle}`。站点为 `{id,name,enabled}`。启停仅控制网络访问。
- 预览返回 `{site,url,title,author,summary,partial,chapters,chapterUrl}`。目录序号 index 从 0 开始，已入库项为 `{id,title,url,index,locked,cached}`。正文响应增加 text、hash。预览不回传正文，无章可预览但不可入库。每本最多 32 个来源，每个目录最多 20,000 项，每次导入最多 16 MiB。按来源 URL 去重，手动加入同一作品的同一来源时可补章，空白正文不覆盖原文。
- 进度响应为 `{sourceId,chapterId,offset,anchor,revision,updatedAt}`，锚点最多 512 个字符。切源时目标章须属于目标源且已存正文。旧版本重复提交相同位置幂等成功。偏好为 `{revision,value}`，value 可含 autoUpdate、conversion（original、cn、t）、reflow 与 replacements。reflow 沿用阅读器可重排字段校验。替换规则最多 6,000 字、32 行非空规则，每侧最多 120 字。
- 标注为 `{id,chapterId,sourceId,kind,offset,quote,note,color,revision,updatedAt}`。写入时省略 sourceId、updatedAt，将 revision 改为 baseRevision。新建省略 id，修订为 0。kind 可为 bookmark、note 或 highlight，颜色可为 yellow、green、blue 或 pink。笔记和引文分别最多 8,192 字。进度、偏好和标注版本不一致分别返回 409 progress_conflict、preferences_conflict 或 annotation_conflict，details.current 提供当前值。
- 仅使用本地内容、站点停用、原站需要验证或权限受限分别返回 403 novel_offline、novel_disabled、novel_verification 或 novel_restricted。404 novel_uncached 表示本机服务尚无正文。422 novel_manual 需人工补录，novel_encoding 表示字形异常，novel_incomplete 表示材料不足或超限。429 novel_busy 表示本地或原站请求达到上限，502 novel_unavailable 表示响应异常。原站的 403、429、503 单独出现不能证明需要验证。明确的挑战头或验证页证据才返回 novel_verification，普通 403 返回 novel_restricted。
