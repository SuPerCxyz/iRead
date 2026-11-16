# iRead Server（阶段2–8：认证 + 上传/书库/任务 + 阅读器数据层）

Go 标准库 HTTP 服务、SQLite 持久化、单管理员认证/会话/CSRF、两步上传、书库查询、原件下载、书名编辑、后台索引任务、受限封面、统一阅读器 manifest/资源分发（EPUB/CBZ/CBR/PDF）、PDF Range、进度/书签/阅读设置、外观设置 API、健康检查，以及构建产物静态/SPA 服务。阶段2.1–2.6 的 Server 端点与 worker 已接线；阶段3–6 的 EPUB/漫画 manifest 与页资源、PDF manifest/原件流、阅读进度、书签与阅读设置 Server 端点已接入。EPUB/PDF/漫画阅读引擎、共享 ReaderShell、搜索与设置编辑器位于同仓 `web/`，阶段3–6 前端已由独立 Web E2E 覆盖；**阶段8阅读器修订（视口/正文输入、设置字段、本书自动保存、PDF 命中搜索、页数回退、Slider 可访问性）代码已接入且门禁通过，但独立 E2E/Q 审查尚未完成**。**该服务仍不是完整阅读产品；容器/HTTPS 反代和公网安全验收未完成，部署前必须配置 `IREAD_PUBLIC_ORIGIN` 并完成验收。**

## 阶段1整体状态

本目录只负责 Server。阶段1其余交付由其他写入者完成，证据见[根 README](../README.md)与本机独立 QA 报告（`artifacts/stage1-verification.md`，本机路径，克隆后不存在）：

- Web 五路由、模板/样式、外观设置 UI、PWA manifest/图标/Service Worker 已交付；桌面 1440×900 与手机 390×844 Chromium 浏览器 E2E 已完成。
- 单容器多阶段构建、compose 单服务、三个独立命名卷、仅回环发布、健康检查与重建后外观持久化已由容器写入者实测。
- 独立 QA 记录 26/27 项通过；Radio 方向键为已知轻微可访问性问题，容器运行验收尚未由独立 QA 复核。
- **用户视觉确认、真实 iPhone/Android、PWA standalone、HTTPS/反向代理仍未验证。**

本 README 只描述 Server 的运行、API 与边界，不重复声明 Web/容器/QA 的完整结果。

在线元数据抓取为可选增强：内置 Google Books 与 Open Library 均免 key，豆瓣默认关闭。当前开发环境实测 Google Books 返回 `429`、Open Library 返回 `000`（DNS/连接不可达）、豆瓣 `301`，因此真实外网抓取未在本机验证；无网路径由 `httptest` mock 与单测覆盖，失败时保留本地元数据、不阻断索引。

## 环境要求

- Go 1.26.x（本仓库验证版本 1.26.8）
- 纯 Go SQLite 驱动 `modernc.org/sqlite`，不需要 CGO
- 前端构建产物目录 `IREAD_WEB_DIR` 必须存在；目录内缺少或清空 `index.html` 时，客户端路由统一返回 404（不返回 200 空页面），健康检查返回 503，但 API 仍可启动。

## 运行

```bash
cd server
go run ./cmd/iread
```

默认监听 `127.0.0.1:8080`，默认只允许回环地址。容器内如需监听 `0.0.0.0:8080`，必须显式设置 `IREAD_ALLOW_NON_LOOPBACK=1`，启动日志会输出非回环 WARN。宿主机发布端口仍应使用 `127.0.0.1:8080`；不得在未配置 HTTPS 反向代理、`IREAD_PUBLIC_ORIGIN` 和安全验收前直接暴露到公网。

构建并注入版本：

```bash
cd server
go build -o iread ./cmd/iread
go build -ldflags "-X main.version=1.2.3" -o iread ./cmd/iread
```

若当前工作区上级目录存在无效的 `.git` 元数据，Go 可能报 `error obtaining VCS status`。可在命令前加 `GOFLAGS=-buildvcs=false`（本仓库当前环境即需要该参数）。

## 环境变量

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
| `IREAD_INDEX_WORKERS` | `1` | 阶段2索引 worker 数；上限固定为 1，非法/越界值收敛为 1 |
| `IREAD_PDF_COVER` | `auto` | PDF 首屏封面：`auto` 用 `pdftoppm` 渲染第一页（工具缺失/失败/超时只 WARN，不阻断索引）；`off` 完全跳过 |
| `IREAD_METADATA_AUTO` | `on` | 索引完成且书籍 `ready` 后异步抓取在线元数据；失败只记录，不改变本地元数据 |
| `IREAD_METADATA_PROVIDERS` | `google,openlibrary` | 内置 provider 启用顺序；仅支持 `google/openlibrary/douban`，未知值启动失败 |
| `IREAD_GOOGLE_BOOKS_KEY` | 空 | 可选 Google Books API key；未设置时走免 key 配额，不写入日志 |
| `IREAD_DOUBAN_ENABLED` | `0` | 是否启用豆瓣 provider（HTML 解析，默认关闭） |

启动时会将路径转为绝对路径并清理，创建三个存储目录（权限 `0750`），再写入临时文件验证可写。三个存储目录与 `IREAD_WEB_DIR` 规范化并解析符号链接后不得相同或相互包含（含父子关系）；`IREAD_WEB_DIR` 必须存在、不得为 `/`，并通过 `os.Stat`/`os.SameFile` 检查是否与存储目录指向同一底层目录（含 bind mount）。配置或数据库初始化失败会输出错误并以非零状态退出，不会静默换目录。Web 目录内缺少或清空 `index.html` 时，客户端路由统一 404，健康检查返回 503。

`IREAD_PUBLIC_ORIGIN` 必须是仅含 scheme/host/port 的绝对 URL（可带结尾 `/`），不得包含路径、查询、片段或用户信息；启动时会规范化为显式端口。它必须与浏览器地址栏一致，否则登录/setup/logout 等写操作会因 `invalid_origin` 被拒绝。HTTPS 来源下 `iread_session`/`iread_preauth` 自动带 `Secure`。阶段2.1 不读取 `X-Forwarded-*`，也没有可信代理配置。根目录 `.env.example`/compose 属于 ops 维护范围；公网/HTTPS 部署时需由 ops 文档显式加入该变量。

