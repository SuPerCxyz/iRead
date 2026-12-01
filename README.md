# iRead

iRead 是面向单管理员的自托管阅读库。一个容器提供书库、浏览器阅读器和可安装的 PWA，书籍原件和 SQLite 数据保存在本机。

## 快速开始

准备 Docker Engine 和 Docker Compose v2，在项目目录执行：

```bash
cp .env.example .env
openssl rand -base64 32
```

编辑 `.env`，设置 `IREAD_ENV=production`、填写刚生成的 `IREAD_SETUP_TOKEN`，并将 `IREAD_PUBLIC_ORIGIN` 设为浏览器访问地址。本机默认地址是 `http://127.0.0.1:8080`。通过域名访问时，填写外部 HTTPS 地址。

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:8080/api/v1/health
```

打开页面，输入安装令牌并设置管理员密码。默认端口只绑定本机回环。远程访问使用 HTTPS 反向代理。已有发行镜像也可配合 Compose 使用。[部署、升级与恢复](docs/deployment.md)

## 阅读与文件

| 格式 | 使用方式 |
| --- | --- |
| EPUB | 可重排阅读、目录、书签、续读、高亮与书摘、边距、主题和自定义字体。固定版式和 DRM 文件不在当前阅读范围。 |
| PDF | 按需读取原件、跳页、搜索、目录及缩放。有文字层的 PDF 支持文字选择。 |
| CBZ、CBR | 逐页加载，支持单双页、连续布局及左右阅读方向。 |
| TXT、Markdown | 在线预览。TXT 显示纯文本，Markdown 渲染标题、表格和代码。 |
| DOC、DOCX、RTF、ODT | 用容器内 LibreOffice Writer 生成在线 PDF 预览，可重试转换并下载原件。 |

所有已支持的格式均按需加载，优先显示首页或上次阅读的位置。TXT、Markdown 和 Office 在线预览在当前浏览器记住最近阅读的源行或页面。

没有可用原生目录时，可在「目录范围」中选择实际页、EPUB 逻辑页或原文行。范围在本机按书籍与阅读版本保存，点击预览中的「在正文打开」可跳转。书库支持搜索、筛选、书架、收藏和最近阅读。

四种正式阅读格式可主动下载整本离线书包。浏览器需要信任当前来源，且由真实登录会话授权。普通局域网 HTTP 地址可在线浏览，远程 PWA 安装和离线阅读使用 HTTPS。[PWA 与验收边界](docs/verification.md)

默认自动查找书籍元数据的服务为 Google Books 和 Open Library。EPUB 与有文字层的 PDF 可在选区中显式调用在线翻译，配置的翻译服务会收到所选文字和翻译方向。[第三方服务配置](docs/deployment.md#外部服务)

## 版本与开发

GitHub 主分支构建发布到 `ghcr.io/supercxyz/iread` 的开发标签，正式 Git 版本标签使用同名镜像和 `latest`。选定稳定版本标签便于重现部署。镜像的实际可用状态以工作流和容器注册表为准。[发布策略](docs/deployment.md#镜像标签)

- [开发与贡献](CONTRIBUTING.md)
- [后端接口、配置和数据边界](server/README.md)
- [发布验证和已知边界](docs/verification.md)
- [Foliate 来源、适配与 MIT 许可](web/src/vendor/foliate-js/VENDOR.md)
