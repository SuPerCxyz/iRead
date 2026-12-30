# iRead 文档

[项目首页](../README.md) · [快速开始](../README.md#快速开始) · [镜像版本](deployment.md#镜像标签) · [常见问题](troubleshooting.md)

## 开始阅读

| 我想做什么 | 入口 |
| --- | --- |
| 将第一本书加入书库、收藏或分架 | [导入与整理](reading.md#导入与整理) |
| 用链接添加小说、手动补章、切换来源或追更 | [网络小说](novels.md) · [桌面导入扩展](../tools/iread-clipper/README.md) |
| 设置浅色和深色主题、保留单书配色 | [全站主题](reading.md#全站主题) |
| 拖动进度、查看目录或按百分比跳转 | [手机阅读导航](reading.md#在手机上跳到指定位置) |
| 调整字体、显示双页或裁切漫画白边 | [选择阅读方式](reading.md#选择阅读方式) · [调整阅读设置](reading.md#调整阅读设置) |
| 按日期回看一本书的阅读时长与趋势 | [阅读日志](reading.md#书籍详情) |
| 管理书签、彩色划线和漫画页笔记，回到原文 | [标记与回顾](reading.md#标记与回顾) |
| 在手机上续读、离线或处理冲突 | [离线阅读](reading.md#离线阅读) |
| 连接阅读器、导出到笔记工具 | [设备授权](deployment.md#阅读设备) · [思源笔记](deployment.md#思源笔记) |

## 管理服务

- **首次安装**　[独立镜像示例](compose.image.yaml) · [初始化与数据目录](deployment.md#初始化和访问)
- **远程访问**　[HTTPS 与 Caddy](deployment.md#https-与-caddy) · [OIDC 登录](deployment.md#oidc-登录)
- **管理图书**　[目录导入](deployment.md#目录导入) · [全文搜索](deployment.md#全文搜索) · [格式边界](../README.md#支持的格式)
- **保护数据**　[外部服务](deployment.md#外部服务) · [在线备份与隔离恢复](deployment.md#在线备份与隔离恢复) · [冷备与升级](deployment.md#备份升级和恢复)

## 开发与验证

[本地开发](../CONTRIBUTING.md) · [服务端配置与 API](../server/README.md) · [EPUB 集成](../web/src/features/reader/epub/INTEGRATION.md) · [漫画集成](../web/src/features/reader/comic/INTEGRATION.md)

需要评估资源或兼容性时，先看[运行环境与验证记录](verification.md)，再按对应场景复验。浏览器模拟、实体设备和候选镜像的结论分别记录。