## API 摘要

所有 JSON 成功响应为 `{"data": ...}`；错误为：

```json
{"error":{"code":"invalid_request","message":"可理解的中文","requestId":"32位十六进制","details":{}}}
```

每个响应带 `X-Request-Id`；API 与 `/healthz` 使用 `Cache-Control: no-store`；不开放 CORS；错误体不包含 SQL、堆栈或磁盘路径。方法不支持返回 JSON `405 invalid_request`。

### 认证、会话与 CSRF

认证是单管理员门禁，没有注册、用户名、角色或多用户体系。密码使用 Argon2id（`m=65536 KiB,t=3,p=2`，16 字节独立 salt，32 字节 key）生成标准 PHC 字符串，校验使用常量时间比较；数据库只保存散列。密码要求至少 10 个 Unicode 字符、最多 128 字节，不裁剪、不强制组合复杂度。密码、会话 Token、CSRF Token 不写入 URL、日志或错误响应，也不由前端持久化。

公开端点只有：

- `GET /api/v1/auth/status`：返回
  ```json
  {"data":{"initialized":false,"authenticated":false,"csrfToken":"...","csrfExpiresAt":"2026-11-10T12:15:00Z","setupTokenRequired":false}}
  ```
  无有效会话时创建 15 分钟预认证上下文并设置 HttpOnly `iread_preauth` Cookie；已登录时基于会话轮换 CSRF。响应 `no-store`，不返回原始会话 ID。`setupTokenRequired` 表示服务端是否配置了 `IREAD_SETUP_TOKEN`，前端据此显示安装令牌输入框；响应不包含令牌本身。
- `POST /api/v1/auth/setup`：仅未初始化时允许，请求体 `{"password":"..."}`。未配置 `IREAD_SETUP_TOKEN` 时仅允许 `RemoteAddr` 为回环地址；配置后必须通过请求体 `setupToken` 或请求头 `X-Setup-Token` 提供令牌，使用常量时间比较，缺失或错误返回 `403 forbidden`、`details.reason=setup_token_invalid`，此时不再要求回环地址。成功 `201` 并创建管理员、会话，销毁预认证上下文；已初始化或并发 setup 失败返回 `409 already_initialized`；未配置令牌且非回环返回 `403 forbidden`、`details.reason=local_only`。令牌不写入 URL、日志或响应。
- `POST /api/v1/auth/login`：请求体 `{"password":"..."}`；成功 `200` 并建立新会话、轮换会话与 CSRF；未初始化 `409 not_initialized`；密码错误 `401 unauthenticated`。
- `POST /api/v1/auth/logout`：成功 `204`，撤销当前会话并清理 Cookie；无会话但持有有效预认证 CSRF 上下文时仍返回 `204`。

setup/login 与所有写操作一样必须带 `X-CSRF-Token`。服务端按当前会话或预认证上下文校验 Cookie 绑定、SHA-256 hash、有效期和来源：

- `Origin` 必须与 `IREAD_PUBLIC_ORIGIN` 完全同源；`Origin: null`、跨源或缺失且无同源 `Referer` 时返回 `403 invalid_origin`。
- 缺失、错误或轮换前的 Token 返回 `403 forbidden`，`details.reason=csrf_invalid`；过期返回 `csrf_expired`。
- 登录/setup 成功后 CSRF 与会话一起轮换；客户端只应在内存保存，收到 CSRF 失败后重新 `GET auth/status`。

反向代理或容器部署时，`RemoteAddr` 是代理/容器网络地址，不能作为 setup 的来源边界。此类部署必须设置 `IREAD_SETUP_TOKEN`（首次安装时通过页面输入或 `X-Setup-Token` 请求头提供），或在完成初始化前确保 `/api/v1/auth/setup` 对外不可达。未设置令牌时，服务端仍只接受回环 `RemoteAddr`。

除 `GET /healthz`、`GET /api/v1/health`、`GET /api/v1/auth/status`、`POST /api/v1/auth/setup`、`POST /api/v1/auth/login` 外，所有 `/api/v1/*` 都需要有效会话；外观设置 GET/PUT 同样受保护，PUT 还要求 CSRF。未认证的已知或未知 API 都返回 `401` JSON，不回落 SPA。静态 Shell 本身公开，由前端 AuthGate 渲染 setup/login。显式开发免认证模式例外，见下节。

Cookie 与有效期：

| Cookie | 内容 | 属性 | 有效期 |
|---|---|---|---|
| `iread_session` | 32 字节随机值 base64url；数据库只存 SHA-256 | `Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`，HTTPS 时 `Secure` | 绝对 30 天，空闲 7 天；`last_seen_at` 最多每 60 秒更新一次 |
| `iread_preauth` | 32 字节随机值 base64url；数据库只存 SHA-256 | 同上，`Max-Age=900` | 15 分钟，仅用于建立 CSRF 上下文 |

登录失败与 setup 按客户端 IP 限流 5 次/15 分钟；超限返回 `429 rate_limited`、`Retry-After: 900` 与 `details.retryAfterSeconds=900`，成功认证后清零。会话在服务重启后仍有效；退出会撤销会话，旧 Cookie 无法继续访问。

### 开发免认证模式（仅开发）

显式设置 `IREAD_DEV_NO_AUTH=1` 后，服务跳过所有 `/api/v1/*` 的会话、CSRF 与 Origin 校验，注入合成开发上下文；不创建管理员、会话或预认证上下文，也不签发真实 Cookie。默认未设置时认证行为完全不变。

- `GET /api/v1/auth/status` 返回固定状态：
  ```json
  {"data":{"initialized":true,"authenticated":true,"devNoAuth":true,"setupTokenRequired":false,"csrfToken":"dev-no-auth","csrfExpiresAt":"2099-12-31T23:59:59Z"}}
  ```
  前端应以 `devNoAuth:true` 判断免登录模式，无需保存 CSRF 或跳转登录页。
