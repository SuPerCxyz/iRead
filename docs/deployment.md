# 部署、升级与恢复

[文档中心](README.md) · [首次安装](../README.md#快速开始) · [版本](#镜像标签) · [域名](#https-与-caddy) · [OIDC](#oidc-登录) · [备份](#备份升级和恢复) · [排障](troubleshooting.md)

iRead 通过 Go 同源服务提供 Web、API 和图书资源。容器以 `10001:10001` 运行，默认把宿主机 `127.0.0.1:8080` 映射到容器的 8080 端口。Compose 使用三个独立命名卷。

| 容器路径 | 内容 |
| --- | --- |
| `/data/db` | SQLite 数据库、管理员账号、书架、进度和阅读设置 |
| `/data/books` | 书籍原件与上传暂存 |
| `/data/cache` | 从原件提取的封面、漫画页和 Office 预览 |

## 初始化和访问

选择一种安装方式，并沿用该方式管理数据。两种文件不能直接相互覆盖。

| 安装方式 | 配置和卷名 | 启动方式 |
| --- | --- | --- |
| [预构建镜像](compose.image.yaml) | 按[快速开始](../README.md#快速开始)将文件另存为 `compose.yaml`。项目名为 `iread-<IREAD_INSTANCE>`，卷名如 `iread-<IREAD_INSTANCE>_iread-db` | `docker compose up -d --pull always --wait` |
| [仓库源码](../compose.yaml) | 使用仓库根目录的 `compose.yaml` 和私有 `.env`，固定卷名为 `iread-db`、`iread-books`、`iread-cache` | `docker compose up -d --build --wait` |

预构建示例使用随机实例标识，避免复用其他实例的数据库。管理现有实例时不要重新生成标识。Shell 已导出的同名变量会覆盖 `.env`，尤其注意 `IREAD_INSTANCE`、`IREAD_SETUP_TOKEN`、`IREAD_VERSION` 和 `COMPOSE_PROJECT_NAME`。端口被占用时，在独立镜像示例的 `.env` 中同时调整 `IREAD_HOST_PORT=8090` 和 `IREAD_PUBLIC_ORIGIN=http://127.0.0.1:8090`，经反向代理时后者应填外部 HTTPS 来源。

**从源码安装**时，在仓库根目录首次执行以下命令，保留已有环境文件。

```bash
test -e .env || (umask 077 && cp .env.example .env)
openssl rand -hex 32
```

用私有编辑器将输出填入 `.env` 的 `IREAD_SETUP_TOKEN` 并设置 `IREAD_ENV=production`。使用 `chmod 600 .env` 限制读取。不要把令牌粘贴到 URL、工单或聊天中。默认用安装令牌设置管理员密码。若使用 [OIDC 首次登录](#oidc-登录)，请在开放访问前完成下方配置。

通过反向代理访问时，给代理配置 TLS 和监听域名，转发到宿主机 `127.0.0.1:8080`。将 `IREAD_PUBLIC_ORIGIN` 设为浏览器实际访问的外部来源，例如 `https://read.example.com`，仅包含协议、主机与可选端口。代理需保留资源的 `Range`、`If-Range`、`Content-Range` 和 `206` 语义。iRead 根据外部来源校验请求并设置 Cookie 属性。生产环境禁止 `IREAD_DEV_NO_AUTH=1`。

本机使用回环地址即可开通正常密码认证。安装 PWA 和离线资源还依赖浏览器对实际访问来源的信任，安装入口随平台不同。iOS 从 Safari 的分享菜单添加到主屏幕，Android 从 Chrome 的安装提示或菜单安装。

```bash
docker compose config --quiet
docker compose ps
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/v1/health
```

## HTTPS 与 Caddy

先把域名解析到代理服务器。假设实际访问地址为 `https://read.example.com`，在 iRead 的 `.env` 中设置 `IREAD_PUBLIC_ORIGIN=https://read.example.com`，重新创建服务。以下域名需替换成你控制的域名。

**Caddy 运行在同一宿主机**时，沿用默认回环端口，站点示例如下。

```caddyfile
read.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

**Caddy 也运行在容器中**时，把两个服务接入同一个受信任的 Docker 网络。在 iRead 的 Compose 文件中移除 `ports`，为服务添加网络，并在文件顶层声明该网络。上游改为 `reverse_proxy iread:8080`。下例假设外部网络 `public` 已存在且 Caddy 已加入。多个实例共用网络时请为每个上游选择唯一别名。

```yaml
services:
  iread:
    networks: [public]
networks:
  public:
    external: true
```

请合并片段并保留原服务的其他配置。备份实际在用的 Caddyfile 后先验证再平滑加载。以下命令适用于宿主机安装的 Caddy，路径按实际安装调整。使用容器时在代理容器内执行相同的 Caddy 命令。

```bash
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
curl -fsS https://read.example.com/api/v1/health
```

核对证书、版本和安装或登录页后再开始使用。若加载后检查失败，恢复原 Caddyfile，重新验证并加载。代理或 CDN 不应公开缓存认证接口和私有书籍。启用设备同步前请查看[设备密钥日志要求](#阅读设备)。

## OIDC 登录

当前主分支和对应的 `dev-latest` 支持直接用 OIDC 初始化。默认关闭 OIDC，沿用本地密码安装流程。启用后，只有服务端指定的一个身份可以通过 OIDC 成为管理员。已有管理员继续使用同一书库和原密码。更改允许的身份会改变谁能管理这份书库，请限制配置文件的写权限。

**新实例先配置再开放访问。** 在首次对外服务前设定 HTTPS 来源和下列变量。独立镜像示例仍要求生成并保管安装令牌，以防手动关闭 OIDC 后开放本地初始化。OIDC 登录本身无需提供令牌或本地密码。

1. 在身份提供方注册服务端客户端，使用授权码模式及 PKCE S256，允许 `openid profile`。回调地址必须与当前来源一致，例如 `https://read.example.com/api/v1/auth/oidc/callback`。
2. 将以下字段合并到本地 `.env`，填好三个空值后才将开关改为 `on`。Issuer 使用提供方公布的地址。Subject 是该客户端 ID Token 中的 `sub`，不要用邮箱替代。

```dotenv
IREAD_OIDC_ENABLED=off
IREAD_OIDC_ISSUER=https://auth.example.com
IREAD_OIDC_CLIENT_ID=''
IREAD_OIDC_CLIENT_SECRET=''
IREAD_OIDC_SUBJECT=''
```

3. 保留单引号，避免 Compose 将密钥中的美元符号当成变量。内容中的单引号写作 `\'`。在私有终端执行 `docker compose config --quiet`，再执行 `docker compose up -d --force-recreate --wait iread`。仅重启旧容器不能更新环境。
4. 选择「使用 OIDC 登录」。首次成功验证签名、Issuer、唯一受众、指定 Subject 和登录请求后，服务自动创建唯一管理员和会话。身份不符或授权中断不会创建账号。启用或配置错误时，安装令牌也无法绕过 OIDC 初始化。
5. 建议在「设置 → 账号与登录 → 设置本地密码」输入两次密码并选择「保存本地密码」。密码至少 10 个字符、最多 128 字节。仅可补设一次，已有密码不会被覆盖。保留当前窗口，在隐私窗口分别验证本地密码和 OIDC 登录。退出 iRead 只撤销本站会话。

### 账号资料与头像

身份验证通过后，iRead 从签名 ID Token 读取 `preferred_username`、`name` 和 `picture`。提供方如需单独批准 `profile` 权限，请为该客户端授权。资料只用于显示，姓名和头像都不能代替指定的 `sub`。

[Pocket ID 的资料声明](https://github.com/pocket-id/pocket-id/blob/c0abd9322d0a67e200434baacc662e9c7cde1389/backend/internal/oidc/claims_service.go#L154-L172)直接包含这些字段。服务只读取发行方对应身份的[公开 PNG 路径](https://github.com/pocket-id/pocket-id/blob/c0abd9322d0a67e200434baacc662e9c7cde1389/backend/internal/controller/user_controller.go#L44)，不跟随重定向，不转发 Cookie 或访问令牌。其他地址和仅由 UserInfo 提供的头像不显示。缺图或图片下载失败会显示首字符，仍可正常登录。

0034 起，新登录会话将登录方式、处理后的用户名和姓名、可选的重编码 PNG 保存在 SQLite 中。头像最长边为 128px。服务不保存 OIDC 令牌、原始身份声明、上游头像地址或原始图片。密码会话只有登录方式，开发免登录不创建资料。浏览器只从受保护的同源接口读取头像，响应禁止缓存。

服务重启或更新容器后，有效会话仍显示登录时的资料。**升级到 0034 前已经登录的会话**不会自动补齐姓名和头像。若无法确定登录方式，菜单显示「登录方式未知」。要刷新资料，先同步离线修改，再从头像菜单退出并使用 OIDC 重新登录。刷新页面不会向身份提供方重新取图，其他设备也不会套用本次登录的新资料。

退出或撤销会话时同步删除对应资料。会话达到空闲或绝对期限后立即失去读取权限，带过期 Cookie 的请求会清理该会话资料。服务启动时及运行期间每 15 分钟清理过期记录。

### 避免失去登录权限

- **关闭 OIDC 或更换提供方前**，先补设并验证本地密码，再修改开关或提供方配置并重建服务。若已关闭 OIDC 但原会话仍有效，可在该会话中补设。已设密码在提供方不可用或配置错误时仍可使用。
- **只有 OIDC 且已无有效会话**，请恢复原提供方账号、授权客户端、Issuer、Subject 和回调配置，再重新登录。保管好服务端配置的独立安全副本。管理员已存在时关闭 OIDC、替换安装令牌或重新调用 setup 都不能重置密码。若身份无法恢复，也没有可用密码、会话或可登录的历史备份，应用没有自助恢复入口。
- **备份恢复或降级前**，在隔离副本上验证登录。纯 OIDC 备份不带提供方配置或会话，需另行恢复配置。旧镜像可能无法处理没有密码的管理员。降级使用与目标版本匹配且已验证密码登录的备份，保留当前完整快照，避免丢失备份之后的修改。请勿直接编辑凭据表或开启开发免认证。
- **空库配置错误**时修复配置并重建。若决定改用本地初始化，先保护访问入口、配置强随机安装令牌并核对书库确实为空，再显式切换到 `off`。不要分享包含客户端密钥或令牌的配置输出。

## 外观设置的版本兼容

新安装和旧版未修改的默认缓存使用珠光白。已保存的经典中性、纯白等预设及自定义强调色继续生效，更新服务不会改写现有偏好。若升级后暂时看不到[九套主题](reading.md#全站主题)，请先确认服务版本，再按应用提示更新 PWA，并重新打开旧标签页。

旧版可能拒绝新外观标识。降级前如已保存新版配色，请在新版「设置 → 外观」中分别为浅色和深色选择目标版本支持的预设，例如都选择「经典中性」，再切回需要的明暗模式并确认同步成功。使用隔离副本验证兼容和登录能力，保留当前完整备份。

## 镜像标签

- `YYYYMMDD-HHmm` 记录北京时间发布分钟。已用分钟顺延，`dev-latest` 跟随通过验证的当前 GitHub `master`。例如 `20261229-1730` 对应北京时间 2026 年 12 月 29 日 17:30。旧开发标签保留，使用 `devlatest` 的部署需主动切换到 `dev-latest` 才会继续跟踪更新。
- `vMAJOR.MINOR.PATCH` 对应 GitHub 稳定 Git 标签，`latest` 跟随已发布的最高稳定版本。版本重跑复用同版本和源提交的已发行摘要。
- 两条发布路径使用同一个 Dockerfile，执行 Go、Web、隔离健康检查和 Foliate 许可核对。工作流目标为 `ghcr.io/supercxyz/iread`。当前构建范围为 Linux amd64。[工作流配置](../.github/workflows/containers.yml)

GHCR 首次创建的包默认私有。对于访问受限的镜像，先登录 `ghcr.io` 并确认当前账号有拉取权限。[GitHub 容器注册表文档](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#pushing-container-images)

独立镜像示例通过 `.env` 的 `IREAD_VERSION` 设置标签，修改前先[冷备并在隔离副本验证](#备份升级和恢复)。以下覆盖文件仅供使用仓库根目录 Compose 且希望保留原固定卷的实例。以下配置的 v0.1.0 仅示范镜像写法，请用实际包含所需功能的已发布版本替换。

```yaml
# compose.image.yaml
services:
  iread:
    image: ghcr.io/supercxyz/iread:v0.1.0
```

```bash
docker compose -f compose.yaml -f compose.image.yaml up -d --no-build --pull always --wait
```

## 目录导入

在 Compose 项目目录创建可选的 `compose.override.yaml`，将示例宿主机路径换成只存放待导入书籍的专用目录。容器用户 10001 需要目录遍历和文件读取权限。

```yaml
services:
  iread:
    environment:
      IREAD_IMPORT_DIR: /import
    volumes:
      - /srv/iread/inbox:/import:ro
```

运行 `docker compose config -q` 核对配置后，再按正常流程启动。勿把整块数据盘、Web 目录或现有数据卷用作导入源。建议先在目录外写完文件，再原子移入。导入程序跳过符号链接及不支持的扩展名，保留原文件；移出源目录不会从书库删除。重复以内容哈希判断，未变文件在重启后也能按扫描记录跳过。失败文件下次扫描重试。若保持相同大小和修改时间原地替换文件，请更新修改时间以触发扫描。

仅当仓库源码部署同时使用前述镜像覆盖文件时，显式加载三个文件。

```bash
docker compose -f compose.yaml -f compose.image.yaml -f compose.override.yaml up -d --no-build --pull always --wait
```

数据库版本 0030 起，数据库保存成功导入或已去重文件的路径摘要、身份摘要和图书关联。Linux 比对设备、inode、ctime、修改时间和大小，其他平台比对修改时间和大小。相同文件不再暂存和重新计算内容哈希。换卷、移动文件或存储系统变更文件身份可能触发重新校验，内容相同仍去重。源目录移除文件只清理对应扫描记录。扫描状态只展示最近一次执行和前 50 条失败记录。已入库数表示原件持久化成功，后续索引和转换仍可能失败。自动元数据开关同样适用于该目录。移除挂载与 `IREAD_IMPORT_DIR` 后重建容器可停止扫描。

## 可重排原件

上传或目录导入支持 `.mobi`、`.azw3`（KF8）、`.fb2` 和 `.fb2.zip`。原件保留 SHA-256 和原扩展名。服务端完整解析源内容，按标题、原分节或段落边界划分阅读章节。浏览器请求章节和引用图片，直接下载仍返回原件。服务端单次解析占用会随文件增大，解析过程串行，阅读构造器只复用最近一本的结果，空闲约一分钟释放。重新解析不会修改原件。

- 每本原件和生成的正文与图片合计各限 64 MiB，最多 5000 节及 5000 个图片资源。单图最多 8 MiB、1600 万像素，支持 JPEG、PNG 和 GIF。
- FB2 使用 XML 正文和内嵌图片。表格按单元格顺序提取文字，行内插图按原有顺序分段显示。FB2.ZIP 需为单个普通 FB2 文件，压缩比不超过 200，拒绝加密、路径越界、ZIP64 和超限容器。
- MOBI 和 AZW3 读取 BOOKMOBI 容器的 UTF-8 或 Windows-1252 正文。支持未压缩、PalmDOC 和受限 HUFF/CDIC 解码。独立工具实测的是 PalmDOC 压缩的 MOBI6 和 KF8。混合封装使用首套可读正文，AZW3 要求首套为 KF8。拒绝加密内容。固定版式、复杂 KF8 片段重排、原始样式、脚注跳转、脚本和远程资源均不保证复现。排版依使用的阅读器主题而定。
- 拒绝超过原件上限的上传意图时返回 413。受保护或无法解析的内容返回 422，请提供完整的无 DRM 版本。

## 容器资源

Compose 默认设置 2 个 CPU、2 GiB 内存与 512 个进程的上限，丢弃 Linux capabilities 并禁止通过执行文件提权。可在 .env 中按需调整 `IREAD_CPUS`、`IREAD_MEMORY_LIMIT` 和 `IREAD_PIDS_LIMIT`。这些限制作用于整个容器，包含主服务和 Writer 子进程。较小内存上限可能导致转换期间容器重启。升级前确认卷可由 UID 10001 读写。

缓存设置显示所在文件系统的总量和当前可用容量。漫画命中率仅统计进程启动后适屏 JPEG 派生缓存。原图请求和浏览器缓存命中不在统计内。RAR 同时最多解码两份，最多保留四个会话，每个会话最多缓存 64 MiB 图片，空闲两分钟后释放。RAR 字典上限 64 MiB，超过上限时索引失败，仍可下载原件。solid 压缩可能依赖前面条目的字典，远跳延迟与普通压缩不同。

## Office 转换隔离

转换需要 Linux amd64 或 arm64 且内核启用 [Landlock](https://docs.kernel.org/userspace-api/landlock.html) ABI 3 以上与 [seccomp](https://docs.kernel.org/userspace-api/seccomp_filter.html)。Writer 使用独立的原件副本、配置和本地通信目录，只能访问转换工作区及指定的系统程序、库、字体和必要系统文件。禁用 IP 套接字和向外连接，超时 90 秒。运行目录、原件库及密钥禁止放入系统程序或数据目录，例如 /usr/share。

Writer 转换的原件上限为 64 MiB，输出 PDF 上限为 128 MiB，转换超时为 90 秒。原件可在转换失败后下载。

登录后检查 `GET /api/v1/system/writer` 的 `data.writer`。available 表示找到了 soffice.bin 且隔离探测通过，仍需用测试文档验证实际转换。missing 表示未找到程序，isolation_unavailable 表示架构、内核或容器权限不支持。服务继续提供下载，转换会拒绝运行。请在兼容内核及允许 Landlock 系统调用的容器环境重试，勿关闭容器安全策略。单个格式转换失败时检查文件和任务错误。

## 整理数据迁移

导出包含全部有标签或收藏的非回收图书。JSON 内含标题、文件指纹及个人分类，请妥善保管。导入按 SHA-256 匹配现有原件，跳过未入库和已回收的图书，保留目标书名及已有分类。预览不会写入，确认后仅新增缺少的收藏和标签。

每次导入请求最多 16 MiB、50,000 本和 100,000 个标签关联。超限时请将 items 列表拆为多个保留 version 的文件，确保同一个文件内的原件标识不重复。大规模整库迁移请使用完整备份。

## 在线备份与隔离恢复

准备独立私有目录，确保容器用户 10001 可写。该目录不得与数据卷、导入源或静态目录重叠。将以下配置合并到已有的 Compose 覆盖文件，保留其他服务项。

```yaml
services:
  iread:
    environment:
      IREAD_BACKUP_DIR: /backup
    volumes:
      - /srv/iread/backups:/backup
```

1. 备份前确认可用容量足以容纳数据库、全部原件和字体，恢复时还需要一份完整副本。使用维护窗口，暂停导入和修改。SQLite 快照期间单连接可能短暂阻塞其他请求，快照外同期新增的文件也可能被计入孤立文件。
2. 在「设置 → 备份与恢复」创建备份。每份备份位于以 ID 命名的目录，包含数据库、字体、书籍原件、摘要与清单。派生缓存可重建。新备份生成时移除会话及其显示资料和头像、设备及其同步进度和思源授权。数据库仍含账号、书摘、原文索引与设置，清单包含文件名，须限制访问并自行加密存放。
3. 选择校验，核对 SQLite 迁移版本、完整性和外键、清单、文件大小与 SHA-256。在线备份要求数据库迁移记录连续，从 0015 至当前版本。旧版冷备请走下方独立卷升级流程。缺失或损坏的原件会阻止发布备份和切换恢复目录。缺少原件或校验错误时检查原数据与存储设备。校验可以发现意外损坏，无法证明备份来自可信来源。只接收自行生成并妥善保存的备份。
4. 选择恢复，服务在备份卷内生成新的 `restore-…` 独立目录。恢复副本清除登录会话及其显示资料和头像、预认证上下文、设备口令、设备专属 KOReader 进度、Kobo 配送记录与阅读状态及思源授权，原运行目录及备份本身保持不变。沿用备份时的密码状态，按[登录恢复说明](#避免失去登录权限)重新登录并核对外部来源设置。
5. 将恢复副本复制到独立空卷，用不同回环端口验证。运行卷不会自动切换。未完任务在进程重启后需重试，异常断电可能留下隐藏临时目录。请另外保存配置、冷备和异地副本。

在线备份不复制 Office 派生预览。恢复后打开文档若出现 `409 document_preview_missing`，点击「重新生成预览」，等任务成功后重新打开。若失败，先在设置里确认 Writer 状态，检查卷空间、资源限制和转换隔离条件，再使用「重试预览」。原件无需重新上传。[两档资源配置的恢复验证](verification.md#本地候选镜像)

## 备份、升级和恢复

「备份与恢复」列出磁盘上的快照。最近一次任务结果仅保留至下一任务或服务重启，切换书库前请对所选快照重新校验。

数据库迁移在服务启动时自动执行。不要让两个写入实例使用同一套卷，也不要把已升级的数据库直接交给旧版本。安装配置和备份请保存在独立、受保护的位置。冷备和直接复制的 SQLite 快照仍可能含有效会话及其显示资料。需要去除会话时，请使用上方的在线备份与隔离恢复功能。

1. 保留当前镜像摘要和私有部署配置，在维护窗口停止 iRead 写入。
2. 冷备完整的 `/data/db`（包括存在的 WAL 或 SHM 文件）和 `/data/books`。对备份记录 SHA-256，SQLite 副本运行 `PRAGMA quick_check` 和 `PRAGMA foreign_key_check`。升级到 0027 前另存 `/data/cache/covers`，在副本首次启动前一并放回。服务自动导入可用的旧版外部封面，不重新联网。两种尺寸都缺失时，旧备份只有封面引用，需手动重选。此后外部封面随数据库备份，清理派生缓存或重建书籍索引会保留选择。
3. 先把副本恢复到独立空卷，显式更换三个固定卷名和回环端口，禁用导入、自动元数据和外部集成后启动候选。使用仓库根目录的 Compose 时，仅传 `-p` 更换项目名仍会复用固定卷。使用独立镜像示例时，请复制部署目录后更换副本的实例标识，创建后核对挂载的实际卷名。核对健康、登录、书库计数、原件 SHA-256 和已保存阅读位置，再更新选定实例。
4. 保留前次可用的镜像和已校验冷备。如果候选迁移了数据，使用与旧版兼容的备份卷回退。原运行卷保留以便核对。

核对当前 Compose 实例的实际挂载。命名卷显示完整卷名，绑定挂载的卷名列为空。

```bash
docker inspect --format '{{range .Mounts}}{{println .Destination .Name}}{{end}}' "$(docker compose ps -aq iread)"
```

以下命令会停服并冷拷贝三个数据目录。选择维护窗口后执行。

```bash
set -eu
umask 077
backup=$(mktemp -d "$HOME/iread-cold.XXXXXXXX")
docker compose stop iread
docker compose cp iread:/data/db "$backup/db"
docker compose cp iread:/data/books "$backup/books"
docker compose cp iread:/data/cache "$backup/cache"
(
  cd "$backup"
  find db books cache -type f -exec sha256sum {} + > SHA256SUMS
  sha256sum --check --quiet SHA256SUMS
)
printf '冷备位置 %s\n' "$backup"
```

示例需要 GNU Coreutils 和足够空间，停止后不会自动重启。若只做冷备，核验后用 `docker compose start iread` 恢复当前实例。若升级独立镜像实例，在完成副本验证后再修改原部署目录里的版本并执行 `docker compose up -d --pull always --wait`。回退时使用旧镜像、原配置和旧卷或完整冷备。切换后若已有新增数据，先另行保存再评估差异。不要执行删除卷的 Compose 命令。

<details>
<summary>数据库版本与升级核对项</summary>

迁移 0016 为选段和章节书摘建立共享创建序号。历史记录沿用原先相对顺序，无法还原缺失的创建时间。0017 保存文档进度，0018 保存内容隐私策略和联网权限记录，0019 保存设备授权摘要。0020 创建 FTS5 全文索引表，0021 添加书籍标签，0022 添加回收站，0023 增加设备权限范围及 KOReader 进度，0024 记录思源授权，0025 保存单书进度重置快照，0026 保存动态书架筛选条件，0027 保存选定外部封面的两种 JPEG。0028 新增书签分类，0029 扩展原件类型，0030 持久化扫描记录，0031 增加独立 Kobo 同步凭据、增量配送记录和阅读状态。0032 为标注增加高亮颜色，原有标注默认黄色，笔记、收藏与创建顺序不变。旧客户端同步时省略颜色会保留服务器的值。

0034 新增会话资料表，旧版在线备份可在新版恢复后升级。0033 的六张历史表仍参与结构校验，升级后请勿手工删除。历史正文与阅读记录随 SQLite 备份和恢复，不计入清单中的原件数。备份可能含阅读内容，请限制访问并为数据库增长留出空间。

新增的 EPUB 排版风格和独立字体选择沿用现有阅读设置，不增加迁移。保存新设置后，旧镜像可能无法识别这些字段。降级前请保留当前数据，在隔离副本核对旧版与升级前备份，避免旧版直接写入现有卷。

请核对原有进度、手动和自然完成记录，使用一份测试图书验证重置和撤销。请先完成冷备并在副本上核对书摘数、带笔记的摘录和跨页查询。旧版本回滚使用对应版本的完整冷备。

</details>

## 全文搜索

首次使用或新增、重新解析图书后，在全文搜索页启动索引。每次处理尚未建立索引或原件、解析版本发生变化的就绪图书。原件分行索引和全文检索索引彼此独立。EPUB、MOBI、AZW3、FB2 和 FB2.ZIP 按章节、TXT 和 Markdown 按源行、PDF 和 Office 派生预览按页提取。后两类依赖镜像内的 pdftotext。每本限制 2 分钟、32 MiB 文本及 20 万段。没有可提取文字的图书无法提供搜索命中。

SQLite 会保存提取的文字，包括私密书内容，请为数据卷和备份预留空间并限制访问。回收图书会隐藏搜索结果，索引仍保留。短于三个字符的查询需要扫描正文，超时时请增加搜索词长度。更换自编译 SQLite 时需保留 FTS5 和 trigram 支持。

## 阅读设备

在设置中添加 OPDS 设备，保存仅显示一次的设备口令。目录地址为站点来源加 `/opds`，Basic 认证用户名为设备 ID，密码使用该设备的独立口令。反向代理需转发 Authorization 请求头。仅通过可信的 HTTPS 或本机回环使用，切勿把密码写到地址、日志或书签。

设备可以浏览和下载全部已就绪的非私密原件，无法调用管理员 API。开启内容离线会暂停 OPDS 访问。设备丢失或口令遗失后撤销原授权，再创建新设备。服务器无法删除已下载到设备上的副本。当前目录服务不自动回写阅读位置。设备凭据按用途隔离，开启内容离线也会暂停下列设备服务。

- KOReader 使用[进度同步插件](https://github.com/koreader/koreader/blob/master/plugins/kosync.koplugin/api.json)，自定义服务器填站点来源加 `/kosync`。用 KOReader 专用的设备 ID 和口令登录，无需注册。要互相同步的终端使用同一授权和同一文档识别方式。反向代理需允许 X-Auth-User、X-Auth-Key 和 PUT，切勿记录认证头。服务端保留文档标识、位置、百分比、设备信息及更新时间，后写入覆盖同一文档旧进度。设备文档标识不能自动证明原件一致。手动选择 PDF、CBZ 或 CBR 后，先核对页数和版本，再决定采用设备页码或将 iRead 页码推送至设备。只同步整页位置，不同步缩放和页内偏移。可重排文档位置无法可靠映射，仅供比对。预览后如任一端变化，需重新比较。撤销会清除该授权下的同步进度。
- Kobo 使用普通浏览器打开站点的 `/kobo`，输入单书授权码。每个码在 15 分钟内有效，使用一次即失效。输错时在原页更正，若已兑换后原件缺失或下载中断，请确认原件恢复后再生成新码。支持 EPUB、PDF、CBZ、CBR 或 TXT 原件，阅读能力取决于设备。发送前和领取时均核对隐私与图书状态。

### Kobo 原生同步（实验性）

1. 使用 HTTPS，对外访问地址应与 `IREAD_PUBLIC_ORIGIN` 一致。先在反向代理、负载均衡、监控和错误采集系统关闭 `/kobo-sync/` 的访问日志或遮盖整个路径。端点含设备密钥，切勿公开或存入共享剪贴板。服务端调试日志已遮盖该路径。
2. 在设置中为每台设备创建独立的 Kobo 同步授权，保存仅出现一次的完整端点。备份设备原有配置。在支持自定义端点的固件中，修改 `.kobo/Kobo/Kobo eReader.conf` 的 `[OneStoreServices]` 下 `api_endpoint` 为该完整地址，保留其他配置。重新连接网络后从设备发起同步。
3. 仅提供已就绪且未设私密的 EPUB 原件、元数据、可用封面和 Kobo 独立阅读状态。每批最多 100 本，支持增量和已配送书目的撤下通知。状态按同一书籍的最后写入保存，用于该服务下的 Kobo 客户端。Kobo Location 无法精确换算为 iRead 的 CFI，故不自动改写浏览器进度。
4. 此端点不转发原厂商店、账户、购买或云书库请求。更改配置可能影响原有服务。恢复时先还原原端点，再撤销 iRead 设备授权。撤销会删除该设备配送记录和最后由它写入的 Kobo 状态，设备上已领取的副本不会自动删除。若地址泄露，请立即撤销。
5. 验证范围为本地模拟协议客户端，未连接实体 Kobo。固件行为可能因型号、网络和版本而异。普通浏览器单书配送可独立使用。

## 思源笔记

在 .env 中设置 `IREAD_SIYUAN_URL` 为可信思源服务根地址，`IREAD_SIYUAN_NOTEBOOK` 为已打开、可写的笔记本 ID，`IREAD_SIYUAN_TOKEN` 为该服务的 API 令牌。仅回环地址允许 HTTP。容器内的 127.0.0.1 指向容器自身。令牌不要写入前端或提交到仓库。

重建服务后在浏览器启用授权，只有手动发送时才提交所选书摘。每次限 1000 本书、请求体 1 MiB，含私密书或已回收图书时拒绝整批发送。使用[思源 Markdown 文档接口](https://github.com/siyuan-note/siyuan/blob/master/docs/API.md#create-a-document-with-markdown)，标题中的斜杠会替换为全角字符。响应不确定时先在目标笔记本检查，避免重复发送。停用授权会阻止后续提交，已发送的笔记仍留在思源。地址、笔记本或令牌变更后需重新启用。

## 外部服务

在「设置 → 元数据来源」保存并启用自定义来源后，点「测试连接」。服务器使用该来源的认证配置请求 `/search?title=iRead-connection-test`，不发送私人书名、作者或 ISBN。测试限 1 MiB 响应，拒绝重定向；返回空 `results` 数组也表示连接和格式检查通过。该测试不保证能补全某本书。离线模式禁止测试，最近测试结果只在当前页面显示。

自定义元数据源默认拒绝私网。仅为信任的来源显式开启私网授权，预览及应用私网封面要求来源仍启用且名称、协议、主机和端口匹配。私网请求不使用系统代理或跟随重定向。

内容离线开关禁止元数据匹配、候选检索、外部封面抓取、选区翻译和思源发送，也暂停阅读设备的内容访问。单书隐私开关对指定书籍生效，旧翻译客户端无法提供书籍 ID 时，书库有任一私密书就拒绝翻译。全局开关开启时单书无法重新放行。权限修改只影响之后的请求，无法撤回已发送的内容。登录使用的 OIDC 和部署更新独立于内容服务。联网活动仅记录是否准许一次操作，命中缓存时也可能有记录。

- 自动书籍元数据默认关闭。`IREAD_METADATA_AUTO=on` 允许 EPUB、PDF、CBZ、CBR 索引成功后向 Google Books 和 Open Library 等服务发送 ISBN、作者或书名（可能来自文件名）。文档不参与自动匹配。关闭自动匹配不影响用户主动查询或翻译。部署者可配置提供方，自定义服务见设置中的「元数据来源」。
- 在线翻译含默认的免令牌 MTranServer 兼容服务。可用 `IREAD_TRANSLATION_URL` 指定完整地址，`IREAD_TRANSLATION_TOKEN` 提供相应令牌。只有点击翻译时才向该服务发送所选文字与方向。
- OIDC 默认关闭。可通过指定身份首次登录。按同一公开来源配置回调地址，关闭前先补设本地密码。[OIDC 和其他配置](../server/README.md)
