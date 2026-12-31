# iRead Server

[项目首页](../README.md) · [贡献指南](../CONTRIBUTING.md) · [使用与运维](../docs/README.md)

| 任务 | 接口与实现 |
| --- | --- |
| 启动、诊断 | [配置](#配置) · [健康检查](#健康检查) · [存储目录](#sqlite-与原件) |
| 管理员与身份 | [认证及 CSRF](#认证会话与-csrf) · [OIDC](../docs/deployment.md#oidc-登录) |
| 导入书籍 | [上传和任务](#上传书库与后台任务) · [目录导入](#目录导入与文档进度) |
| 对接阅读器 | [原件和位置](#阅读器数据与原件) · [可重排格式](#可重排阅读与偏好) · [书签和章节](#书签与章节) |
| 管理数据 | [设备及隐私](#设备任务与内容隐私) · [备份与恢复](../docs/deployment.md#在线备份与隔离恢复) · [测试](#测试与契约) |

Go 服务同源提供 Web 静态资源、图书原件、阅读数据和 `/api/v1`。它使用 SQLite 保存单管理员账号、书库、进度与设置，由后台索引任务提取封面、漫画页和文档预览。

开发需要 Go 1.26 及已构建的 `web/dist`。完整本地联调见[开发与贡献](../CONTRIBUTING.md)。容器入口、TLS、冷备与恢复见[部署指南](../docs/deployment.md)。开发直接运行时按需传入环境变量，使用仓库根目录的 Compose 时从 `.env.example` 复制模板并填写 `.env`。若直接部署镜像，请使用[独立安装入口](../README.md#快速开始)。

## 配置

| 变量 | 默认值（`cd server` 开发） | 说明 |
|---|---|---|
| `IREAD_ADDR` | `127.0.0.1:8080` | 监听地址；默认仅允许 `127.0.0.1`/`::1`/`localhost` |
| `IREAD_ALLOW_NON_LOOPBACK` | 空（拒绝） | 设为 `1` 才允许 `0.0.0.0`/`::`/`:` 等非回环监听 |
| `IREAD_ENV` | `development` | `development`/`staging`/`production`；`production` 下设置 `IREAD_DEV_NO_AUTH=1` 会启动失败 |
| `IREAD_DEV_NO_AUTH` | 空（关闭） | 仅开发：显式设为 `1` 时跳过密码、会话、CSRF 与 Origin 校验；不得在生产启用 |
| `IREAD_SETUP_TOKEN` | 空（不启用） | 可选的首次安装令牌；设置后 `POST /auth/setup` 必须提供该令牌，适用于反向代理/容器部署。令牌只通过请求体或请求头传递，不写入 URL、日志或响应 |
| `IREAD_PUBLIC_ORIGIN` | `http://127.0.0.1:8080` | 浏览器访问的公开来源，用于 Origin/Referer 与 Secure Cookie 判定；HTTPS 时自动启用 Secure Cookie |
| `IREAD_BOOKS_DIR` | `../data/books` | 原件与 `.staging` 临时目录；上传/索引实际使用 |
| `IREAD_DB_DIR` | `../data/db` | SQLite 目录，数据库文件为 `iread.db` |
| `IREAD_CACHE_DIR` | `../data/cache` | 封面、漫画页等派生缓存目录；上传/书库/worker 必须共享同一路径 |
| `IREAD_WEB_DIR` | `../web/dist` | 前端构建产物目录，不自动创建 |
| `IREAD_LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` |
| `IREAD_LOG_FORMAT` | `text` | `text`/`json` |
| `IREAD_INDEX_WORKERS` | `1` | 索引 worker 数；上限固定为 1，非法/越界值收敛为 1 |
| `IREAD_PDF_COVER` | `auto` | PDF 首屏封面：`auto` 用 `pdftoppm` 渲染第一页（工具缺失/失败/超时只 WARN，不阻断索引）；`off` 完全跳过 |
| `IREAD_BACKUP_DIR` | 未启用 | 独立私有的已存在可写目录，备份、校验和独立恢复使用 |
| `IREAD_IMPORT_DIR` | 未启用 | 只读递归扫描目录，须与 Web 及存储目录隔离，启动和每 30 分钟扫描一次 |
| `IREAD_METADATA_AUTO` | `off` | 开启时仅对 EPUB、PDF、CBZ、CBR 在索引成功后异步查询，TXT、Markdown 和 Office 不自动联网 |
| `IREAD_METADATA_PROVIDERS` | `google,openlibrary` | 内置 provider 启用顺序；仅支持 `google/openlibrary/douban`，未知值启动失败 |
| `IREAD_GOOGLE_BOOKS_KEY` | 空 | 可选 Google Books API key；未设置时走免 key 配额，不写入日志 |
| `IREAD_DOUBAN_ENABLED` | `0` | 是否启用豆瓣 provider（HTML 解析，默认关闭） |
| `IREAD_SIYUAN_URL` | 空 | 思源 HTTPS 根地址，仅本机回环允许 HTTP |
| `IREAD_SIYUAN_NOTEBOOK` | 空 | 已打开的可写笔记本 ID |
| `IREAD_SIYUAN_TOKEN` | 空 | 服务端保存的 API 令牌，不返回浏览器 |
| `IREAD_TRANSLATION_URL` | `https://mtrans.soocoo.xyz/imme` | 可配置服务可达的 MTranServer 兼容地址，使用 `/imme` 协议 |
| `IREAD_TRANSLATION_TOKEN` | 空 | 自定义服务可选令牌，仅随显式配置的地址发送 |

启动时会将路径转为绝对路径并清理，创建三个存储目录（权限 `0750`），再写入临时文件验证可写。三个存储目录与 `IREAD_WEB_DIR` 规范化并解析符号链接后不得相同或相互包含（含父子关系）；`IREAD_WEB_DIR` 必须存在、不得为 `/`，并通过 `os.Stat`/`os.SameFile` 检查是否与存储目录指向同一底层目录（含 bind mount）。配置或数据库初始化失败会输出错误并以非零状态退出，不会静默换目录。Web 目录内缺少或清空 `index.html` 时，客户端路由统一 404，健康检查返回 503。

`IREAD_PUBLIC_ORIGIN` 必须是仅含 scheme/host/port 的绝对 URL（可带结尾 `/`），不得包含路径、查询、片段或用户信息；启动时会规范化为显式端口。它必须与浏览器地址栏一致，否则登录/setup/logout 等写操作会因 `invalid_origin` 被拒绝。HTTPS 来源下 `iread_session`/`iread_preauth` 自动带 `Secure`。服务不从 `X-Forwarded-*` 推断浏览器来源。反向代理场景请显式配置 `IREAD_PUBLIC_ORIGIN`。

## API 摘要

管理 API 的成功响应遵循 `{"data": ...}` 结构。以下为典型错误响应。

```json
{"error":{"code":"invalid_request","message":"可理解的中文","requestId":"32位十六进制","details":{}}}
```

每个响应带 `X-Request-Id`；API 与 `/healthz` 使用 `Cache-Control: no-store`；不开放 CORS；错误体不包含 SQL、堆栈或磁盘路径。方法不支持返回 JSON `405 invalid_request`。

### 认证、会话与 CSRF

认证是单管理员门禁，没有注册、用户名、角色或多用户体系。密码使用 Argon2id（`m=65536 KiB,t=3,p=2`，16 字节独立 salt，32 字节 key）生成标准 PHC 字符串，校验使用常量时间比较；数据库只保存散列。密码要求至少 10 个 Unicode 字符、最多 128 字节，不裁剪、不强制组合复杂度。密码、会话 Token、CSRF Token 不写入 URL、日志或错误响应，也不由前端持久化。

公开端点只有：

- `GET /api/v1/auth/status`：返回
  ```json
  {"data":{"initialized":false,"authenticated":false,"csrfToken":"...","csrfExpiresAt":"2026-11-10T12:15:00Z","passwordConfigured":false,"setupTokenRequired":false}}
  ```
  无有效会话时创建 15 分钟预认证上下文并设置 HttpOnly `iread_preauth` Cookie；已登录时基于会话轮换 CSRF。响应 `no-store`，不返回原始会话 ID。`passwordConfigured` 表示当前是否有本地密码，`oidcEnabled` 表示已配置 OIDC（空库也可用），`oidcConfigError` 表示配置错误。`setupTokenRequired` 表示本地初始化需要安装令牌，前端据此显示安装令牌输入框；响应不包含令牌本身。
- `POST /api/v1/auth/setup`：仅在未初始化且 OIDC 关闭时允许，OIDC 已启用或配置错误时返回 `409 oidc_required`。请求体 `{"password":"..."}`。未配置 `IREAD_SETUP_TOKEN` 时仅允许 `RemoteAddr` 为回环地址；配置后必须通过请求体 `setupToken` 或请求头 `X-Setup-Token` 提供令牌，使用常量时间比较，缺失或错误返回 `403 forbidden`、`details.reason=setup_token_invalid`，此时不再要求回环地址。成功 `201` 并创建管理员、会话，销毁预认证上下文；已初始化或并发 setup 失败返回 `409 already_initialized`；未配置令牌且非回环返回 `403 forbidden`、`details.reason=local_only`。令牌不写入 URL、日志或响应。
- `POST /api/v1/auth/login`：请求体 `{"password":"..."}`；成功 `200` 并建立新会话、轮换会话与 CSRF；未初始化 `409 not_initialized`；密码错误 `401 unauthenticated`。
- `POST /api/v1/auth/oidc/start` 接受 `{returnTo}`，使用预认证 Cookie 和 CSRF，返回授权地址。`GET /api/v1/auth/oidc/callback` 验证同一浏览器的回调，成功后在同一事务内消费预认证、创建缺失的管理员并签发会话，随后 `303` 返回应用。提供方的错误只显示固定提示。
- `POST /api/v1/auth/logout`：成功 `204`，撤销当前会话并清理 Cookie；无会话但持有有效预认证 CSRF 上下文时仍返回 `204`。

登录后 `GET /api/v1/auth/status` 包含 `profile`，其中 `method` 为 `oidc`、`password`、`development` 或 `unknown`，可选字段为 `preferredUsername`、`name`、`avatarUrl`。登录时在同一事务内写入会话和展示资料，重启后保留。登录方式不参与权限判断。密码会话不携带 OIDC 资料，旧会话缺少展示资料时允许重新登录补取。退出、撤销、到期和备份处理见[账号资料与头像](../docs/deployment.md#账号资料与头像)。

`GET /api/v1/auth/avatar` 只返回当前有效会话的 PNG，设置 `no-store` 和同源资源策略。未认证返回 401，无图片返回 404。上游仅支持 [Pocket ID 的公开头像](../docs/deployment.md#账号资料与头像)，限 1.5 秒、1 MiB、单边 2048 像素。服务居中裁切并重新编码为最大 128 像素的正方形 PNG，浏览器无需访问上游图片服务器。

受保护的 `POST /api/v1/auth/password` 接受 `{"password":"..."}`，仅允许有效会话为无密码管理员一次性补设本地密码。使用与初始化相同的校验规则，失败按会话独立限流。写入同时检查会话有效性和密码仍未设置，成功返回 `200` 和 `data.passwordConfigured=true`，重复或并发失败返回 `409 password_already_set`。开发免认证模式不可使用此接口。未设密码以空散列标识，密码登录直接返回 `401`。

setup/login 与所有写操作一样必须带 `X-CSRF-Token`。服务端按当前会话或预认证上下文校验 Cookie 绑定、SHA-256 hash、有效期和来源：

- `Origin` 必须与 `IREAD_PUBLIC_ORIGIN` 完全同源；`Origin: null`、跨源或缺失且无同源 `Referer` 时返回 `403 invalid_origin`。
- 缺失、错误或轮换前的 Token 返回 `403 forbidden`，`details.reason=csrf_invalid`；过期返回 `csrf_expired`。
- 登录/setup 成功后 CSRF 与会话一起轮换；客户端只应在内存保存，收到 CSRF 失败后重新 `GET auth/status`。

反向代理或容器部署时，`RemoteAddr` 是代理/容器网络地址，不能作为 setup 的来源边界。此类部署必须设置 `IREAD_SETUP_TOKEN`（首次安装时通过页面输入或 `X-Setup-Token` 请求头提供），或在完成初始化前确保 `/api/v1/auth/setup` 对外不可达。未设置令牌时，服务端仍只接受回环 `RemoteAddr`。

健康检查、认证状态、setup、本地登录、OIDC 发起及回调都是预登录入口。受保护的 `/api/v1/*` 要求有效会话，写操作要求 CSRF。静态 Shell 本身公开，由前端 AuthGate 渲染 setup/login。显式开发免认证模式见下节。

Cookie 与有效期：

| Cookie | 内容 | 属性 | 有效期 |
|---|---|---|---|
| `iread_session` | 32 字节随机值 base64url；数据库只存 SHA-256 | `Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`，HTTPS 时 `Secure` | 绝对 30 天，空闲 7 天；`last_seen_at` 最多每 60 秒更新一次 |
| `iread_preauth` | 32 字节随机值 base64url；数据库只存 SHA-256 | 同上，`Max-Age=900` | 15 分钟，仅用于建立 CSRF 上下文 |

登录失败与 setup 按客户端 IP 限流 5 次/15 分钟；超限返回 `429 rate_limited`、`Retry-After: 900` 与 `details.retryAfterSeconds=900`，成功认证后清零。会话在服务重启后仍有效；退出会撤销会话，旧 Cookie 无法继续访问。

### 配置可选的 OIDC 管理员登录

1. 新库可直接使用指定身份首次登录。为正式实例配置 HTTPS 和正确的 `IREAD_PUBLIC_ORIGIN`，使用正常认证模式。
2. 在身份提供方注册服务端应用，启用授权码及 PKCE S256，允许 `openid profile`。登记 `<公开来源>/api/v1/auth/oidc/callback` 为回调地址，省略默认的 `443` 端口。发行方地址使用提供方公布的 Issuer，允许的 Subject 使用该客户端 ID Token 中的 `sub`。
3. 在服务端环境填写 `IREAD_OIDC_ISSUER`、`IREAD_OIDC_CLIENT_ID`、`IREAD_OIDC_CLIENT_SECRET` 和 `IREAD_OIDC_SUBJECT`，将 `IREAD_OIDC_ENABLED` 设为 `on` 后重新启动服务。使用 Compose 时填写 `.env`，再用 `docker compose up -d --force-recreate iread` 让新配置进入容器。[配置示例](../.env.example)

OIDC 验证通过后使用同一个本地管理员会话，退出继续撤销 iRead 会话。已有密码可继续使用。纯 OIDC 管理员关闭 OIDC 前应先[补设本地密码并验证恢复能力](../docs/deployment.md#避免失去登录权限)。开发测试可使用环回 HTTP，现有免密码预览不显示 OIDC 按钮。

### 开发免认证模式（仅开发）

显式设置 `IREAD_DEV_NO_AUTH=1` 后，服务跳过所有 `/api/v1/*` 的会话、CSRF 与 Origin 校验，注入合成开发上下文；不创建管理员、会话或预认证上下文，也不签发真实 Cookie。默认未设置时认证行为完全不变。

- `GET /api/v1/auth/status` 返回固定状态：
  ```json
  {"data":{"initialized":true,"authenticated":true,"devNoAuth":true,"profile":{"method":"development"},"passwordConfigured":false,"setupTokenRequired":false,"csrfToken":"dev-no-auth","csrfExpiresAt":"2099-12-31T23:59:59Z"}}
  ```
  前端应以 `devNoAuth:true` 判断免登录模式，无需保存 CSRF 或跳转登录页。
- `POST /api/v1/auth/setup` 返回 `409 already_initialized`；`POST /api/v1/auth/login` 返回同一开发状态且不校验密码、不签发会话；`POST /api/v1/auth/logout` 返回 `204` 并清理残留 Cookie。
- 上传、阅读进度、书签和一般设置无需 Cookie 或 `X-CSRF-Token`。设备与思源授权仍要求真实会话，开发身份不能代替设备凭据。
- 启动时输出 WARN；非回环监听时 WARN 明确提示任何能访问端口的人都可读写数据。日志不输出令牌。
- 生产保护：`IREAD_ENV=production` 与 `IREAD_DEV_NO_AUTH=1` 同时设置时配置加载失败、进程以非零状态退出；未知 `IREAD_ENV` 也直接拒绝，避免拼写错误绕过保护。该开关仅可用于本机或可信开发网络。

### 上传、书库与后台任务

以下端点均要求有效会话；所有非只读请求还必须携带 `X-CSRF-Token` 并通过同源校验。成功统一为 `{"data":...}`，分页列表额外返回 `meta.nextCursor/total`。

- `POST /api/v1/uploads`：JSON `{clientUploadId,fileName,byteSize}`，创建 `201`；同一 `clientUploadId` 且元信息一致返回 `200` 既有意图；同名不同大小 `409 state_conflict`。接受 EPUB、MOBI、AZW3、FB2、FB2.ZIP、PDF、CBZ、CBR、Markdown（`.md` 和 `.markdown`）、TXT、DOCX、DOC、RTF 和 ODT，一般单文件上限 1 GiB，MOBI、AZW3、FB2 和 FB2.ZIP 原件各限 64 MiB。文档预览另有格式和资源上限。
- `PUT /api/v1/uploads/{uploadId}/content`：原始字节流（不接受 multipart），`Content-Length` 必须等于预留大小；成功返回 `stored` 或 `duplicate` 的 UploadDTO。服务端流式写 `books/.staging/<uploadId>.part`、校验 SHA-256/大小、真实格式与归档安全，再原子保存并排入 `book.index` 任务。校验失败返回 `422 invalid_file`，`details.reason` 为稳定白名单原因，并同步写入 `upload_intents.error_reason` 与 WARN 日志（仅 uploadId、展示名、预留大小和原因，不含文件内容或绝对路径）。EPUB 的 `mimetype` 允许被 deflate 压缩或不在首个条目，但解压后必须严格等于 `application/epub+zip`（读取上限 64 字节）；ZIP 加密、路径穿越、重复条目、解压预算与压缩比检查仍全部生效。CBR 的上传校验只确认 RAR4/RAR5 签名与 1 GiB 大小：签名有效即 `Readable=true`、`UnsupportedReason=""`、`PageCount=0` 并排入索引，页数由漫画索引/C6 manifest 解析；加密、多卷、损坏等无法仅靠签名判定的问题不在上传期下结论，由 C6 返回真实错误。
- `GET /api/v1/uploads/{uploadId}`：查询上传状态；失败记录的 `error` 对象在 `code/message/retryable` 之外可带 `reason`，与 PUT 错误包络的 `details.reason` 一致。`POST /api/v1/uploads/{uploadId}/cancel`：仅取消尚未保存原件的意图，已完成返回 `409 upload_completed`。
- `GET /api/v1/reading-entries` 返回 `{items,next,books?,counts?}`。可用 `bookId` 按书过滤，默认只含章节及选段收藏和有笔记的记录。可用 `tag` 精确筛选书籍标签。单书及全库均可选 `view=all`，加入仅划线记录。首页的 `books` 为该视图可选书目。用 `type` 选择划线、笔记、收藏或章节（`highlight`、`note`、`saved`、`chapter`），用 `color` 过滤划线颜色。首页 `counts.total` 为当前筛选下的全量条数，空集返回 0。分类计数 `highlighted`、`notes`、`saved` 可重叠。续页省略 `books` 和 `counts`。可选 `q` 为去除首尾空白后最多 500 个字符的字面子串，匹配选文、笔记和章节标题，ASCII 大小写不敏感。每页最多 100 条，下一页在 `before` 原样传上页 `next`。两类记录按统一创建序号降序，重复编辑不改变位置。迁移前条目保留原相对顺序，之后新增条目返回 UTC `createdAt`。旧版类型游标在对应记录存在时可继续使用。`/api/v1/excerpts` 保持仅返回收藏选段。
- `GET /api/v1/books`：真实书库分页；支持 `q`（标题/副标题/作者/标识符/出版社/系列/原始文件名）、`format`、`readingState=unread|reading|finished`、`sort=recent-added|recent-read|title|updated`、`cursor`、`limit`（1–100）。`recent-read` 按 `reading_progress.updated_at DESC`，无进度书籍排后；cursor 绑定 q/format/readingState/sort。书库筛选与智能书架共用读态。`finished` 沿用人工完成与自然完成的统一判定。未完成且有正进度或已确认重读属于 `reading`。未完成、未确认重读且无进度或进度为 0 属于 `unread`。列表项包含 `subtitle`（来自 `book_metadata.subtitle`，无值为 `null`），其余字段、游标与 `meta.total` 语义不变。
- `GET /api/v1/books/{bookId}`：详情含原件 SHA-256 `fileVersion`、格式、大小、副标题、元数据、索引任务与 `readingCapabilities`。`readingCapabilities` 与对应格式 manifest 对齐：EPUB `ready` 可读（`toc/bookmarks/settings/text-selection`）；PDF 仅 `ready` 且元数据提取状态非 `unsupported` 可读（`bookmarks/settings/text-selection`）；CBZ `ready` 可读（`bookmarks/settings`）；CBR 完成索引并进入 ready 后可读，旧版 unsupported 返回 `cbr_parser_pending`，索引错误为 `cbr_index_failed`。其余不可读原因为稳定的 `not_ready`/`index_failed`/`drm_protected`/`pdf_encrypted`/`unsupported_archive`；capability 列表只声明 Server 实际支持项，不把前端搜索等能力混入 manifest 能力位。
- `PATCH /api/v1/books/{bookId}`：JSON `{"title":"..."}` + CSRF/Origin。`title` trim 后 1–500 个 Unicode 字符，拒绝 NUL/控制字符与非法 UTF-8；空/纯空白/超长/控制字符/非法 UTF-8/未知字段/类型不符等语义校验统一返回 `422 invalid_request`，`details` 含 `field` 与 `reason`；JSON 语法错误 `400`，非 JSON Content-Type `415`，超过 64 KiB `413`，未知书 `404`，`books.status=indexing` 返回 `409 state_conflict`（`details.reason=index_in_progress`）。成功 `200` 返回完整 BookDetail。磁盘原件同步重命名为 `books/<bookId>/<安全书名>.<原扩展名>`：替换 `/ \ : * ? " < > |`、控制字符与 NUL，折叠空白、去首尾点和空格、UTF-8 截断到约 200 字节，空回退 `book-<bookId>`；目标已存在时追加 ` (2)`、` (3)`…，不覆盖其他文件。随后单事务更新 `books.display_title`、`books.updated_at`、`book_files.original_file_name`、`book_files.storage_rel_path`；数据库失败时把文件移回旧路径。`fileVersion` 仍是内容 SHA-256，改名不改变下载/阅读 URL 的版本语义；允许重名，重复提交同名不移动文件。
- `GET/HEAD /api/v1/books/{bookId}/download`：认证后流式返回当前原件；`Content-Type` 取 `book_files.media_type`（空则 `application/octet-stream`），`Content-Disposition: attachment` 文件名为显示书名+原扩展名（中文/非 ASCII 使用 `filename*`），带强 `ETag: "<sha256>"`、`Cache-Control: private, no-cache`、`Accept-Ranges: bytes`，支持 HEAD、Range 与 304。书/文件不存在 `404`，登记大小与磁盘文件不一致等存储异常 `503 storage_unavailable`；非 GET/HEAD 返回 `405` 与 `Allow: GET, HEAD`。该端点与 PDF `/versions/{fileVersion}/content` 相互独立，后者 header 语义不变。上传初始仍保存为 `books/<bookId>/<sha256>.<ext>`，只有显式改名才切换为书名；旧书不做批量迁移，所有阅读/索引/下载路径均读取数据库 `storage_rel_path`。
- `GET /api/v1/books/{bookId}/cover?variant=grid|detail&v=<indexVersion>`：受限派生 JPEG；`ETag`/`If-None-Match` 返回 304，成功为 `Cache-Control: private, no-cache`，旧版本/未提取返回 404。当前未持久化封面像素尺寸，`cover.width`/`cover.height` 恒为 `null`；前端 `coverRatio=original` 暂回退 2:3，待索引持久化尺寸后再按原始比例展示。
- `GET /api/v1/tasks/{taskId}`：任务 DTO（状态、attempt、十进制 revision、progress、error）。
- `POST /api/v1/tasks/{taskId}/retry`、`POST /api/v1/tasks/{taskId}/cancel`：JSON `{baseRevision}`；重试/取消受 revision 与状态机约束，成功分别返回 `202`。`book.index` 重试会把书籍重新置为 `indexing`；`cache.clear`（`bookId=null`）重试只重排任务，不写书籍或元数据状态。
- `GET /api/v1/cache/usage` 返回服务端派生缓存的真实 `{derivedBytes,entries,byKind,task}`。`byKind` 包含 `covers`、`comic` 和 `documents`，均提供 `{bytes,entries}`，分项合计等于总量。统计限于对应派生目录内的普通文件。`task` 为最近一次 `cache.clear` 任务或 `null`。
- `POST /api/v1/cache/clear`：JSON `{scope:"reading-derived"}` + CSRF，成功 `202 {taskId}`。已有 queued/running 的 `cache.clear` 时返回同一任务（幂等），终态后再次请求创建新任务。清理范围仅限上述派生目录，绝不删除 books/db、原件、阅读进度、书签、单书偏好或全局设置；部分失败以 `cache_clear_failed`、`retryable=true` 反映，可通过 `POST /api/v1/tasks/{taskId}/retry` 重试同一任务，也可重新发起清理。`CacheHandlers.RegisterCacheRoutes` 负责注册这两个路由，由 Server 集成层接入。
- 在线元数据（新增，全部要求有效会话；写操作需要 `X-CSRF-Token`）：
  - `POST /api/v1/books/{bookId}/metadata/refresh`：按当前元数据（ISBN 优先，其次 title+author）抓取候选，只补写空白字段。响应 `{bookId,filledFields,coverFilled,metadataSource,coverSource,fetchedAt,failedSources,candidateCount}`。无候选时 `filledFields=[]` 且 `fetchedAt` 仍更新；上游全部失败时返回 200 并只列 `failedSources`，本地元数据不变。
  - `GET /api/v1/books/{bookId}/metadata/candidates?q=`：返回 `{candidates:[{title,subtitle,authors,publisher,publishedAt,language,identifier,series,seriesIndex,coverUrl,source,score}]}`；`q` 为空时用书籍自身 title/author/ISBN。`coverUrl` 只是候选展示值，服务端不会直接把它写入书籍。
  - `POST /api/v1/books/{bookId}/metadata/apply`：JSON `{source,title,subtitle,authors,publisher,publishedAt,language,identifier,series,seriesIndex,coverUrl,applyTitleToDisplay}`。只写请求中显式给出的字段，且只填空字段；`applyTitleToDisplay` 默认 `false`，即使为 `true` 也不会覆盖用户通过 `PATCH` 改过的显示书名。封面地址必须通过 SSRF 校验与图片解码。
  - `POST /api/v1/metadata-providers/{id}/test` 接受空对象，使用已启用来源的认证配置发送固定测试词，返回 `{ok,elapsedMs,matches}`。禁用来源返回 409，离线返回 403，外部请求失败或格式无效返回 502。
  - `GET/POST /api/v1/metadata-providers`、`PUT/DELETE /api/v1/metadata-providers/{id}`（`/api/v1/metadata/providers` 为同组别名）：外部源 `{name,baseUrl,authHeader,authValue,enabled,priority,allowPrivate}`。`authValue` 只写不读，响应仅返回 `hasAuthValue`；`baseUrl` 默认拒绝 localhost/私网/链路本地/云元数据，只有 `allowPrivate=true` 才允许内网地址。外部源契约：`GET {baseUrl}/search?title=&author=&isbn=` 返回 `{"results":[Candidate...]}`；可选 `GET {baseUrl}/isbn/{isbn}` 返回单个 Candidate。
  - `GET/PUT /api/v1/metadata/field-priority`：`{priority:{title:[source...],author:[...],cover:[...],series:[...]}}`，字段名受限，来源去重；只影响候选选择顺序的配置，不改变“只填空字段”。
- 元数据候选缓存写入 `metadata_cache(query_key,source,response_json,fetched_at)`，读取有效期默认 7 天。缓存键使用规范化查询和来源名，自定义来源还使用 ID 和配置更新时间，凭据和地址不入缓存键。低频维护删除超过 30 天的行。索引完成后的自动抓取独立预算 20 秒，单来源 8 秒、整轮 15 秒。无网络时记录各来源失败，书籍仍可进入 `ready`。`field-priority` 按 `title/author/cover/series` 的来源顺序选首个匹配候选，自动补全只填空白字段。重索引没有提取到某可选字段时保留既有值。
- manifest、阅读资源、进度、书签与阅读设置路由见下一节；未知子路径仍返回 JSON 404。

上传成功后的任务由 SQLite 队列 + 单 worker 执行；worker 空闲时按 1 秒轮询并接受任务重试/取消的即时唤醒。`book.index` 阶段为 metadata → toc → cover → finalize，封面写入 `<IREAD_CACHE_DIR>/covers/<bookId>/<indexVersion>/`，失败不阻塞书籍进入 `ready`，以 `partial` 反映提取不完整。PDF 在 `IREAD_PDF_COVER=auto` 时用容器内 `pdftoppm -f 1 -l 1 -jpeg -r 80 -scale-to 800` 渲染首屏（5s 预算、输出 ≤10 MiB、临时文件随机命名并写入容器 tmp、子进程不继承敏感环境）；渲染失败/超时/工具缺失只 WARN，封面保持 `null` 且 `extraction_status` 仍为 `ok`，因为元数据与页数完整。EPUB 的 `META-INF/encryption.xml` 只在声明内容加密或未知算法时标记不可读；IDPF/Adobe 字体混淆不阻止元数据、目录和封面提取。CBR 索引直接调用 C6 漫画解析器构建 manifest：`page_count` 与自然排序页列表来自真实 RAR4/RAR5 解析（含固实归档），TOC 固定为空数组，封面取自然排序首图的 screen 派生图再生成 grid/detail；索引成功写 `ready` 并递增 `index_version`，原件字节不变。加密、多卷、不安全路径/链接、归档预算超限、损坏和解析超时分别以 `encrypted_archive`、`unsupported_archive`、`unsafe_archive`、`archive_limit`、`invalid_archive`、`parser_timeout` 失败，书籍落到 `error` 且不写页数或封面；其中仅 `parser_timeout` 与原件暂时不可用（`file_unavailable`）允许重试。漫画解析使用 C6 的 60 秒单次预算并继承任务级 timeout/cancel，失败任务不会卡住后续队列。`cache.clear` 与 `book.index` 共用同一 FIFO 队列串行执行，进度阶段为 `clear → done`，不会删除派生目录之外的内容。worker 启动时及每 24 小时低频清理超过 30 天的进度幂等记录（每书仍保留最近 200 条）、过期上传意图和终态旧任务；每本书/每种任务的最新任务始终保留。

### Markdown、TXT 和 Office 预览

书库保留文档原件及扩展名。Markdown 和 TXT 预览支持不超过 8 MiB 的 UTF-8 或带 BOM 的 UTF-16 文件，显示内容转为 UTF-8。DOCX、DOC、RTF、ODT 使用服务器本地 LibreOffice Writer 与中文字体生成派生 PDF。Docker 运行层包含这两项依赖，裸机运行时需自行安装。Linux 内核还需支持 [Writer 进程隔离](../docs/deployment.md#office-转换隔离)。预览失败可在书籍详情重试，原件仍可下载。

### 目录导入与文档进度

- `GET /api/v1/books/{bookId}/document-preview` 另返回 `position` 和 `revision`，无进度时为 null 和 0。`PUT /api/v1/books/{bookId}/document-position` 接收 `{fileVersion,previewVersion?,baseRevision,position}`。TXT/Markdown 位置为 `{kind:"line",line,chunk,offset}`，行号从 1 开始，块从 0 开始。Office 位置为 `{kind:"page",page,offset}`，页码从 1 开始，必须传派生版本。offset 范围 0–1。成功返回 `{position,revision}`，相同位置重试不增加修订。版本或修订冲突返回 409，重新查询后选择，越界返回 400。
- `GET /api/v1/imports` 返回 `{enabled,running,scanned,imported,duplicates,unchanged,failed,errors,finishedAt?}`。导入目录只能由部署者设置，POST 同一路径启动一次扫描，返回 202 和状态。未配置或已有任务执行时返回 409。错误列表最多 50 条 `{file,reason}`，仅含文件名。自动和手动扫描复用已有上传校验与索引。新增路由沿用管理员认证，写操作要求同源和 CSRF。

书籍详情从 `GET /api/v1/books/{bookId}/document-preview` 取得内容地址和当前版本。Office 的派生文件支持 `HEAD` 和 Range，原件下载继续使用 `/api/v1/books/{bookId}/download`。清理服务端派生文件后可重新生成预览。这些文档入口以在线预览为主，PDF、EPUB 和漫画的正式阅读记录继续由各自引擎保存。

### 阅读器数据与原件

以下端点均要求有效会话；`PUT`/`POST`/`DELETE` 还需要 `X-CSRF-Token` 与同源校验。阅读器 GET 响应使用 `private, no-store`，不会进入公共缓存。

- `GET /api/v1/books/{bookId}/manifest`：按 `books.format` 统一分发。EPUB 返回并可按需持久化当前 `fileVersion` 的完整 manifest；CBZ/CBR 返回自然排序页与页变体；PDF 返回最小 manifest（`contentHref/byteSize/etag/pageCount`，目录为空，`pageCount` 只取已提取元数据，未知为 0）。统一状态矩阵：`ready` 且元数据提取状态非 `unsupported` 返回 200 且 `canRead=true`；索引未完成（`indexing` 等未就绪状态）返回 200、`canRead=false`、`unavailableReason=not_ready`，客户端应等待 `book.index` 任务成功并重新获取，不能把该响应当作坏文件；索引失败返回 409 `book_not_readable`、`details.reason=index_failed`；EPUB 的 DRM/unsupported 返回 409、`details.reason=drm_protected`；CBZ 的 unsupported 返回 409、`details.reason=unsupported_archive`；PDF 加密返回 409、`details.reason=pdf_encrypted`。CBR 的 `status=error` 不会无条件返回 `index_failed`：manifest 先交给 C6 真实解析原件，加密/多卷/不安全/越界/损坏/超时分别返回真实 `details.reason`（`encrypted_archive`、`unsupported_archive`、`unsafe_archive`、`archive_limit`、`invalid_archive`、`parser_timeout`）；若归档可解析或 C6 返回未知错误，仍按索引失败返回 409 `index_failed`，不把失败书籍改报为可读。历史遗留的 `status=unsupported` 不等于永久不可读，manifest 会真实解析 RAR4/RAR5，可解析时返回 200，加密/多卷/损坏等再返回 409 及真实原因（如 `encrypted_archive`、`unsupported_archive`、`archive_limit`）。未知书籍/旧 `fileVersion` 同样返回明确 404/409，不返回空对象冒充可读。manifest 仅声明服务端已实现的能力，`readingCapabilities` 不包含未接入的搜索等能力。
- `GET/HEAD /api/v1/books/{bookId}/versions/{fileVersion}/resources/{resourceId}`：按格式统一分发。EPUB 只服务该版本 manifest 中登记且通过归档路径校验的资源；CBZ/CBR 服务该页的 `variant=screen|original` 派生/原件图片；PDF 不提供派生资源。拒绝穿越路径、任意宿主路径与旧 `fileVersion`。EPUB 资源响应统一带 `X-Content-Type-Options: nosniff` 与 `Content-Disposition: inline`；对 `application/xhtml+xml`、`text/html`、`image/svg+xml` 等浏览器可直接当作文档执行脚本的资源，额外返回 `Content-Security-Policy: sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`。因此用户直接打开资源 URL 时，书内 `<script>`、`onerror` 或 SVG script 不能执行，也不能访问应用同源；资源字节不变，Reader 内部 Blob/iframe 仍使用客户端自己的 meta CSP。
- `GET/HEAD /api/v1/books/{bookId}/versions/{fileVersion}/content`：PDF 原件流，支持 `Range`/`If-Range`/`If-None-Match`/`If-Match` 语义；只服务当前登记版本，非 PDF/未知书籍按不存在处理。
- `GET/PUT /api/v1/books/{bookId}/progress`：进度读取与 `baseRevision` 条件写入；`fileVersion` 与当前原件不符返回 `409 file_version_conflict`，重复 `clientMutationId` 幂等返回。
- `GET/POST /api/v1/books/{bookId}/bookmarks`、`DELETE /api/v1/books/{bookId}/bookmarks/{bookmarkId}`：书签列表/创建/条件删除；创建按 `clientMutationId` 与规范化 locator 去重，删除要求 `If-Match: "<revision>"`，过时返回 412。
- `GET/PUT /api/v1/settings/reader`：全局阅读默认值的 revision 条件写入。
- `GET/PUT /api/v1/books/{bookId}/reader-settings?profile=web|mobile`：单书稀疏覆盖与继承结果；兼容 `/reader-overrides` 旧路径。`profile` 省略默认 `web`，非法值返回 422 `invalid_request`（`details.field=profile`）。单书覆盖按 web/mobile 两套 profile 隔离存储为 `{"schemaVersion":1,"profiles":{...}}`，两 profile 共享同一本书的 revision 与 CAS；PUT 只更新指定 profile，另一个原样保留。旧版顶层 `{reflow,pdf,comic}` 覆盖作为两个 profile 的回退，首次按 profile 写入时复制到两个 profile；旧客户端无 profile 按 web 处理。未知字段、`null`、旧 `fileVersion` 或旧 revision 均明确拒绝，不静默写回。
- PDF 默认缩放：无任何显式覆盖时 `pdf.zoomMode="manual"`、`manualScale=1.0`（100%），`fieldSources` 标 `built-in`。旧全局或单书 `fit-width` 仍可读取并保留其来源，不自动改写，也不返回 500。
- 阅读设置颜色：`reflow.background/text/link/selection` 接受 `inherit|auto|template|paper|white|gray|midnight` 或小写 `#rrggbb`。同一请求中同时给出 hex 的 `text`/`background`、`link`/`background`、`selection`/`text` 颜色对必须满足 WCAG 2.1 对比度 ≥4.5:1；不足返回 422 `invalid_request`，`details` 含 `field`、`pair`、`foreground`、`background`、`ratio`、`minimum`。预设名、`inherit` 与未同时给出的继承值不在服务端计算；非法值不写入，读取已持久化的非法值时返回 500 `internal_error`，不会静默应用。

### 正文标注、书摘、阅读分布与在线翻译

| 路径 | 方法 | 行为 |
| --- | --- | --- |
| `/api/v1/books/{id}/reading-log` | GET | 先合并同次打开的片段，再按结束日筛选、排序和分页，保留首批统计与趋势字段 |
| `/api/v1/books/batch` | POST | 可选 `series` 约束所选图书，系列冲突时返回 409 并回滚 |
| `/api/v1/books/{id}/annotations` | GET、PUT | 读取本书标注，按原件版本和选区设置高亮或收藏 |
| `/api/v1/books/{id}/annotations/{annotationId}` | PUT | 独立变更已有标注的一项状态 |
| `/api/v1/excerpts` | GET | 分页读取收藏的选区，可按 `bookId` 筛选 |
| `/api/v1/books/{id}/reading-coverage` | GET、PUT | 读取当前版本的已读区段，写入时按书籍版本合并 |
| `/api/v1/translate` | POST | 通过配置的外部服务翻译中英选段 |

日志接受 `from`、`to`、`tz` 和 `sort=newest|oldest|duration`。标注按需读取使用互斥的 `page`、`spineIndex` 或 `id`。漫画使用 `comic-page` 和空矩形数组，按页保存笔记。选段高亮的 `color` 可为 `yellow|green|blue|pink`。书摘支持 `type=highlight|note|saved|chapter` 与 `color` 筛选，首页的 `counts` 覆盖筛选后的所有页。[字段及兼容规则](../openspec/changes/build-iread-pwa/contracts.md#阶段-67-增量协议)

所有接口均需认证，变更请求还需 CSRF。SQLite 迁移增量新增标注与区段表。现有续读进度不会转换成已读区段。iRead 只向当前翻译服务发送用户主动提交的选中文字和方向，健康检查与阅读资源独立响应。[完整契约](../openspec/changes/build-iread-pwa/contracts.md#16-阅读选区书摘已读分布和在线翻译)

### EPUB 自定义字体

以下端点要求认证，上传和删除还要求 CSRF。

| 路径 | 方法 | 用途 |
|---|---|---|
| `/api/v1/reader-fonts` | GET / POST | 列出字体，或用 `multipart/form-data` 的 `font` 字段上传单个文件 |
| `/api/v1/reader-fonts/{fontId}` | GET / DELETE | 读取字体文件，或删除字体 |

全局与单书设置的 `reflow` 组支持 `styleMode` 及四个字体字段，详见[排版设置契约](../openspec/changes/build-iread-pwa/contracts.md#重排样式和字体槽)。没有新增数据库迁移。字体位于 `IREAD_DB_DIR/fonts`，随数据库卷备份和恢复。文件按内容去重，最大 32 MiB，支持 WOFF2、TTF 和 OTF。[完整契约](../openspec/changes/build-iread-pwa/contracts.md#24-epub-自定义字体)

### 阅读统计与书架

迁移 `0006_reading_stats_shelves.sql` 新增 `reading_sessions`、`collections`、`collection_books`、`smart_scopes`、`reading_goals`，并给 `book_metadata` 增加 `series`/`series_index`（`ALTER TABLE ADD COLUMN`，旧行保持 `NULL`）。以下端点均要求有效会话；写操作还需要 `X-CSRF-Token` 与同源校验。**服务端只保存客户端上报的阅读会话并聚合，不采集心跳、不回溯升级前的历史阅读，也不伪造时长**。

- `POST /api/v1/reading/sessions`：JSON `{bookId,profile:"web"|"mobile",startedAt,endedAt,durationSeconds,pagesDelta?,runId?,startPage?,endPage?}`，成功 `201` 返回含服务端 `sessionId`/`createdAt` 的会话。`durationSeconds` 限 0–1800，`endedAt` 必须晚于 `startedAt`；未知书籍 404，字段/枚举/时间越界 422，语法错误 400，非 JSON 415，超 64 KiB 413。
- 0035 起，`runId` 是每次打开时新生成的 1 至 64 位英文字母、数字、下划线或连字符。同书、同 `runId` 和相同起止时间的重传返回已保存片段，仍为 201。旧客户端可省略新增字段，未提供 `runId` 的请求不去重。可空的 `startPage` 和 `endPage` 各为 1 至 2147483647 的整数，允许反向跳页。
- 上报响应和日志条目都包含这三个可空字段。日志按一次打开的最早片段与最后片段取起止页。旧片段仅在同书、同 `profile`、前段至少 60 秒、时间严格相接且不重叠时合并。先合并再按结束日、时区、排序条件和游标分页，合并总时长可超过 1800 秒。首页仍使用原始片段。
- `GET /api/v1/reading/stats?range=week|month|year&tz=Asia/Shanghai`：返回 `{readingDays,totalSeconds,currentStreak,longestStreak,finishedBooks,inProgressBooks,byDay:[{date,seconds}],byBook:[{bookId,title,seconds}],yearGoal:null|{target,finished,percent},range,tz}`。区间为本地自然周（周一起）/月/年至今；`byDay` 用本地日期，`byBook` 按区间时长降序最多 10 本。`durationSeconds=0` 的会话可保存但不计入阅读天数/时长/连续天数。**连续天数基于全部已上报会话的本地日期**：今天有阅读从今天倒数，否则从昨天开始（当天结束前不清零）；`longestStreak` 为历史最长连续段。`finishedBooks/inProgressBooks` 是实时全量书架口径（`progressPercent>=99.5` 或 PDF/漫画页到达 `pageCount` 即已完成）。`tz` 默认 `Asia/Shanghai`，可用 IANA 名称覆盖。
- 仅 `range=year` 另含 `recentReadingDates: string[]`，列出本地今天及此前 364 天有正时长阅读记录的日期。按片段开始时间和请求时区归日，格式为 `YYYY-MM-DD`，升序去重，空时返回 `[]`。同窗口新增可选字段 `recentReadingDays: [{date,seconds}]`，只包含正时长日期，按日期升序、同日片段时间求和，空时返回 `[]`；原 `recentReadingDates` 契约保留，旧版可省略新字段。前端优先用 `recentReadingDays` 计算每日深浅色阶，缺失时回退 `recentReadingDates` 与 `byDay`。这个窗口可跨年，`byDay` 仍只统计本自然年。
- `GET/PUT /api/v1/reading/goals`：年度目标存 `reading_goals(year,target_books)`。GET 支持 `?year=`，无记录返回 `{data:null}`；PUT JSON `{year,targetBooks}`，`year` 1970–9999、`targetBooks` 0–100000，`targetBooks=0` 删除目标（首页 widget 显示“设置目标”）。统计响应里的 `yearGoal.finished` 使用 `reading_progress.updated_at` 落在当年的已完成书籍数——进度表没有独立完成时间，这是本期已知近似；`percent` 四舍五入，可能超过 100。
- `GET /api/v1/shelves`：`{system:[{key,label,count}]×6, collections:[CollectionDTO], series:[{name,count}]}`。`system` 固定顺序 `reading/unread/finished/recent/quick/metadata_missing`，数量实时联表统计。规则：`reading` 有进度且 `0<p<99.5` 未完成；`unread` 无进度或 `p=0`；`finished` 同完成表达式；`recent` 创建于最近 30 天；`quick` `page_count` 为 1–300，或页数未知/为 0 且 `byte_size<5 MiB`；`metadata_missing` 无封面或作者数组为空或系列为空。
- `GET/POST /api/v1/collections`、`GET/PATCH/DELETE /api/v1/collections/{collectionId}`：`CollectionDTO={collectionId,name,description,icon,color,sortOrder,bookCount,createdAt,updatedAt}`。`name` trim 后 1–100 字符，空/超长/含 NUL 返回 422；未知 ID 404；DELETE 成功 204，级联删除归属但不删除书籍。
- `PUT /api/v1/collections/{collectionId}/books`：JSON `{add?:[],remove?:[],order?:[]}`，单事务且全部幂等（重复 add 不改变已有 position，remove 不存在视为成功，order 只调整已存在归属）；任一书籍/收藏不存在返回 404 并整体回滚；成功 `200 {collectionId,bookIds}`。
- `GET/PUT /api/v1/books/{bookId}/collections`：GET 返回 `{bookId,collections}`；PUT `{collectionIds:[...]}` 用给定集合替换归属（幂等、保留已有 position），未知书籍/收藏 404。
- `GET /api/v1/series`、`GET /api/v1/authors`：`{items:[{name,count}],total}`，按名称不区分大小写升序；作者由 `authors_json` 展开，空作者不计入；没有系列的书籍不进入聚合。
- `GET /api/v1/books` 新增 `collection={id}`、`scope={key}`、`series={name}`，可与既有 `q/format/readingState/sort/cursor/limit` 组合；非法 `scope` 400，非法/未知 `collection` 404，空或超 200 字符 `series` 400。列表游标绑定这三项，任一变化返回 400 要求重置游标。`ReadingState` 与 `scope` 可组合，但结果取交集，不互相覆盖。

索引任务现在会写入系列：EPUB 优先 `calibre:series`/`calibre:series_index`，其次 EPUB3 `belongs-to-collection`（`collection-type=series`）与 `group-position`；CBZ/CBR 从原始文件名解析 `第N卷/册/集/部`、`Vol./Volume N`、`#N`，去掉卷号后的文本作为系列名，纯卷号文件名不生成数字系列；PDF 本期不提取。系列为空保持 `NULL`，不视为索引失败。`smart_scopes` 表本期只建结构，内置六类范围规则固定为服务端 SQL，后续自定义规则编辑器再启用。

前端业务验收及环境边界见[验收记录](../docs/verification.md)。

### 外观设置

外观设置需要有效会话；`PUT` 还必须携带 `X-CSRF-Token` 并通过同源校验。

- `GET /api/v1/settings/appearance`
  - 无持久化行时返回默认记录，不返回 404：
    ```json
    {"schemaVersion":1,"revision":"0","updatedAt":null,"value":{"themeMode":"system","lightPreset":"pearl","darkPreset":"pearl","accent":"default","density":"standard","contentWidth":"auto","navCompact":false}}
    ```
- `PUT /api/v1/settings/appearance`
  - 请求体：
    ```json
    {"schemaVersion":1,"baseRevision":"0","value":{"themeMode":"dark","lightPreset":"paper","darkPreset":"midnight","accent":"#3366cc","density":"relaxed","contentWidth":80,"navCompact":true}}
    ```
  - 所有字段必填；未知字段、非法枚举、非整数/越界 `contentWidth`、错误文件类型均拒绝。
  - `themeMode`: `system|light|dark`
  - `lightPreset` 和 `darkPreset` 均支持 `pearl|mist|rice|sage|ink|wisteria|rose|oat|celadon`。两侧可分别选择，默认均为 `pearl`（珠光白）。
  - 兼容浅色 `template|paper|white` 和深色 `template|gray|midnight`。已存 `template` 保留经典中性外观，读取时不改写记录或递增修订号。全站预设与阅读器正文的独立枚举分开。
  - `accent`: `default|blue|green` 或小写 `#rrggbb`；自定义色与兼容性校验基准背景 `#ffffff`、`#f5f5f4`、`#0a0a0a`、`#18181b`、`#0f172a` 的 WCAG 对比度均需 ≥3.0
  - `density`: `compact|standard|relaxed`
  - `contentWidth`: `"auto"` 或 50–100 的整数 JSON number
  - `navCompact`: boolean
  - 请求体上限 1 MiB；超过返回 `413 payload_too_large`。非 `application/json`（可带 charset）返回 `415 unsupported_media_type`。
  - 成功 `200 {"data":record}`，`revision` 递增 1。
  - `baseRevision` 与服务端当前值不一致时返回：
    ```json
    {"error":{"code":"revision_conflict","message":"设置已在另一处更新","requestId":"...","details":{"current":{...当前记录...}}}}
    ```
    冲突不会写入任何字段。revision 达到 int64 上限时返回 409 `revision_conflict` 和明确的上限错误信息，不发生溢出写入。
- `GET/PUT /api/v1/settings/library`：书库视图设置（独立 `app_settings."group"='library'` revision）。无记录返回 `revision:"0"`、`updatedAt:null` 与默认值；`PUT` 使用 `{schemaVersion:1,baseRevision,value}` CAS，冲突返回 409 `revision_conflict` 及 `details.current`。`value` 为完整对象，所有字段必填：
  - `viewMode`: `grid|list`（默认 `grid`）
  - `density`: `compact|standard|relaxed`（默认 `standard`）
  - `columns`: `"auto"` 或 2–8 的整数（默认 `"auto"`；手机 2–3 由前端限制）
  - `showAuthors`/`showProgress`/`showFormat`/`showSubtitle`: boolean（默认 true/true/true/false）
  - `coverRatio`: `original|2:3|3:4`（默认 `original`；当前未持久化封面尺寸，`original` 回退 2:3）
  - `coverRadius`: `none|sm|md|lg`（默认 `md`）
  - `cardGap`: `compact|standard|relaxed`（默认 `standard`）
  - `value` 内未知字段/非法枚举/columns 范围返回 422 `invalid_request`；顶层未知字段、缺字段、错误 schema/baseRevision 返回 400。请求体上限 64 KiB。
- `GET/PUT /api/v1/settings/{reader|other}`：由对应模块处理；未接入分组如实返回 `404 not_found`，不伪装成功。

`PUT` 写入完整外观分组，7 个字段全部必填。`accent` 只接受 `default|blue|green` 或小写 `#rrggbb`。

`revision` 与 `updatedAt` 均由服务端生成；API 时间输出 UTC RFC3339，数据库存 UTC RFC3339Nano。

### 书库管理和设备

- `GET /api/v1/system/writer` 需要登录，用于检查 Writer 安装与隔离。两个公开健康端点保持原结构。
- `/api/v1/library/saved-filters` 同步动态书架。整理数据通过 `/api/v1/library/organization` 预览、合并和导出。
- `/api/v1/books/{bookId}/reading-reset` 提供进度重置、标未读及一次撤销。手动完成与历史统计分开处理。
- `/api/v1/devices` 管理分用途授权。思源只读取环境配置，启用和撤销使用 `/api/v1/notes/siyuan`。详见[部署文档](../docs/deployment.md#阅读设备)。
- 搜索、批量操作、备份、缓存用量、选段并发和隐私契约见[接口契约第 26–31 节](../openspec/changes/build-iread-pwa/contracts.md)。

### 设备、任务与内容隐私

- `GET /api/v1/auth/sessions` 返回真实管理员会话的 `{items:[{id,userAgent,current,createdAt,lastSeenAt,expiresAt}]}`。管理标识独立于登录令牌和存储的会话摘要。用 `DELETE /api/v1/auth/sessions/{id}` 撤销其他会话，成功返回 204。当前会话返回 409，须经退出登录操作。撤销会话无法即时清除一台已离线设备的本地数据。
- `GET /api/v1/tasks` 返回 `{items,next}`，每页 50 项，按创建时间倒序，支持可选的 `state` 和 `before`。task 与单项接口结构一致。下一页将 next 作为不透明字符串通过 URL 编码传给 before。重试、取消沿用单项修订接口。
- `GET/PUT /api/v1/settings/privacy` 读取或提交 `{offline:boolean}`，`GET/PUT /api/v1/books/{bookId}/privacy` 读取或提交 `{private:boolean}`。任一启用都拒绝对应内容外联。POST 翻译增加可选 `bookId`，旧调用缺少标识且存在私密书时拒绝。隐私拒绝返回 403 `content_offline`。
- `GET /api/v1/settings/privacy/activity` 返回最近 100 条权限决定 `{items:[{bookId?,action,allowed,createdAt}]}`，action 为 metadata、candidates、cover、translation 或 siyuan。保留上限 500 条，随书删除。日志不含查询词、正文、地址或授权信息。

### 封面预览、备份与设备接入

- `GET /api/v1/books/{bookId}/privacy` 增加 `metadataQuery:{title,author,isbn}`，预览当前匹配字段。`POST /api/v1/books/{bookId}/cover-preview` 接收 `{url}`，仅接受最近十分钟本书实际返回的候选，最多缓存 128 个候选标识。服务端校验权限与来源后返回 JPEG，不持久化封面。候选失效需重新检索。私网封面须匹配启用且已授权来源的名称、协议、主机及端口，不跟随重定向。应用后两种尺寸 JPEG 与元数据引用在同一事务保存，随数据库备份，重建索引或清缓存仍保留。
- `GET /api/v1/backups` 返回任务状态、进度、孤立数及已发布的备份摘要。`POST /api/v1/backups` 以 `{operation:"create"}` 创建，`{operation:"verify"|"restore",id}` 校验或恢复既有备份至独立新目录，202 仅表示任务启动，轮询至 running 为 false 后检查 success。`GET /api/v1/backups/{id}/manifest` 导出清单。启用需要独立可写目录 `IREAD_BACKUP_DIR`。
- `GET /api/v1/devices` 返回设备列表，`POST /api/v1/devices` 接收 `{name,kind?,bookId?}`，成功 201 返回 `{id,name,kind,createdAt,password,bookId?,expiresAt?}`，密码仅在此时可见。`DELETE /api/v1/devices/{id}` 撤销并返回 204。管理接口要求真实登录会话。OPDS 设备以独立 HTTP Basic 凭据请求 `GET /opds` 和 `GET /opds/books/{id}`，按 Atom 获取分页目录和授权原件；全局内容离线或单书隐私优先。设备凭据不能调用管理员 API。

## 阅读与设备接口补充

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

## 服务运行

### 健康检查

- `GET /healthz`：`200 {"status":"ok","version":"..."}`；失败 `503 {"status":"unavailable"}`。
- `GET /api/v1/health`：`200 {"data":{"status":"ok","version":"..."}}`；失败 `503` 错误包络，`code=storage_unavailable`。

两者都会真实检查 SQLite（连接、迁移表与所有已迁移必需表——包括书库、任务和阅读器存储表）、`IREAD_WEB_DIR/index.html` 存在且非空、三个存储目录可写，不以进程存在代替。响应不输出路径或敏感配置；数据库错误只作为 `storage_unavailable` 返回，不在响应体暴露 SQL、表结构或磁盘路径。

### 静态与 SPA

- 从 `IREAD_WEB_DIR` 提供文件；不暴露目录列表，不拼接任意宿主路径。
- 已知客户端路由 `/`、`/library`、`/excerpts`、`/settings`、`/settings/metadata-sources`、`/books/<id>`、`/books/<id>/preview`、`/read/<id>` 返回 `index.html` 200。固定路径段区分大小写，前端和 PWA 采用同一规则。
- 未知无扩展名路径返回 `index.html` 但 HTTP 状态为 404，由前端渲染 404。
- `index.html` 缺失或为 0 字节时，以上客户端路由及直接 `/index.html` 请求统一返回 404（`no-store`，不返回 200 空页面）。
- 未知 `/assets/*` 或带扩展名资产返回 404，不返回 SPA。
- 未认证的未知 `/api` 前缀返回 JSON `401 unauthenticated`；已认证时返回 JSON 404，都不返回 SPA。
- 缓存：`index.html` 为 `no-cache`；`/assets/*` 指纹资源为 `public, max-age=31536000, immutable`；`sw.js`、manifest、`/icons/`、favicon 与 apple-touch 图标为 `no-cache`。manifest 使用 `application/manifest+json`，`sw.js` 带 `Service-Worker-Allowed: /`。静态 404 使用 `no-store`。
- 静态文件使用 `http.ServeContent`，支持 Range/HEAD。
- 统一安全响应头：`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。

## SQLite 与原件

服务启动时执行未登记的迁移。`0035` 给阅读片段增加运行标识、起止页和重传去重索引，不回填旧记录。`0034` 新增 `session_profiles`，通过外键和撤销触发器清理会话资料。`0033` 的六张历史表仅为兼容旧库和快照保留，仍参与健康检查。`0032` 增加四种标注颜色，旧记录默认黄色。`0031` 增加 Kobo 同步，`0030` 保存扫描身份，`0029` 扩展原件类型，`0028` 新增书签分类。`0027` 持久保存外部封面，旧版升级时保留 cache/covers 供启动迁移。`0026` 保存跨端动态书架。`0025` 为进度重置保留一次可撤销的状态。`0024` 记录思源授权目标摘要，`0023` 分离设备权限并存储 KOReader 进度，`0022` 保存回收状态，`0021` 新增书籍标签，`0020` 新增本地全文索引。详见[部署及检索限制](../docs/deployment.md#全文搜索)。`0019` 保存阅读设备口令摘要。`0018` 保存内容隐私策略和访问记录。`0017` 按原件和派生版本保存文档位置。`0016` 统一两类书摘的创建序号，历史记录保留旧顺序，新增记录带 UTC 时间。`0015` 保留既有书目关系并接入文字文档类型。读取和写入基于同一当前原件版本，版本为原件的 SHA-256。改名和刷新索引保留原件字节，已失效的阅读位置不应用于新版本。

每个实例使用独立的数据库、原件和派生缓存目录。由一个服务进程写入同一数据库。冷备包含完整 DB 目录和图书原件。WAL 或 SHM 文件存在时一起保留。可删除的派生缓存使用独立路径，Office 预览可从原件重建。[升级与恢复步骤](../docs/deployment.md#备份升级和恢复)

## 测试与契约

在 `server` 目录运行：

```bash
go test ./... -count=1
```

容器外的真实 Office 预览用例依赖 LibreOffice Writer 与 Linux 隔离能力。PDF 首屏封面用例依赖 `pdftoppm`，全文检索用例依赖 `pdftotext`。安全和版本相关变化应定向验证无会话、写保护、原件路径、Range 响应与数据库迁移。验收使用隔离数据和合成书籍。

- [接口与数据契约](../openspec/changes/build-iread-pwa/contracts.md)
- [格式、设备和验收记录](../docs/verification.md)
