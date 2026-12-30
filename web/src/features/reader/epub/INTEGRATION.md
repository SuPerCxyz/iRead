# EPUB 引擎接入说明

[文档中心](../../../../../docs/README.md) · [阅读协议](../../../../../server/README.md#可重排阅读与偏好) · [漫画引擎](../comic/INTEGRATION.md)

根据清单类型挂载阅读器。展示、筛选和下载使用书库的原始格式，切勿将 `manifest.format` 用作下载扩展名。引擎只消费当前章节及相关资源，持久化前检查书籍、文件版本和原始定位。

## 回归要点

- 使用独立样本验证跳章、选段、保存后重开和资源失效。确认断网新页能读取已发布的书包，旧版修改不会写入新版原件。
- 可重排原件共享 EPUB 定位和笔记协议。使用 [Calibre 样本流程](../../../../../docs/verification.md#复现可重排原件测试)复验书库筛选、实际图文、下载原件和离线恢复。

## 入口

```ts
import {
  createEpubReaderEngine,
  type EpubReaderEngine,
} from "@/features/reader/epub"
```

`createEpubReaderEngine()` 返回 `ReaderEngine` 的超集，额外提供：

- `applySettings(partial)`：字号、行高、段间距、缩进、对齐、左右/上下边距、最大宽度、分页/滚动、双栏、颜色、出版方 CSS 开关。
- `getSettings()`：当前合并后的设置。
- `getLocation()`：最近一次 relocate 的稳定 locator。
- `retrySection(index?)`：章节局部失败后重试；会保留最近位置。

可选构造参数 `{ settings, initialLocation }`，用于挂载前预置设置或恢复位置。

## 书库格式和阅读协议

书库保留原始格式。非 DRM 的 MOBI、AZW3、FB2、FB2.ZIP 在服务端直接解析，提供与可重排 EPUB 相同的章节和资源清单。阅读器按 `manifest.format === "epub"` 挂载，进度、书签、章节笔记和已下载书包使用相同定位协议。下载原件使用单独的书籍下载地址。

四种新格式的单个原件限制为 64 MiB。浏览器按需读取章节及其资源，整本离线会主动下载清单中的资源。测试原件由 `node tests/native-books-fixtures.mjs` 在临时目录生成，需要本机已有 Calibre 与 ImageMagick。生成工具仅用于测试。

## 共享 Shell 集成

1. `ReaderSurface` 在 `manifest` 为 EPUB 且 `readingCapabilities.canRead` 时渲染一个专用容器；引擎 `mount()` 会接管该容器（`replaceChildren`），因此不要把引擎容器和占位正文放在同一层。
2. `readerEngineFactory` 按格式动态加载 `createEpubReaderEngine`。`capabilities` 在挂载前为可渲染，固定布局会在 `mount()` 时以明确错误拒绝并更新 `capabilities.canRender=false`。
3. 把设置面板的 `reflow` effective values 映射到 `applySettings()`；字段名与 `shell/settings-model.ts` 一致，包含
   `styleMode/fontFamily/latinFontFamily/headingFontFamily/codeFontFamily/fontSize/lineHeight/paragraphSpacing/textIndent/align/horizontalMargin/verticalMargin/maxWidth/pagination/columns/animation/publisherCSSMode`。
   默认 `smart` 按原文语义应用增强，`original` 保留原书样式，`simple` 简化装饰。字体选择使用账号内的文件 ID，宿主验证后提供临时 Blob URL。离线字体从当前授权书包读取并校验摘要，不能用外部 URL 替代。
   颜色字段命名为 `background/textColor/linkColor/selectionColor`（可选）。
4. `restore()` 接受 `epub-cfi` 与 `epub-anchor`；`subscribeLocation()` 上报的 `epub-cfi` locator 可直接用于进度/书签。CFI 失效时引擎会回退到同章节的 `anchorId`/`textQuote`。
5. `handleViewportChange()` 已按视口重算边距/最大宽度/双栏；调用后引擎会按 CFI 恢复位置。
6. 固定布局、加密/不可读 resource 由服务端 manifest 先拒绝；引擎只处理 reflowable EPUB。

## 安全边界

- 章节 HTML、CSS、图片、字体全部从 E3 resource API 按需获取，再序列化为自包含 blob 文档。
- HTML 清洗移除 `script/iframe/object/embed/form/base/meta refresh`、`on*`、`javascript:`、外部链接；CSS `url()`/`@import` 重写为 blob 或阻断。
- iframe sandbox 固定为 `allow-same-origin allow-scripts`（foliate/WebKit 事件需要），主防线是章节 `<head>` 的 CSP：`script-src 'none'`、`connect-src 'none'`、`frame-src 'none'`、`object-src 'none'`，仅允许 `img/style/font blob: data:`。
- 不把 iframe origin 当作身份；资源请求由父页面带 same-origin 凭据发起。
- `unload`/`unmount`/`dispose` 撤销章节与资源 object URL；资源 blob 在本次引擎实例内缓存，样式变化不重新下载。

## 阅读能力与边界

- 支持相邻章节预取、搜索、文字选择和高亮。资源遵守共享调度器的缓存及取消约束。
- 上下边距在分页模式下映射到 Paginator 的 `margin` 和 `max-block-size`。连续滚动模式在章节滚动视口外留出等量空间，改变前从当前可见正文记录锚点。
- 固定布局 EPUB 明确拒绝。
- `/read/:id` 由 ReaderShell 负责加载清单并恢复位置。显式下载离线书包时一并准备 EPUB 组件。

## 校验

```sh
cd web
pnpm typecheck
pnpm lint
pnpm check:styles
pnpm test
pnpm build
CHROME_PATH=/path/to/chrome node tests/reader-epub.e2e.mjs
```

E2E 默认尝试 18080/18081；端口不可用时会选择附近空闲端口并启动临时 Go 服务 + Vite，数据目录在 `/tmp/opencode`。真实 EPUB 夹具在测试脚本内生成（nav/NCX/CSS/图片/系统字体）。
