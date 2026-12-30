<p align="center">
  <img src="web/public/pwa-192x192.png" width="88" alt="iRead 书本图标">
</p>

<h1 align="center">iRead</h1>

<p align="center"><strong>把书留在自己的服务器上，在浏览器里接着读。</strong></p>

<p align="center">
  <a href="https://github.com/SuPerCxyz/iRead/actions/workflows/containers.yml"><img alt="容器构建" src="https://github.com/SuPerCxyz/iRead/actions/workflows/containers.yml/badge.svg?branch=master"></a>
  <a href="https://github.com/SuPerCxyz/iRead/pkgs/container/iread"><img alt="GHCR 镜像" src="https://img.shields.io/badge/GHCR-iread-2563eb?logo=docker&logoColor=white"></a>
  <a href="docs/deployment.md#镜像标签"><img alt="Linux amd64" src="https://img.shields.io/badge/Linux-amd64-475569?logo=linux&logoColor=white"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#支持的格式">支持的格式</a> ·
  <a href="docs/reading.md">阅读指南</a> ·
  <a href="docs/deployment.md">部署与升级</a> ·
  <a href="docs/README.md">文档中心</a>
</p>

iRead 是面向个人的自托管书库。一个容器提供书库、阅读器和可安装的 PWA。使用同一个管理员账号，就能在电脑和手机之间同步进度、书签与笔记。原件和 SQLite 数据由你保管。

![珠光白主题下的桌面书库，左侧按主题分架，顶栏有上传与账号入口，下方展示封面、作者和收藏状态](docs/images/library.jpg)

## 读书时可以做什么