- `POST /api/v1/auth/setup` 返回 `409 already_initialized`；`POST /api/v1/auth/login` 返回同一开发状态且不校验密码、不签发会话；`POST /api/v1/auth/logout` 返回 `204` 并清理残留 Cookie。
- 所有读/写 API（含上传、阅读进度、书签、设置）无需 Cookie 或 `X-CSRF-Token`；`health` 行为不变。
- 启动时输出 WARN；非回环监听时 WARN 明确提示任何能访问端口的人都可读写数据。日志不输出令牌。
- 生产保护：`IREAD_ENV=production` 与 `IREAD_DEV_NO_AUTH=1` 同时设置时配置加载失败、进程以非零状态退出；未知 `IREAD_ENV` 也直接拒绝，避免拼写错误绕过保护。该开关仅可用于本机或可信开发网络。

### 上传、书库与后台任务（阶段2）

以下端点均要求有效会话；所有非只读请求还必须携带 `X-CSRF-Token` 并通过同源校验。成功统一为 `{"data":...}`，分页列表额外返回 `meta.nextCursor/total`。

- `POST /api/v1/uploads`：JSON `{clientUploadId,fileName,byteSize}`，创建 `201`；同一 `clientUploadId` 且元信息一致返回 `200` 既有意图；同名不同大小 `409 state_conflict`。仅接受 `.epub/.pdf/.cbz/.cbr`，单文件上限 1 GiB。
- `PUT /api/v1/uploads/{uploadId}/content`：原始字节流（不接受 multipart），`Content-Length` 必须等于预留大小；成功返回 `stored` 或 `duplicate` 的 UploadDTO。服务端流式写 `books/.staging/<uploadId>.part`、校验 SHA-256/大小、真实格式与归档安全，再原子保存并排入 `book.index` 任务。校验失败返回 `422 invalid_file`，`details.reason` 为稳定白名单原因，并同步写入 `upload_intents.error_reason` 与 WARN 日志（仅 uploadId、展示名、预留大小和原因，不含文件内容或绝对路径）。EPUB 的 `mimetype` 允许被 deflate 压缩或不在首个条目，但解压后必须严格等于 `application/epub+zip`（读取上限 64 字节）；ZIP 加密、路径穿越、重复条目、解压预算与压缩比检查仍全部生效。CBR 的上传校验只确认 RAR4/RAR5 签名与 1 GiB 大小：签名有效即 `Readable=true`、`UnsupportedReason=""`、`PageCount=0` 并排入索引，页数由漫画索引/C6 manifest 解析；加密、多卷、损坏等无法仅靠签名判定的问题不在上传期下结论，由 C6 返回真实错误。
- `GET /api/v1/uploads/{uploadId}`：查询上传状态；失败记录的 `error` 对象在 `code/message/retryable` 之外可带 `reason`，与 PUT 错误包络的 `details.reason` 一致。`POST /api/v1/uploads/{uploadId}/cancel`：仅取消尚未保存原件的意图，已完成返回 `409 upload_completed`。
- `GET /api/v1/books`：真实书库分页；支持 `q`（标题/作者/原始文件名）、`format`、`readingState=unread|reading|finished`、`sort=recent-added|recent-read|title|updated`、`cursor`、`limit`（1–100）。`recent-read` 按 `reading_progress.updated_at DESC`，无进度书籍排后；cursor 绑定 q/format/readingState/sort。`finished` 判定：`progress_percent >= 99.5`，或 PDF/漫画 locator 的 `page` 到达 `book_metadata.page_count`；pageCount 缺失/为 0 时只用 99.5 阈值。`reading` 为有进度且未 finished，`unread` 为无进度。列表项包含 `subtitle`（来自 `book_metadata.subtitle`，无值为 `null`），其余字段、游标与 `meta.total` 语义不变。
- `GET /api/v1/books/{bookId}`：详情含原件 SHA-256 `fileVersion`、格式、大小、副标题、元数据、索引任务与 `readingCapabilities`。`readingCapabilities` 与对应格式 manifest 对齐：EPUB `ready` 可读（`toc/bookmarks/settings/text-selection`）；PDF 仅 `ready` 且元数据提取状态非 `unsupported` 可读（`bookmarks/settings/text-selection`）；CBZ `ready` 可读（`bookmarks/settings`）；CBR 只要书籍记录存在即 `canRead=true`（`bookmarks/settings`、`unavailableReason=""`），与 `books.status` 是 `ready` 还是 `unsupported` 无关——C6 漫画 manifest 会做真实 RAR4/RAR5 解析，加密/多卷等错误在打开 manifest 或页资源时返回 `409 book_not_readable`（如 `encrypted_archive`、`unsupported_archive`、`archive_limit`）。其余不可读原因为稳定的 `not_ready`/`index_failed`/`drm_protected`/`pdf_encrypted`/`unsupported_archive`；capability 列表只声明 Server 实际支持项，不把前端搜索等能力混入 manifest 能力位。
- `PATCH /api/v1/books/{bookId}`：JSON `{"title":"..."}` + CSRF/Origin。`title` trim 后 1–500 个 Unicode 字符，拒绝 NUL/控制字符与非法 UTF-8；空/纯空白/超长/控制字符/非法 UTF-8/未知字段/类型不符等语义校验统一返回 `422 invalid_request`，`details` 含 `field` 与 `reason`；JSON 语法错误 `400`，非 JSON Content-Type `415`，超过 64 KiB `413`，未知书 `404`，`books.status=indexing` 返回 `409 state_conflict`（`details.reason=index_in_progress`）。成功 `200` 返回完整 BookDetail。磁盘原件同步重命名为 `books/<bookId>/<安全书名>.<原扩展名>`：替换 `/ \ : * ? " < > |`、控制字符与 NUL，折叠空白、去首尾点和空格、UTF-8 截断到约 200 字节，空回退 `book-<bookId>`；目标已存在时追加 ` (2)`、` (3)`…，不覆盖其他文件。随后单事务更新 `books.display_title`、`books.updated_at`、`book_files.original_file_name`、`book_files.storage_rel_path`；数据库失败时把文件移回旧路径。`fileVersion` 仍是内容 SHA-256，改名不改变下载/阅读 URL 的版本语义；允许重名，重复提交同名不移动文件。
- `GET/HEAD /api/v1/books/{bookId}/download`：认证后流式返回当前原件；`Content-Type` 取 `book_files.media_type`（空则 `application/octet-stream`），`Content-Disposition: attachment` 文件名为显示书名+原扩展名（中文/非 ASCII 使用 `filename*`），带强 `ETag: "<sha256>"`、`Cache-Control: private, no-cache`、`Accept-Ranges: bytes`，支持 HEAD、Range 与 304。书/文件不存在 `404`，登记大小与磁盘文件不一致等存储异常 `503 storage_unavailable`；非 GET/HEAD 返回 `405` 与 `Allow: GET, HEAD`。该端点与 PDF `/versions/{fileVersion}/content` 相互独立，后者 header 语义不变。上传初始仍保存为 `books/<bookId>/<sha256>.<ext>`，只有显式改名才切换为书名；旧书不做批量迁移，所有阅读/索引/下载路径均读取数据库 `storage_rel_path`。
- `GET /api/v1/books/{bookId}/cover?variant=grid|detail&v=<indexVersion>`：受限派生 JPEG；`ETag`/`If-None-Match` 返回 304，成功为 `Cache-Control: private, no-cache`，旧版本/未提取返回 404。当前未持久化封面像素尺寸，`cover.width`/`cover.height` 恒为 `null`；前端 `coverRatio=original` 暂回退 2:3，待索引持久化尺寸后再按原始比例展示。
- `GET /api/v1/tasks/{taskId}`：任务 DTO（状态、attempt、十进制 revision、progress、error）。
- `POST /api/v1/tasks/{taskId}/retry`、`POST /api/v1/tasks/{taskId}/cancel`：JSON `{baseRevision}`；重试/取消受 revision 与状态机约束，成功分别返回 `202`。`book.index` 重试会把书籍重新置为 `indexing`；`cache.clear`（`bookId=null`）重试只重排任务，不写书籍或元数据状态。
- `GET /api/v1/cache/usage`：服务端阅读派生缓存真实用量 `{derivedBytes,entries,byKind:{covers:{bytes,entries},comic:{bytes,entries}},task:null|TaskDTO}`。只遍历 `cache/covers/**` 与 `cache/comic/**` 的普通文件，不跟随符号链接，不计入原件或 SQLite；`task` 为最近一次 `cache.clear` 任务。
- `POST /api/v1/cache/clear`：JSON `{scope:"reading-derived"}` + CSRF，成功 `202 {taskId}`。已有 queued/running 的 `cache.clear` 时返回同一任务（幂等），终态后再次请求创建新任务。清理范围仅限上述派生目录，绝不删除 books/db、原件、阅读进度、书签、单书偏好或全局设置；部分失败以 `cache_clear_failed`、`retryable=true` 反映，可通过 `POST /api/v1/tasks/{taskId}/retry` 重试同一任务，也可重新发起清理。`CacheHandlers.RegisterCacheRoutes` 负责注册这两个路由，由 Server 集成层接入。
- 在线元数据（新增，全部要求有效会话；写操作需要 `X-CSRF-Token`）：
  - `POST /api/v1/books/{bookId}/metadata/refresh`：按当前元数据（ISBN 优先，其次 title+author）抓取候选，只补写空白字段。响应 `{bookId,filledFields,coverFilled,metadataSource,coverSource,fetchedAt,failedSources,candidateCount}`。无候选时 `filledFields=[]` 且 `fetchedAt` 仍更新；上游全部失败时返回 200 并只列 `failedSources`，本地元数据不变。
  - `GET /api/v1/books/{bookId}/metadata/candidates?q=`：返回 `{candidates:[{title,subtitle,authors,publisher,publishedAt,language,identifier,series,seriesIndex,coverUrl,source,score}]}`；`q` 为空时用书籍自身 title/author/ISBN。`coverUrl` 只是候选展示值，服务端不会直接把它写入书籍。
  - `POST /api/v1/books/{bookId}/metadata/apply`：JSON `{source,title,subtitle,authors,publisher,publishedAt,language,identifier,series,seriesIndex,coverUrl,applyTitleToDisplay}`。只写请求中显式给出的字段，且只填空字段；`applyTitleToDisplay` 默认 `false`，即使为 `true` 也不会覆盖用户通过 `PATCH` 改过的显示书名。封面地址必须通过 SSRF 校验与图片解码。
  - `GET/POST /api/v1/metadata-providers`、`PUT/DELETE /api/v1/metadata-providers/{id}`（`/api/v1/metadata/providers` 为同组别名）：外部源 `{name,baseUrl,authHeader,authValue,enabled,priority,allowPrivate}`。`authValue` 只写不读，响应仅返回 `hasAuthValue`；`baseUrl` 默认拒绝 localhost/私网/链路本地/云元数据，只有 `allowPrivate=true` 才允许内网地址。外部源契约：`GET {baseUrl}/search?title=&author=&isbn=` 返回 `{"results":[Candidate...]}`；可选 `GET {baseUrl}/isbn/{isbn}` 返回单个 Candidate。
  - `GET/PUT /api/v1/metadata/field-priority`：`{priority:{title:[source...],author:[...],cover:[...],series:[...]}}`，字段名受限，来源去重；只影响候选选择顺序的配置，不改变“只填空字段”。
