# 验收记录与适用范围

具体场景、候选和通过记录见 [OpenSpec 任务](../openspec/changes/build-iread-pwa/tasks.md)。工作区验证、独立镜像验证、GitHub 开发发布和正式标签发布分别记录。

## 已验证行为

- 隔离 Chromium 验证过 EPUB、PDF、CBZ、CBR 的真实阅读，以及 TXT、Markdown、DOC、DOCX、RTF、ODT 的在线预览和原件下载。Office 验证包括中文、带版本的 PDF Range、失败重试和缓存重建。
- 目录范围通过十种格式样本，覆盖 PDF 原生目录和远页、EPUB 同章文字与图像定位、漫画逐页和错误恢复、TXT 原文行及 Markdown 的标题、表格、代码。
- 四种正式阅读格式已做受信来源的冷启动离线验证。按书和原件版本授权，明确的未认证响应和退出会撤销旧的本机授权。
- 版本 0.1.0 的隔离生产镜像通过 Firefox TLS 首次设置、登录、CSRF 拒绝和重启续用。旧 SQLite 0014 至 0015 已使用经校验的冷备验证数据、索引、外键、原件 SHA-256 和从新冷备恢复后的重新登录。OIDC 验证使用模拟身份提供方，正常部署可按实际提供方复验。
- 大 PDF 有 139,828,197 字节样本的 Range 与缓存测量，以及 1544 页、41,353,405 字节样本的连续滚动和远页测量。指标只适用于对应样本、机器和网络条件。
- 全格式按需加载在隔离 Chromium 验证了 EPUB 远章、漫画远页、PDF 远页以及文本远行的实际内容。118,095,845 字节的 PDF 首画在第 329 页。冷开 366 个 `206` 响应传输 23,986,149 字节，暖开 175 个传输 11,468,800 字节，两次均只请求必要结构和页面片段。四种 Office 格式同版本暖开均恢复第 32 页，正文传输为零。
- EPUB 桌面首拖、重开首拖及移动独立显示模式的深色选区通过实际浏览器操作。保存高亮后清除选区、调整视图或重开均可见，撤销高亮仍保留书摘。本轮移动测试使用 Chromium 模拟独立显示，实体 iPhone 尚未验证。

## 定向复验

以下命令在 `web` 目录执行。浏览器需要安装 Playwright 的 Chromium。Office 用例额外依赖本机 `soffice` 生成合成文件。

目录范围测试会创建账号并上传合成文件。为它准备专用的回环实例、空数据和安装令牌，再设置 `IREAD_RANGE_E2E_URL` 与对应的 `IREAD_E2E_SETUP_TOKEN`，然后运行：

```bash
node tests/reader-range.e2e.mjs
```

书摘和章节收藏的深链复验使用同样的隔离实例，设置 `IREAD_DEEP_LINK_E2E_URL` 以及安装令牌后运行 `node tests/reader-deep-links.e2e.mjs`。

PDF 压测使用已上传的获授权样本，必须提供目标来源、该样本的书籍 ID 和页数。

```bash
BASE_URL="$test_origin" PDF_BOOK_ID="$sample_book_id" PDF_PAGE_COUNT="$sample_page_count" \
  STRESS_ASSERT=1 node tests/reader-pdf-scroll-stress.e2e.mjs
```

可使用 `STRESS_OUT_DIR` 保存本次数据和截图。未指定时使用独立临时目录。选择有实际 PDF 资源与当前任务隔离的实例。

## 当前未完整覆盖

实体 iPhone Safari、主屏幕 PWA、Android Chrome 的安装、旋转、后台恢复和更新尚无整套证据。浏览器窄视口与安全区模拟用于复验布局。长读 30–60 分钟、300 MB PDF 和 1000–3000 本书库仍需在明确环境中完成完整性能验证。设备限制和可选功能保留在 OpenSpec 账本，正式发布状态以对应镜像和工作流为准。