- **挑选外观**　在「设置 → 外观」预览[九套主题](docs/reading.md#全站主题)，可让书库跟随系统切换明暗，也能单独指定书页颜色。
- **读技术书**　在 EPUB 中[调整排版风格](docs/reading.md#排版风格与自定义字体)，查看引用、脚注和提示，横向浏览宽表格，一键复制代码。可分别指定中文、英文、标题和代码字体。
- **整理藏书**　上传文件，或挂载只读目录增量导入。用标签、书架和系列找书，保存常用筛选，检查缺卷与重号。
- **回顾一本书**　在[书籍详情](docs/reading.md#书籍详情)里写短评，按日期查看阅读时长和趋势。用四种颜色标出重点，按章节或日期回顾书摘。
- **从上次的位置继续**　从[首页](docs/reading.md#从首页继续阅读)打开最近在读的书。大 PDF 按字节范围请求，漫画逐页加载。切换设备时恢复上一次保存的位置，遇到进度冲突可自行选择。
- **带着书出门**　联网时主动下载整本，断网仍能阅读、划线或给漫画页写笔记。回来后在「已下载」同步、检查或修复本机副本。
- **找回读过的段落**　手动建立本地全文索引，跳到命中章节、页面或原文行。书摘可按选文和笔记检索，也可导出 Markdown。

![阅读器打开原创样书《潮汐来信》，左侧为章节目录，正文使用暖色主题并保存了一处高亮](docs/images/reader.jpg)

<details>
<summary>查看智能增强下的标题、引用与提示</summary>

![原创样书《潮汐观测手册》的标题、引用来源、提示框、脚注及行内代码](docs/images/reader-smart.png)

</details>

<sub>截图均来自隔离实例。头像、封面和正文为演示创作，首次部署时书库为空。</sub>

<details>
<summary>查看九套主题的浅色和深色预览</summary>

![外观设置中的九套主题组合与明暗预览](docs/images/themes.jpg)

</details>

## 快速开始

在 **Linux amd64** 主机上准备 Docker Engine、Compose v2 或更高版本、curl 和 OpenSSL。下面的首次安装命令使用[预构建镜像](docs/compose.image.yaml)，只监听本机地址，默认使用 8080 端口。已有实例请直接看[备份与升级](docs/deployment.md#备份升级和恢复)。

```bash
mkdir -m 700 iread && (
  set -eu
  cd iread
  umask 077
  curl -fsSL https://raw.githubusercontent.com/SuPerCxyz/iRead/master/docs/compose.image.yaml -o compose.yaml
  openssl rand -hex 8 | sed 's/^/IREAD_INSTANCE=/' > .env
  openssl rand -hex 32 | sed 's/^/IREAD_SETUP_TOKEN=/' >> .env
  docker compose up -d --pull always --wait
  curl -fsS http://127.0.0.1:8080/api/v1/health
)
```

1. 服务健康后，在同一台主机打开 [iRead](http://127.0.0.1:8080)。
2. 通过受信任的本地编辑器打开 `iread/.env`，将 `IREAD_SETUP_TOKEN` 的值填入安装页面，设置管理员密码。以后用密码登录。
3. 点击顶栏的「上传」，整理完成后打开第一本书。右上角头像可打开[账号菜单](docs/reading.md#导航与账号)。后续管理命令在 `iread` 目录执行。

每次安装生成独立实例标识和三个持久卷。**保留原来的 `.env`**，更换 `IREAD_INSTANCE` 会指向另一组卷。若安装目录已存在，命令会停止。

**在服务器或 NAS 上安装？** 默认端口仅限宿主机访问。要在其他设备上使用，请先配置 [HTTPS 与反向代理](docs/deployment.md#https-与-caddy)，再用实际域名完成初始化。安装令牌和 `.env` 请勿分享。

**已有统一登录？** 在首次开放访问前配置 [OIDC](docs/deployment.md#oidc-登录)。指定身份首次登录后自动成为唯一管理员，无需在页面输入安装令牌或设置密码。建议随后在「设置 → 账号与登录」补设本地密码，供身份服务暂时不可用时登录。

**选择版本**　示例跟随 `dev-latest`，本页介绍的是当前主分支能力。`latest` 跟随正式版，已发布的 `v0.1.0` 早于九套全站主题、OIDC 首次初始化、下述新增格式和设备同步功能。需要固定版本时在 `.env` 中设置 `IREAD_VERSION`，可选已发布的稳定标签或北京时间分钟标签。参见[版本与升级策略](docs/deployment.md#镜像标签)。

## 支持的格式

| 格式 | 阅读方式 | 整本离线 | 主要限制 |
| --- | --- | :---: | --- |
| EPUB | 智能增强、原书排版、简约、主题、字体、目录、选文高亮 | 支持 | 不支持固定版式和 DRM |
| MOBI、AZW3/KF8、FB2、FB2.ZIP | 服务端直接解析原件，浏览器按节读取 | 支持 | 无 DRM，单本最多 64 MiB，复杂版式可能简化 |
| PDF | 跳页、搜索、缩放、连续或双页阅读 | 支持 | 加密文件仅保存原件，选文需要文字层 |
| CBZ、CBR | 单双页、左右翻页、条漫与白边裁切 | 支持 | CBR 不支持加密、多卷及超过 64 MiB 的字典 |
| TXT、Markdown | 按原文行续读，支持 Markdown 表格和代码 | 在线 | 预览上限 8 MiB，UTF-8 或带 BOM 的 UTF-16 |
| DOC、DOCX、RTF、ODT | LibreOffice Writer 生成 PDF 预览 | 在线 | 转换输入最多 64 MiB，输出最多 128 MiB，依赖 Linux 隔离 |

一般原件上传上限为 1 GiB。离线包占用浏览器存储，未同步的本地内容不会进入服务器备份。查看[格式边界](docs/deployment.md#可重排原件)与[离线使用方法](docs/reading.md#离线阅读)。

## 数据与连接

自动联网匹配书目信息默认关闭。启用后可能发送 ISBN、书名和作者。选区翻译会提交所选文字。可在设置中检查访问记录，或为单本书限制内容外联。[了解隐私与外部服务](docs/deployment.md#外部服务)

阅读设备可使用独立的 OPDS 口令。KOReader 可在比对后双向同步 PDF 与漫画页码。Kobo 支持单书领取和实验性 EPUB 书库同步。设备协议通过模拟客户端验证，实体固件兼容性仍需实测。[配置设备与撤销授权](docs/deployment.md#阅读设备)

## 文档与贡献

| 想做什么 | 从这里开始 |
| --- | --- |
| 导入图书、调整排版、整理书摘 | [阅读指南](docs/reading.md) |
| 配置域名、OIDC、导入目录或备份 | [部署与恢复](docs/deployment.md) |
| 排查登录、上传、预览或离线问题 | [常见问题](docs/troubleshooting.md) |
| 核对浏览器、性能和测试条件 | [验证记录](docs/verification.md) |
| 本地开发、接入接口或提交修改 | [贡献指南](CONTRIBUTING.md) · [后端接口](server/README.md) · [全部文档](docs/README.md) |
