# 部署、升级与恢复

iRead 通过 Go 同源服务提供 Web、API 和图书资源。容器以 `10001:10001` 运行，默认把宿主机 `127.0.0.1:8080` 映射到容器的 8080 端口。Compose 使用三个独立命名卷。

| 容器路径 | 内容 |
| --- | --- |
| `/data/db` | SQLite 数据库、管理员账号、书架、进度和阅读设置 |
| `/data/books` | 书籍原件与上传暂存 |
| `/data/cache` | 可重建的封面、漫画页和 Office 预览 |

## 初始化和访问

从 `.env.example` 创建私有 `.env`，设置 `IREAD_ENV=production`。生成足够长的 `IREAD_SETUP_TOKEN`，通过页面完成首次设置。此令牌在初始化前保护管理入口，管理员密码用于后续登录。

通过反向代理访问时，给代理配置 TLS 和监听域名，转发到宿主机 `127.0.0.1:8080`。将 `IREAD_PUBLIC_ORIGIN` 设为浏览器实际访问的外部来源，例如 `https://read.example.com`，仅包含协议、主机与可选端口。代理需保留资源的 `Range`、`If-Range`、`Content-Range` 和 `206` 语义。iRead 根据外部来源校验请求并设置 Cookie 属性。生产环境禁止 `IREAD_DEV_NO_AUTH=1`。

本机使用回环地址即可开通正常密码认证。安装 PWA 和离线资源还依赖浏览器对实际访问来源的信任，安装入口随平台不同。iOS 从 Safari 的分享菜单添加到主屏幕，Android 从 Chrome 的安装提示或菜单安装。

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/v1/health
```

## 镜像标签

- `devYYYYMMDDHHmm` 记录北京时间发布分钟。已用分钟顺延，`devlatest` 跟随通过验证的当前 GitHub `master`。
- `vMAJOR.MINOR.PATCH` 对应 GitHub 稳定 Git 标签，`latest` 跟随已发布的最高稳定版本。版本重跑复用同版本和源提交的已发行摘要。
- 两条发布路径使用同一个 Dockerfile，执行 Go、Web、隔离健康检查和 Foliate 许可核对。工作流目标为 `ghcr.io/supercxyz/iread`。当前构建范围为 Linux amd64。[工作流配置](../.github/workflows/containers.yml)

GHCR 首次创建的包默认私有。对于访问受限的镜像，先登录 `ghcr.io` 并确认当前账号有拉取权限。[GitHub 容器注册表文档](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#pushing-container-images)

拉取已有固定版本时，可用 Compose 覆盖文件指定镜像。以下例子要求该版本已存在于注册表。

```yaml
# compose.image.yaml
services:
  iread:
    image: ghcr.io/supercxyz/iread:v0.1.0
```

```bash
docker compose -f compose.yaml -f compose.image.yaml up -d --no-build --pull always
```

## 备份、升级和恢复

1. 保留当前镜像摘要和私有部署配置，在维护窗口停止 iRead 写入。
2. 冷备完整的 `/data/db`（包括存在的 WAL 或 SHM 文件）和 `/data/books`。对备份记录 SHA-256，SQLite 副本运行 `PRAGMA quick_check` 和 `PRAGMA foreign_key_check`。派生缓存可以重建。
3. 先把副本恢复到独立空卷，使用不同的回环端口启动候选。核对健康、登录、书库计数、原件 SHA-256 和已保存阅读位置，再更新选定实例。
4. 保留前次可用的镜像和已校验冷备。如果候选迁移了数据，使用与旧版兼容的备份卷回退。原运行卷保留以便核对。

Compose 停止服务后，可冷拷贝原数据目录：

```bash
docker compose stop iread
backup="backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p -m 700 "$backup"
docker compose cp iread:/data/db "$backup/db"
docker compose cp iread:/data/books "$backup/books"
```

## 外部服务

- 自动书籍元数据使用 Google Books 和 Open Library，可通过 `IREAD_METADATA_AUTO=off` 关闭。部署者可配置提供方，自定义服务见设置中的「元数据来源」。
- 在线翻译含默认的免令牌 MTranServer 兼容服务。可用 `IREAD_TRANSLATION_URL` 指定完整地址，`IREAD_TRANSLATION_TOKEN` 提供相应令牌。只有点击翻译时才向该服务发送所选文字与方向。
- OIDC 默认关闭。启用前先完成本地密码初始化，按同一公开来源配置发行方和回调地址。本地密码仍可登录。[OIDC 和其他配置](../server/README.md)