- 元数据候选缓存写入 `metadata_cache(query_key,source,response_json,fetched_at)`，读取有效期默认 7 天，低频维护删除超过 30 天的行；缓存键只含规范化查询与 provider 名，不含 key。索引完成后的自动抓取独立预算 20s，单 provider 8s、整轮 15s；无网络时 provider 失败只记录，不影响 `ready`。`field-priority` 只决定候选选择顺序（按 `title/author/cover/series` 的来源顺序选首个匹配候选），实际写入仍严格只填空白字段。重索引时若新提取结果缺少某可选字段，会保留既有值，不清空在线补全或用户 apply 的内容。
- manifest、阅读资源、进度、书签与阅读设置路由见下一节；未知子路径仍返回 JSON 404。

上传成功后的任务由 SQLite 队列 + 单 worker 执行；worker 空闲时按 1 秒轮询并接受任务重试/取消的即时唤醒。`book.index` 阶段为 metadata → toc → cover → finalize，封面写入 `<IREAD_CACHE_DIR>/covers/<bookId>/<indexVersion>/`，失败不阻塞书籍进入 `ready`，以 `partial` 反映提取不完整。PDF 在 `IREAD_PDF_COVER=auto` 时用容器内 `pdftoppm -f 1 -l 1 -jpeg -r 80 -scale-to 800` 渲染首屏（5s 预算、输出 ≤10 MiB、临时文件随机命名并写入容器 tmp、子进程不继承敏感环境）；渲染失败/超时/工具缺失只 WARN，封面保持 `null` 且 `extraction_status` 仍为 `ok`，因为元数据与页数完整。EPUB 的 `META-INF/encryption.xml` 只在声明内容加密或未知算法时标记不可读；IDPF/Adobe 字体混淆不阻止元数据、目录和封面提取。CBR 索引直接调用 C6 漫画解析器构建 manifest：`page_count` 与自然排序页列表来自真实 RAR4/RAR5 解析（含固实归档），TOC 固定为空数组，封面取自然排序首图的 screen 派生图再生成 grid/detail；索引成功写 `ready` 并递增 `index_version`，原件字节不变。加密、多卷、不安全路径/链接、归档预算超限、损坏和解析超时分别以 `encrypted_archive`、`unsupported_archive`、`unsafe_archive`、`archive_limit`、`invalid_archive`、`parser_timeout` 失败，书籍落到 `error` 且不写页数或封面；其中仅 `parser_timeout` 与原件暂时不可用（`file_unavailable`）允许重试。漫画解析使用 C6 的 60 秒单次预算并继承任务级 timeout/cancel，失败任务不会卡住后续队列。`cache.clear` 与 `book.index` 共用同一 FIFO 队列串行执行，进度阶段为 `clear → done`，不会删除派生目录之外的内容。worker 启动时及每 24 小时低频清理超过 30 天的进度幂等记录（每书仍保留最近 200 条）、过期上传意图和终态旧任务；每本书/每种任务的最新任务始终保留。

