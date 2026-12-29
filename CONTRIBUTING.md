# 开发与贡献

[项目首页](README.md) · [文档中心](docs/README.md) · [服务端 API](server/README.md) · [验证范围](docs/verification.md)

## 从哪里开始

| 想改动的内容 | 主要入口 |
| --- | --- |
| 服务启动、配置与路由 | [Go 入口](server/cmd/iread/main.go) · [配置](server/internal/config) · [HTTP](server/internal/httpapi) |
| 数据库与兼容 | [SQLite 迁移](server/internal/store/migrations) · [存储实现](server/internal/store) |
| 文件校验与索引 | [格式检查](server/internal/formats) · [可重排原件](server/internal/nativebook) · [书库](server/internal/library) |
| 阅读和离线 | [共享阅读器](web/src/features/reader/shell) · [EPUB](web/src/features/reader/epub/INTEGRATION.md) · [PDF](web/src/features/reader/pdf) · [漫画](web/src/features/reader/comic/INTEGRATION.md) · [离线包](web/src/features/offline) |
| 复验与发布 | [定向浏览器脚本](web/tests) · [镜像工作流](.github/workflows/containers.yml) · [标签策略](.github/scripts/publish_image.py) |

## 依赖

使用 Node.js 24、pnpm 11.25.0 和 Go 1.26。Docker 构建会安装 Office 预览和 PDF 封面所需的运行依赖。在容器外测试相应功能时，准备 LibreOffice Writer、中文字体和 Poppler 的 `pdftoppm`、`pdftotext`。文档转换测试需要支持 [Landlock 和 seccomp](docs/deployment.md#office-转换隔离) 的 Linux 环境。

## 本地运行

从项目根目录安装 Web 依赖：

```bash
cd web
pnpm install --frozen-lockfile
pnpm build
```

另开终端，在项目的 `server` 目录启动 Go。示例使用专用开发目录和 8082 端口。

```bash
export IREAD_SETUP_TOKEN="$(openssl rand -base64 32)"
IREAD_ADDR=127.0.0.1:8082 \
IREAD_PUBLIC_ORIGIN=http://127.0.0.1:5173 \
IREAD_BOOKS_DIR=../data-dev/books \
IREAD_DB_DIR=../data-dev/db \
IREAD_CACHE_DIR=../data-dev/cache \
IREAD_WEB_DIR=../web/dist \
go run ./cmd/iread
```

在 `web` 目录运行 `pnpm dev`，打开 `http://127.0.0.1:5173`。Vite 默认把 API 和健康请求转发到 8082。设备协议测试直接向 Go 服务的 `/opds`、`/kosync`、`/kobo` 或设备专用的 Kobo 同步端点 发送隔离测试请求。使用本次生成的令牌完成初始化。在专用可信开发环境中可显式使用免密码模式，生产配置会拒绝该组合。[后端配置](server/README.md#配置)

## 测试

按改动选择检查。更新接口时同时核对调用端、持久化和错误恢复。涉及存储迁移时，使用合成旧库或独立副本核对升级和回退。请勿在已有书库中运行测试。

```bash
# 从项目根目录验证发布策略及规范
python3 -B .github/scripts/test_publish_image.py
openspec validate build-iread-pwa --strict

# Web 目录
pnpm typecheck
pnpm lint
pnpm check:styles
pnpm test
pnpm build

# server 目录
go test ./... -count=1
```

浏览器用例使用合成文件和临时数据，按改动选择 `web/tests/` 中对应入口。触及 Docker 运行层时先在本机隔离构建，再运行运行时检查。

```bash
docker build --build-arg VERSION=0.1.0 -t iread:local-check .
bash .github/scripts/smoke-image.sh iread:local-check 0.1.0
```

参见[具体业务验收与环境边界](docs/verification.md)。提交时说明可观察行为、相关测试和未验证环境。用户数据、环境密钥和临时浏览器产物应留在工作区之外。


## 提交前

- 使用 `git diff --check` 检查空白，核对新增文件与变更范围。说明复现方式、预期行为、已经执行的检查和仍待验证的平台。
- 改动阅读器时，同时核对首次打开、定位、关闭释放和重开。离线相关改动还应检查断网重开、服务端版本变化和未决修改。使用[定向复验表](docs/verification.md#定向复验)选择脚本。
- 文档插图使用隔离实例、原创或已获授权的样本和真实 UI。提交前检查截图中的地址、账户、文件名和元数据。不要提交浏览器会话、测试数据库或含密钥的日志。
- 更新镜像发布规则时，先运行本地发布策略测试。开发标签与稳定标签的职责见[镜像标签](docs/deployment.md#镜像标签)。不要用正式版本标签测试工作流。
