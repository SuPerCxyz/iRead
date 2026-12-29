# 开发与贡献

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

在 `web` 目录运行 `pnpm dev`，打开 `http://127.0.0.1:5173`。Vite 默认把 API 和健康请求转发到 8082。设备协议测试直接向 Go 服务的 `/opds`、`/kosync` 或 `/kobo` 发送隔离测试请求。使用本次生成的令牌完成初始化。在专用可信开发环境中可显式使用免密码模式，生产配置会拒绝该组合。[后端配置](server/README.md#配置)

## 测试

```bash
# 从项目根目录验证发布策略及规范
python3 -B .github/scripts/test_publish_image.py
openspec validate build-iread-pwa --strict

# Web 目录
pnpm typecheck
pnpm lint
pnpm check:styles
pnpm test

# server 目录
go test ./... -count=1
```

浏览器用例使用合成文件和临时数据，按改动选择 `web/tests/` 中对应入口。触及 Docker 运行层时先在本机隔离构建，再运行运行时检查。

```bash
docker build --build-arg VERSION=0.1.0 -t iread:local-check .
bash .github/scripts/smoke-image.sh iread:local-check 0.1.0
```

参见[具体业务验收与环境边界](docs/verification.md)。提交时说明可观察行为、相关测试和未验证环境。用户数据、环境密钥和临时浏览器产物应留在工作区之外。