### 阅读器数据与原件（阶段3–6 Server 部分）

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

### 阅读统计与书架（阶段9 Server 部分）

迁移 `0006_reading_stats_shelves.sql` 新增 `reading_sessions`、`collections`、`collection_books`、`smart_scopes`、`reading_goals`，并给 `book_metadata` 增加 `series`/`series_index`（`ALTER TABLE ADD COLUMN`，旧行保持 `NULL`）。以下端点均要求有效会话；写操作还需要 `X-CSRF-Token` 与同源校验。**服务端只保存客户端上报的阅读会话并聚合，不采集心跳、不回溯升级前的历史阅读，也不伪造时长**。

- `POST /api/v1/reading/sessions`：JSON `{bookId,profile:"web"|"mobile",startedAt,endedAt,durationSeconds,pagesDelta?}`，成功 `201` 返回含服务端 `sessionId`/`createdAt` 的会话。`durationSeconds` 限 0–1800，`endedAt` 必须晚于 `startedAt`；未知书籍 404，字段/枚举/时间越界 422，语法错误 400，非 JSON 415，超 64 KiB 413。
- `GET /api/v1/reading/stats?range=week|month|year&tz=Asia/Shanghai`：返回 `{readingDays,totalSeconds,currentStreak,longestStreak,finishedBooks,inProgressBooks,byDay:[{date,seconds}],byBook:[{bookId,title,seconds}],yearGoal:null|{target,finished,percent},range,tz}`。区间为本地自然周（周一起）/月/年至今；`byDay` 用本地日期，`byBook` 按区间时长降序最多 10 本。`durationSeconds=0` 的会话可保存但不计入阅读天数/时长/连续天数。**连续天数基于全部已上报会话的本地日期**：今天有阅读从今天倒数，否则从昨天开始（当天结束前不清零）；`longestStreak` 为历史最长连续段。`finishedBooks/inProgressBooks` 是实时全量书架口径（`progressPercent>=99.5` 或 PDF/漫画页到达 `pageCount` 即已完成）。`tz` 默认 `Asia/Shanghai`，可用 IANA 名称覆盖。
- `GET/PUT /api/v1/reading/goals`：年度目标存 `reading_goals(year,target_books)`。GET 支持 `?year=`，无记录返回 `{data:null}`；PUT JSON `{year,targetBooks}`，`year` 1970–9999、`targetBooks` 0–100000，`targetBooks=0` 删除目标（首页 widget 显示“设置目标”）。统计响应里的 `yearGoal.finished` 使用 `reading_progress.updated_at` 落在当年的已完成书籍数——进度表没有独立完成时间，这是本期已知近似；`percent` 四舍五入，可能超过 100。
- `GET /api/v1/shelves`：`{system:[{key,label,count}]×6, collections:[CollectionDTO], series:[{name,count}]}`。`system` 固定顺序 `reading/unread/finished/recent/quick/metadata_missing`，数量实时联表统计。规则：`reading` 有进度且 `0<p<99.5` 未完成；`unread` 无进度或 `p=0`；`finished` 同完成表达式；`recent` 创建于最近 30 天；`quick` `page_count` 为 1–300，或页数未知/为 0 且 `byte_size<5 MiB`；`metadata_missing` 无封面或作者数组为空或系列为空。
- `GET/POST /api/v1/collections`、`GET/PATCH/DELETE /api/v1/collections/{collectionId}`：`CollectionDTO={collectionId,name,description,icon,color,sortOrder,bookCount,createdAt,updatedAt}`。`name` trim 后 1–100 字符，空/超长/含 NUL 返回 422；未知 ID 404；DELETE 成功 204，级联删除归属但不删除书籍。
- `PUT /api/v1/collections/{collectionId}/books`：JSON `{add?:[],remove?:[],order?:[]}`，单事务且全部幂等（重复 add 不改变已有 position，remove 不存在视为成功，order 只调整已存在归属）；任一书籍/收藏不存在返回 404 并整体回滚；成功 `200 {collectionId,bookIds}`。
- `GET/PUT /api/v1/books/{bookId}/collections`：GET 返回 `{bookId,collections}`；PUT `{collectionIds:[...]}` 用给定集合替换归属（幂等、保留已有 position），未知书籍/收藏 404。
- `GET /api/v1/series`、`GET /api/v1/authors`：`{items:[{name,count}],total}`，按名称不区分大小写升序；作者由 `authors_json` 展开，空作者不计入；没有系列的书籍不进入聚合。
- `GET /api/v1/books` 新增 `collection={id}`、`scope={key}`、`series={name}`，可与既有 `q/format/readingState/sort/cursor/limit` 组合；非法 `scope` 400，非法/未知 `collection` 404，空或超 200 字符 `series` 400。列表游标绑定这三项，任一变化返回 400 要求重置游标。`ReadingState` 与 `scope` 可组合，但结果取交集，不互相覆盖。

索引任务现在会写入系列：EPUB 优先 `calibre:series`/`calibre:series_index`，其次 EPUB3 `belongs-to-collection`（`collection-type=series`）与 `group-position`；CBZ/CBR 从原始文件名解析 `第N卷/册/集/部`、`Vol./Volume N`、`#N`，去掉卷号后的文本作为系列名，纯卷号文件名不生成数字系列；PDF 本期不提取。系列为空保持 `NULL`，不视为索引失败。`smart_scopes` 表本期只建结构，内置六类范围规则固定为服务端 SQL，后续自定义规则编辑器再启用。

本目录只声明 Server 端点与数据边界；阅读引擎、共享 ReaderShell、搜索与设置编辑器在 `web/`。阶段3–6 前端已由独立 Web E2E 覆盖，阶段8 独立 E2E/Q 尚未收口；未注册端点仍按未实现处理，UI 不得把 manifest 存在当作“阅读器已验收”。

### 外观设置

外观设置需要有效会话；`PUT` 还必须携带 `X-CSRF-Token` 并通过同源校验。

- `GET /api/v1/settings/appearance`
  - 无持久化行时返回默认记录，不返回 404：
    ```json
    {"schemaVersion":1,"revision":"0","updatedAt":null,"value":{"themeMode":"system","lightPreset":"template","darkPreset":"template","accent":"default","density":"standard","contentWidth":"auto","navCompact":false}}
    ```
- `PUT /api/v1/settings/appearance`
  - 请求体：
    ```json
    {"schemaVersion":1,"baseRevision":"0","value":{"themeMode":"dark","lightPreset":"paper","darkPreset":"midnight","accent":"#3366cc","density":"relaxed","contentWidth":80,"navCompact":true}}
    ```
  - 所有字段必填；未知字段、非法枚举、非整数/越界 `contentWidth`、错误文件类型均拒绝。
  - `themeMode`: `system|light|dark`
  - `lightPreset`: `template|paper|white`
  - `darkPreset`: `template|gray|midnight`
  - `accent`: `default|blue|green` 或小写 `#rrggbb`；自定义色与固定主题背景 `#ffffff`、`#f5f5f4`、`#0a0a0a`、`#18181b`、`#0f172a` 的 WCAG 对比度均需 ≥3.0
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

**阶段1实现决策（与 Web 写入者一致）：** `PUT` 的 `value` 是完整组值而非补丁，7 个字段全部必填；`accent` 只接受 `default|blue|green` 或小写 `#rrggbb`。该决策记录在本服务 README，不改共享 `contracts.md`；后续如需部分更新或扩展字段，必须同步契约与 Web。

`revision` 与 `updatedAt` 均由服务端生成；API 时间输出 UTC RFC3339，数据库存 UTC RFC3339Nano。

### 健康检查

- `GET /healthz`：`200 {"status":"ok","version":"..."}`；失败 `503 {"status":"unavailable"}`。
- `GET /api/v1/health`：`200 {"data":{"status":"ok","version":"..."}}`；失败 `503` 错误包络，`code=storage_unavailable`。

两者都会真实检查 SQLite（连接、迁移表与所有已迁移必需表——含阶段2书库/任务表和阶段3–6阅读器表的可读性）、`IREAD_WEB_DIR/index.html` 存在且非空、三个存储目录可写，不以进程存在代替。响应不输出路径或敏感配置；数据库错误只作为 `storage_unavailable` 返回，不在响应体暴露 SQL、表结构或磁盘路径。

### 静态与 SPA

- 从 `IREAD_WEB_DIR` 提供文件；不暴露目录列表，不拼接任意宿主路径。
- 已知客户端路由 `/`、`/library`、`/settings`、`/books/<一段>`、`/read/<一段>` 返回 `index.html` 200。
- 未知无扩展名路径返回 `index.html` 但 HTTP 状态为 404，由前端渲染 404。
- `index.html` 缺失或为 0 字节时，以上客户端路由及直接 `/index.html` 请求统一返回 404（`no-store`，不返回 200 空页面）。
- 未知 `/assets/*` 或带扩展名资产返回 404，不返回 SPA。
- 未认证的未知 `/api` 前缀返回 JSON `401 unauthenticated`；已认证时返回 JSON 404，都不返回 SPA。
- 缓存：`index.html` 为 `no-cache`；`/assets/*` 指纹资源为 `public, max-age=31536000, immutable`；`sw.js`、manifest、`/icons/`、favicon 与 apple-touch 图标为 `no-cache`。manifest 使用 `application/manifest+json`，`sw.js` 带 `Service-Worker-Allowed: /`。静态 404 使用 `no-store`。
- 静态文件使用 `http.ServeContent`，支持 Range/HEAD。
- 统一安全响应头：`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`。

## SQLite 与迁移

- 数据库位于 `<IREAD_DB_DIR>/iread.db`。
- 打开时启用 `busy_timeout(5000)`、`journal_mode(WAL)`、`foreign_keys(1)`、`synchronous(NORMAL)`，并设置 `SetMaxOpenConns(1)`。
- `schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)` 记录版本；迁移文件内嵌于二进制，每个文件在独立事务中执行并登记版本，失败整文件回滚，可重复打开。
- 当前迁移：
  - `0001_init.sql`：`app_settings("group", schema_version, value, revision, updated_at)`。
  - `0002_auth.sql`：`users`、`sessions`、`auth_contexts` 及会话/预认证索引；仅保存 cookie token 的 SHA-256。
  - `0003_library.sql`：`books`、`book_files`、`book_metadata`、`background_tasks`、`upload_intents` 及书库查询/任务/上传索引；含活动任务部分唯一索引。
  - `0004_reader.sql`：`book_manifests`、`reading_progress`、`progress_mutations`、`bookmarks`、`book_reader_overrides` 及进度/书签索引；为 manifest/进度/书签/单书设置提供持久化。
  - `0005_upload_error_reason.sql`：`upload_intents.error_reason TEXT NULL`，保存校验失败的稳定原因；旧行保持 NULL，重试/取消/提交时清空。
  - `0006_reading_stats_shelves.sql`：`reading_sessions`、`collections`、`collection_books`、`smart_scopes`、`reading_goals` 及统计/收藏索引；`ALTER TABLE book_metadata ADD COLUMN series/series_index`，旧行保持 NULL。
  - `0007_metadata.sql`：在线元数据来源字段、`books.display_title_user_set`、provider/优先级/缓存表；`series/series_index` 由 `0006` 提供，本迁移不重复添加。
- 阶段2已在 `0002`/`0003` schema 上接入认证、上传、书库、任务与封面；`0004` 已支撑 manifest、PDF 原件流、进度、书签与阅读设置端点的持久化，不含阅读引擎/前端阅读器（它们在 `web/`）。服务启动时自动执行未登记迁移，旧阶段1数据库升级保留 `app_settings` 及外观数据；阶段3–6的 `0004` 升级保留既有书库/原件/任务数据；`0005` 保留既有上传记录。
- 新建数据库及其 `-wal`/`-shm` 文件权限收紧到 `0600`；新建存储目录按 `0750` 创建，既有用户卷目录/数据库文件不会被 chmod 改写权限。权限约束仅对本进程首次新建的文件/目录生效。
- 阶段1为单用户、单进程设计：外观写入使用进程内互斥锁 + SQLite 事务做 compare-and-swap，首次插入使用 `ON CONFLICT DO NOTHING` 后重读返回 409；多个服务进程同时写同一数据库不在阶段1保证范围内。如未来多进程部署，需要重新评估锁与事务策略。
- HTTP 服务器设置 `ReadHeaderTimeout=10s`、`ReadTimeout=15s`（配合 1 MiB body 上限）、`WriteTimeout=30s`、`IdleTimeout=120s`。
- WAL 模式下备份应在停止写入后执行，或使用 SQLite 一致性备份机制；不能只拷贝活跃的数据库主文件就宣称备份完整。升级/重建容器时应保留三个持久卷并先备份；根目录部署说明由 ops 维护，本服务只声明数据边界。

## 阅读器数据与资源边界（阶段3–6 Server 部分）

- 已接入 Server：统一 manifest/资源分发（EPUB manifest 与受限资源、CBZ/CBR 页索引与按页图片、PDF 最小 manifest）、PDF 原件流/Range、阅读进度、书签、全局与单书阅读设置；认证与 CSRF 由统一门禁和 handler 第二道检查共同覆盖。EPUB 与漫画的共享路径只注册一套 dispatcher，按书籍格式选择 handler，不会互相遮蔽。
- 未在本目录：EPUB/PDF/漫画阅读引擎、共享 ReaderShell、搜索与设置编辑器在 `web/`；同仓前端已接入并有独立 Web 测试覆盖，阶段8独立 E2E/Q 未收口。复杂书签管理/高亮仍属后续；已认证的未知 API 仍按 404 处理。
- 数据边界：`fileVersion` 只保存 64 位小写 SHA-256；当前版本校验、locator 语义校验、`resourceId` URL 生成、`effectiveValues/fieldSources` 解析在 DTO/格式/服务层完成。`book_reader_overrides` 不存 fileVersion，也不复制全局设置。
- 进度以 `baseRevision` 做 CAS，`clientMutationId + request_hash` 保证重试幂等；同 id 不同请求体为状态冲突。书签按 `(bookId, clientMutationId)` 和 `(bookId, fileVersion, locator_key)` 去重，删除使用 `If-Match` revision。幂等记录每书保留最近 200 条且不超过 30 天，由 `jobs.Manager` 启动时及每日低频触发清理。
- `Store.Check` 已包含五张阅读器表；健康检查仍只返回通用 `storage_unavailable`，不暴露 SQL、表结构或数据库路径。阶段9的统计/书架表同样在 `Store.Check` 中做可读性检查。

## 阅读统计与书架边界（阶段9 Server 部分）

- 已接入 Server：阅读会话写入与统计聚合、年度目标、书架系统范围计数、收藏 CRUD 与批量归属、书籍侧收藏替换、系列/作者聚合、`GET /books` 的 `collection/scope/series` 组合筛选。
- 统计只使用升级后上报的 `reading_sessions`，不采集心跳、不回溯历史；没有会话时所有时长/连续天数为 0，不编造数据。
- `finishedBooks` 与 `yearGoal.finished` 的口径不同：前者是实时书架完成数，后者按 `reading_progress.updated_at` 落在当年近似。进度表没有独立完成时间，这是已知限制；后续若增加完成事件需单独迁移并重算。
- `smart_scopes` 表已建但本期不读写，内置六类规则固定为服务端 SQL；自定义规则编辑器、跨书库/多用户隔离不在本期范围。
- 时区默认 `Asia/Shanghai`，可用 `tz` 覆盖；会话时间入库为 UTC，按天聚合与连续天数在 Go 中按目标时区换算，避免 SQLite 固定偏移在夏令时下出错。

## 阶段2 实现边界

- 已实现：管理员 setup/login/logout、Argon2id 密码散列、数据库会话、预认证上下文、CSRF/Origin 门禁、登录限流、会话过期/撤销/重启持久；两步上传、格式/归档校验、原子保存与重复检测；真实书库分页/详情、受限封面、任务查询/重试/取消；SQLite 持久任务队列与 `book.index` worker。
- `main.go` 在数据库迁移后先执行书库启动恢复，再启动 `jobs.Manager`，最后启动 HTTP；优雅退出先停止 worker（运行中任务释放回队列），再关闭 HTTP 和数据库。`IREAD_INDEX_WORKERS` 上限为 1。元数据服务同时作为 `jobs.Manager` 的 `MetadataHook`：索引事务提交成功后才异步触发，失败不影响任务终态。
- 迁移：`0007_metadata.sql` 为 `book_metadata` 增加 `metadata_source/cover_source/metadata_fetched_at`，为 `books` 增加 `display_title_user_set`，并新增 `metadata_providers`、`metadata_field_priority`、`metadata_cache`；`series/series_index` 由 `0006_reading_stats_shelves.sql` 提供，本迁移不重复添加。
- 上传与 worker 共享 `IREAD_BOOKS_DIR`/`IREAD_CACHE_DIR`；封面 writer 与读取端都使用 `<IREAD_CACHE_DIR>/covers/<bookId>/<indexVersion>/`。漫画页的 screen 派生图写入 `<IREAD_CACHE_DIR>/comic/<bookId>/<fileVersion>/`；`book.index` 的 CBR 索引复用同一 C6 漫画解析器与 screen 档位，任务结束即释放该任务持有的 RAR 会话；Server 关闭时释放漫画 handler 缓存的 RAR 会话。上传成功后任务进入 SQLite 队列，worker 通过 1 秒轮询执行，重试/取消会即时唤醒；worker 同时负责启动及每日的数据库低频清理，失败只记录日志，不阻塞任务队列。
- `IREAD_PUBLIC_ORIGIN` 已由配置读取并用于同源与 Secure Cookie 判定；默认 `http://127.0.0.1:8080`。HTTPS 部署必须在反向代理终止 TLS，并把该变量设为浏览器实际访问的 `https://...` 来源。
- 上传 1 GiB、JSON 64 KiB、意图 24 小时、单次空闲 5 分钟/总时限 30 分钟、归档/图片校验等限额属于服务端强制契约（见 `openspec/changes/build-iread-pwa/contracts.md` 阶段2节），不提供放宽限额的环境变量。上传处理已通过 `http.ResponseController` 覆盖全局 15 秒读超时。
- 阶段2仍假定单进程、单连接写 SQLite；`books`/`db`/`cache` 三卷必须独立，迁移不移动既有数据库或存储目录。多进程/多 worker 不在阶段2保证范围。
- 阶段2.5 浏览器完整流程、容器运行验收与真实设备验证不在本批 Server 结论内；不得据此宣称阶段2整体完成。

## 测试

```bash
cd server
go test ./...
go test -race ./...
go vet ./...
gofmt -l .        # 输出应为空
GOFLAGS=-buildvcs=false go build ./...
```

当前环境如遇 VCS 元数据问题，请在命令前加 `GOFLAGS=-buildvcs=false`。

PDF 校验器支持经典 xref、xref 流、PNG Predictor（含 Predictor 12）和 type-2 `/Type /ObjStm` 压缩对象，并沿 `/Prev` 合并增量 xref。已用真实 80 MB、857 页的线性化 PDF 只读验证 `PageCount=857`；对应的 predictor、ObjStm、`/Prev` 合成样本见 `internal/formats/pdf_test.go`。修复前已索引的 PDF 不会自动回填页数；需在修复后重新索引该文件（例如重新上传同一原件）才能回填，原件本身无需修改。

## 安全边界

- 认证默认仅允许回环 setup；非回环监听必须显式 `IREAD_ALLOW_NON_LOOPBACK=1`。即使认证已接入，也不得在未配置 HTTPS 反向代理和正确 `IREAD_PUBLIC_ORIGIN` 的情况下直接暴露到公网。
- `RemoteAddr` 是 setup 回环判定的唯一依据；阶段2.1 不信任 `X-Forwarded-For`，也没有可信代理配置。反向代理部署必须确保 setup 完成前外部无法到达该端点。
- 上传、书库、任务、封面、EPUB manifest/资源、PDF 原件流、进度、书签与阅读设置均已接入统一认证/CSRF 门禁；原件与派生资源只通过已登记书籍 ID、版本和受限资源 ID 读取，不暴露宿主路径。
- 阅读引擎、共享 ReaderShell、搜索与设置编辑器位于 `web/` 并已接入；本目录只覆盖 Server 数据/资源端点。缓存清理端点与低频维护已接入。未知 API 不会伪装成功。
- `library` 与 `reader` 设置组已接入；未接入的 `other` 分组如实 404。
- 容器、PWA Shell、Web 五路由与浏览器 E2E 已由其他写入者完成，见根 README 与独立 QA 报告；本目录不重复实现或宣称其细节。

## 未验证项

- 用户视觉确认尚未完成；设计截图不等同于用户确认。
- 真实 iPhone/Android、PWA standalone、安全区/横竖屏未验证。
- 容器运行验收尚未由独立 QA 复核；HTTPS/反向代理与 Secure Cookie 真机链路未验证。
- 已用真实最小 EPUB 在临时目录/端口完成 Server 联调（setup/login/CSRF、上传、索引、书库、封面）；阅读器 Server 集成测试覆盖 EPUB/漫画统一分发、真实 CBR 样本与 `status=error` 时的加密/多卷/不安全真实原因、真实 PDF 上传→`book.index` succeeded→`ready`→manifest、PDF 状态矩阵（ready/索引中/加密/索引失败）与 Range、进度、书签与阅读设置。worker 的 CBR 索引测试覆盖 RAR4/RAR5/固实归档、加密/多卷/不安全/损坏归档、队列续跑与失败重试；`formats` 已放行 CBR，真实上传→`book.index` succeeded→`ready`→manifest 链路已由集成测试覆盖。完整 PDF 解析矩阵与 1000+ 书库规模不在本批 Server 测试范围；浏览器/移动端由独立 Web E2E 覆盖，见根 README。
- 阶段8（视口/正文输入、设置字段、本书自动保存、PDF 命中搜索、页数回退、Slider 可访问性）代码已接入且门禁通过，但独立 E2E/Q 审查未完成；大 PDF、长时内存与真机不在本轮结论内。缓存清理端点与低频维护已接入。
- 阶段1外观写入仍是单进程假设；多服务进程并发写同一 SQLite 不在保证范围。
