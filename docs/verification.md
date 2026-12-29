# 验收记录与适用范围

[文档中心](README.md) · [候选镜像](#本地候选镜像) · [性能样本](#阅读性能诊断) · [复验方法](#定向复验) · [未测范围](#当前未完整覆盖)

| 证据 | 覆盖范围 |
| --- | --- |
| [浏览器兼容](#移动视口兼容性) | 三引擎模拟、更新和离线，未代替实体安装验收 |
| [阅读与设备](#阅读工具离线副本与设备) | 真实浏览器操作、临时服务和模拟设备协议 |
| [原件解析](#calibre-大样本验证) | 四种原创图文样本，含首节字节与堆增量 |
| [千本书库](#1000-本书库) · [远跳](#100-mb-pdf-远跳和连续滚动) · [长读](#300-mb-pdf-连续阅读) | 具体构建、设备条件和样本的单次结果，不能推算其他环境的速度 |

工作区测试、隔离镜像、开发发布和正式版本分别记录。数据库编号表示迁移版本。具体实现与历史验收可追溯至 [OpenSpec 任务](../openspec/changes/build-iread-pwa/tasks.md)。

## 首页截图来源

使用单独的回环实例和空临时卷，关闭联网元数据。18 本演示 EPUB 的书名、作者、插图和正文均为样例创作。通过上传接口和书库功能生成三个主题书架、四个收藏。阅读器截图使用暖色背景与衬线字体，选文后保存高亮并重开目录。书库和账号菜单使用本地模拟 OIDC 提供方签发的演示身份和自制狐狸图标。三张 JPEG 均由 Playwright 直接截取，不含用户书库、账号、访问地址或浏览器会话。

## 当前源码验证

- 含 0031 迁移的工作区通过 `go test -count=1 ./...` 与 `go vet ./...`。19 个包有测试，6 个包无测试文件。全包回归启用 Calibre 小样本，大样本另做定向测试。
- 定向 Go HTTP 测试验证 PDF 双页与 Webtoon 裁边设置、书签分类、改名及修订冲突、章节笔记离线比较写入、增量扫描跨重启跳过和变更重读、KOReader PDF 双向页码交换及冲突。三页 PDF 采用设备第一页、第二页时，iRead 进度分别为 0% 和 50%。FB2 表格内容可检索，插图前后文字顺序核对通过。
- Kobo 使用无浏览器会话的隔离模拟客户端。验证了初始化、EPUB 元数据和字节一致的原件下载、增量同步、Location 回写、私密撤下、设备撤销和路径日志脱敏。未使用原厂账号、外部商店或实体设备。
- 独立 SQLite 校验 0027 至 0031 迁移保留旧设备、进度、私密和回收状态、封面及导入关联，撤销设备和删除图书后检查级联。此项仅覆盖数据库。
- 使用 [Calibre 9.2.1](https://download.calibre-ebook.com/9.2.1/) 的 [ebook-convert](https://manual.calibre-ebook.com/generated/en/ebook-convert.html) 由原创中文多章 HTML 及本地图生成样本。工具在禁网的 1 CPU、1 GiB 临时容器中运行，仅用于生成测试文件，部署不需要 Calibre。

| 实测原件 | 字节数 | 生成的可读节数 |
| --- | ---: | ---: |
| MOBI6，PalmDOC 压缩 | 100181 | 9 |
| KF8，PalmDOC 压缩 | 108093 | 9 |
| FB2，按目录分节 | 276070 | 8 |
| FB2.ZIP，单文件 | 13481 | 8 |

独立 HTTP 测试核对每本上传、索引、首尾共 24 处正文标记的顺序、中文、插图读取与原件逐字节一致。另用受保护头和超限意图验证拒绝。Calibre 默认只生成一个 FB2 分节，验证章节结构时额外传入 `--sectionize toc`。样本不能代表所有固定版式、复杂 KF8 结构或 HUFF 压缩书籍。

### OIDC 首次登录

使用临时 0031 数据库与回环模拟身份提供方。两个独立预认证上下文同时通过真实 HTTP 回调，得到同一个管理员的两个有效会话。定向 Go 测试覆盖错误签名、Issuer、audience、Subject、过期、重放、会话写入失败回滚、禁止绕过 setup、密码登录保留、会话撤销与并发补设。没有使用外部提供方账号或生产凭据。

Chromium 使用生产前端构建和本地模拟服务。已验证提供方不可用、取消、错误身份、重放、首次成功后返回原页面、会话重开和离线入口、OIDC 关闭与恢复、双标签补设冲突、密码回退，以及按原安装令牌完成初始化后再启用 OIDC。开关变化后，旧页面可重新识别登录方式。另有 34 项认证单测、前端类型检查、定向 lint 和构建通过，安装令牌与开发免认证另用模拟响应验证兼容性。

在项目根目录执行以下命令复验。浏览器脚本使用已构建的 `web/dist`、本机 Chromium 与临时服务，需要先在 `web` 目录执行 `pnpm build`。

```bash
(
  set -eu
  work=$(mktemp -d)
  trap 'rm -f "$work/iread" && rmdir "$work"' EXIT
  (cd server && go test -count=1 ./internal/httpapi ./internal/store ./internal/config ./internal/auth -run 'OIDC|Auth|Admin|Session|Setup|Login')
  (cd server && go build -o "$work/iread" ./cmd/iread)
  IREAD_OIDC_TEST_BINARY="$work/iread" IREAD_OIDC_TEST_WEB_DIR="$PWD/web/dist" node web/tests/auth-oidc.e2e.mjs
)
```

### 头像与账号菜单

隔离 Go 服务验证模拟提供方的签名资料及公开 PNG。通过真实 HTTP 检查同源头像重编码、禁止缓存、匿名拒绝、重启回退和退出失效。错误身份、其他来源、同源其他账号、附带查询、跳转、错误格式及超限图片均未取得头像。测试未使用真实身份提供方账号。

Chromium 使用签名模拟身份验收 32px 顶栏头像、损坏回退、账号菜单键盘回焦、退出清理、登录方式未知与重登提示。320 至 1440 像素视口验证抽屉和桌面导航切换、上传与 PDF 沉浸阅读。另以 54 本原创 EPUB 检查 1440 与 390 像素下的书架分组及管理。安装模式为模拟环境。36 项认证单测、类型检查、定向 lint、模板校验及构建通过。

### 前端构建

该次 Web 构建通过 lint、样式检查、TypeScript 和 48 个文件共 451 例单元测试，生产构建无警告。冻结入口 `index-CngAUxQS.js` 为 417.97 kB，gzip 后 122.35 kB。拆出的 React 运行时 `react-runtime-C1iE8mnY.js` 为 218.75 kB，PDF 入口 `pdf-BKxJylRG.js` 为 72.07 kB，PDF 核心 `pdf-core-Cw6Oi7cx.js` 为 499.35 kB。与下文长读基线相比，PDF 核心及 Worker 保持不变。阅读页新增渲染窗口、取消计数、就绪耗时和命中率观测。长读耗时仅对应当时的入口。

冻结入口复验 `reader-offline-assets`，首次安装和仅下载 EPUB、CBZ、CBR 时 PDF 组件请求均为 0。主动下载 PDF 后按需缓存 194 项资源。四种格式均可离线冷开。

同一冻结入口以 `IREAD_PDF_SOAK_MINUTES=0` 单独执行 300 MB 短测。冷开 547 ms，24 次请求共 1,549,056 字节。首次跳第 500 和 1500 页分别为 126、164 ms。10 → 500 → 20 页分别耗时 114、44、103 ms。六次快速跳转后最终进入第 830 页耗时 105 ms。累计 161 个 Range 响应，11,117,312 字节，均为 206，无重复、失败和网络中止。诊断记录了 37 次渲染取消。重开第 830 页耗时 456 ms，新增 11 个请求、786,432 字节，资源调度命中 16 次（57%）。短测与下文长读结束位置不同，不能直接比较热启动耗时。

### 移动视口兼容性

独立预验使用 Playwright 1.65.0、390 × 844 触控视口和隔离回环生产服务。Firefox 159.0 在 0027 基线通过。WebKit 27.2 启用移动模式，0027 基线无法向 IndexedDB 写入 Blob/File，切换为 ArrayBuffer 后在 `index-BNPw4BuT.js` 通过。

两者均实测登录、选择并上传 PDF、显示已保存、EPUB 正文、PDF 翻至第 2 页、无水平溢出、主动下载、更新确认和断网新页恢复到第 2 页。更新通过修改临时构建里的 Service Worker 注释触发，未模拟跨版本历史迁移。WebKit 测试脚本额外读取认证状态时，首次上传返回 403 并自动恢复。去掉额外请求、切书前等待网络空闲后未再出现 403 或页面错误。这些结果仅覆盖浏览器模拟环境。

正式定向脚本 `mobile-pwa.e2e.mjs` 在 Chromium 153.0.8010.12、Firefox 159.0 和 WebKit 27.2 的触控视口通过。以临时注册的 Service Worker 路径模拟待激活更新，手动确认后切换标签。页面 Fetch 注入一次 503，重试后下载并断网新开标签，恢复到第 2 页。未验证系统级安装或后台进程回收。

### 阅读工具、离线副本与设备

- Chromium 桌面验证 5 页 PDF。普通双页按 1+2、3+4、5 显示，封面单独模式按 1、2+3、4+5 显示。返回 2+3 并重开后保留布局。默认未打开诊断面板。另验证 PDF 文字选段保存并在重开后显示 SVG 高亮，以及 EPUB 文字高亮保存。
- Chromium 390 × 844 下验证条漫零页距。以第二页原图高度 40% 处为参照，裁边后重开、关闭裁边、离线再开时的偏移误差均小于 3 像素。
- 验证书签键盘回焦、改名、批量分类与删除、检索导出和 409 回滚。核对 JSON 标签和原件定位页码。离线 EPUB 章节可单独记笔记或收藏。待同步时禁用清理，联网后同步并分别处理采用本机或服务器的冲突。
- 下载预算设为 1 MiB 时拒绝超额样本，调至 2 MiB 后成功，调低后保留已有副本。保持资源数不变并改变长度，检查能识别异常。取消、修复和清理后服务器原件保留。
- 模拟 KOReader 通过真实服务进行双向页码交换、409 重新比较、TXT 不映射与撤销。Kobo 同步端点完成授权、初始化与撤销。目录重扫识别未变文件。

Chromium 对上述 Calibre 样本验证上传、筛选、原件下载逐字节对比、跨章图文、末章重开和离线恢复。自制 MOBI 保护标记触发 422 拒绝。MOBI、AZW3、FB2、FB2.ZIP 从阅读页导航到 `foliate-view` 首个正文文档出现分别为 450、172、149、173 ms。同一浏览器内测试，验证 API 已先访问资源，不作为冷启动基准。

### 复现可重排原件测试

在项目根目录，先准备 Node、ImageMagick 的 `convert` 和 Calibre 的 `ebook-convert`。脚本仅生成原创样本，输出临时目录位置。服务端回归在隔离 Go 测试实例运行。浏览器回归需要另行提供只供测试的 iRead 回环实例。下文的 `test_origin` 指向使用独立端口和临时空卷的 `http://127.0.0.1` 来源，不使用 8080 或 8081。生产模式下设置该临时实例的 `IREAD_E2E_SETUP_TOKEN` 和测试专用的 `IREAD_E2E_PASSWORD`，测试会初始化管理员并上传样本。

```bash
IREAD_NATIVE_FIXTURES="$(node web/tests/native-books-fixtures.mjs)"
export IREAD_NATIVE_FIXTURES
(cd server && go test -count=1 ./internal/httpapi -run '^TestNativeCalibreSamples$' -v)
IREAD_NATIVE_E2E_URL="$test_origin" node web/tests/native-books.e2e.mjs
(cd server && GOMAXPROCS=1 IREAD_NATIVE_LOAD=1 go test -count=1 ./internal/httpapi -run '^TestNativeBookFirstWindow$' -v)
```

生成器版本、压缩方式和时间信息会影响字节数。大样本测试另行在内存中生成各 100 节、每节 600 段的中文图书，核对首章和末章。下表为一次单核 Go HTTP 测试，在已上传且完成索引后，记录清单与第一次章节请求合计耗时、响应体和 Go 堆分配变化。未计入上传、浏览器渲染或网络链路时间。堆变化取两次 HeapAlloc 之差，不能代表峰值、常驻内存或长期泄漏。

| 原件 | 原件字节 | 清单字节 | 首章字节 | 耗时 | 堆增量字节 |
| --- | ---: | ---: | ---: | ---: | ---: |
| FB2 | 8,584,932 | 46,583 | 85,914 | 155 ms | 21,137,216 |
| 未压缩 MOBI | 8,598,854 | 46,583 | 85,914 | 62 ms | 59,977,920 |

### Calibre 大样本验证

原始 HTML 为 13,794,849 字节，共 128 章，每章 220 段正文。对四份输出分别经过上传、索引、逐节读取和原件下载，验证 384 个中文标记的顺序、插图和原件字节。长章会再切成多个可读节。下表记录上传索引完成后，请求清单与第一个含正文标记的节，未计后续图片和其他章节。使用 Go 进程内的真实 HTTP 处理链，响应体不含网络协议开销。每种样本各测一次，`GOMAXPROCS=1`，Go 内存软限制 512 MiB。

| 格式 | 原件字节 | 可读节数 | 清单字节 | 首节字节 | 合计耗时 | Go 堆增量字节 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MOBI | 8,682,442 | 257 | 120,025 | 98,845 | 138 ms | 88,395,696 |
| AZW3 | 8,906,938 | 257 | 120,234 | 98,849 | 130 ms | 98,583,568 |
| FB2 | 13,812,388 | 256 | 119,764 | 98,849 | 202 ms | 43,977,704 |
| FB2.ZIP | 3,863,225 | 256 | 119,764 | 98,849 | 242 ms | 48,382,296 |

服务器解析整个原件，浏览器按节读取。上表的堆增量为首次请求前执行垃圾回收后与首节返回时的 HeapAlloc 差值，不代表峰值。不能按此估算多用户并发或接近上限的文件开销。

<details>
<summary>复现 128 章 Calibre 大样本</summary>

在项目根目录准备 Python 3、ImageMagick、Calibre 9.2.1。转换只使用下方的原创文本与合成图片。实测使用断网的 1 CPU、1 GiB 临时容器，临时文件系统最多 384 MiB。生成目录独立于小样本，完成后检查并移除该临时目录。

```bash
large_dir="$(mktemp -d)"
(
  set -e
  cd "$large_dir"
  convert -size 320x240 'gradient:#008874-#ffd348' color.jpg
  python3 - <<'PY'
from random import Random
rng = Random(906)
marks = "蓝绿红黑橙紫金银白黄亮暗东西南北甲乙丙丁戊己庚辛壬癸零一二三四五六七八九"
with open("original.html", "w", encoding="utf-8") as out:
    print('<!doctype html><html lang="zh"><head><title>松果码头日志</title><meta charset="utf-8"></head><body>', file=out)
    for c in range(1, 129):
        print(f'<h1>岛屿{c} 号</h1><p>起航{c} 号北岸码头亮起青灯。Café 与風。</p><img alt="色谱" src="color.jpg"/>', file=out)
        for i in range(220):
            signals = "".join(rng.choices(marks, k=128))
            print(f"<p>航行编号{c:02}-{i:04}。石阶上流水潺潺，船队经过港口，灯塔记录下信号序列。{signals}</p>", file=out)
        print(f"<p>抵达{c} 号。</p>", file=out)
    print("</body></html>", file=out)
PY
  for ext in mobi azw3 fb2; do
    extra=()
    if [ "$ext" = fb2 ]; then extra=(--sectionize toc); fi
    ebook-convert original.html "sample.$ext" "${extra[@]}" \
      --chapter '//h:h1' --level1-toc '//h:h1' --cover color.jpg \
      --input-encoding utf-8 --authors 松果实验室
  done
  python3 -m zipfile -c sample.fb2.zip sample.fb2
)
(cd server && GOMAXPROCS=1 GOMEMLIMIT=512MiB IREAD_NATIVE_LARGE=1 IREAD_NATIVE_FIXTURES="$large_dir" \
  go test -count=1 ./internal/httpapi -run '^TestNativeCalibreSamples$' -v)
```

</details>

格式依据包括 [MobileRead 容器说明](https://wiki.mobileread.com/wiki/MOBI) 和 [Foliate 的 MOBI/KF8 解析器](https://github.com/johnfactotum/foliate-js/blob/main/mobi.js)。KOReader 页码依据[同步插件实现](https://github.com/koreader/koreader/blob/master/plugins/kosync.koplugin/main.lua)。Kobo 子集依据可公开核对的[兼容端点](https://github.com/janeczku/calibre-web/blob/master/cps/kobo.py)、[增量令牌处理](https://github.com/janeczku/calibre-web/blob/master/cps/services/SyncToken.py)和[设备端配置说明](https://komga.org/docs/guides/kobo/)。这些资料无法保证所有原厂固件兼容。

## 本地候选镜像

### 0031 最终验证

工作区以 `VERSION=0.1.0` 构建的本地镜像 ID 为 `sha256:20dbb87746fdaf4a4c5cf535fb0da70d6959effeff063c886b6b6ac505809135`，前端入口为 `index-CngAUxQS.js`。仅为隔离验证构建，未推送到注册表。仓库冒烟脚本验证了 Docker 健康状态、版本、`10001:10001` 运行身份和 Foliate 许可。

- 两档 Compose 均在隔离回环端口和临时卷运行，移除所有 Linux capabilities 并禁止提权。默认档为 2 CPU、2 GiB、512 PID，恢复档为 1.5 CPU、1536 MiB、320 PID。两档 Writer 探测为 available，本版未重复执行文档转换。
- 默认档从 0015 合成库迁移至 0031，保留 TXT 原件字节和 102 条带备注记录。Chromium 对 Calibre 四种小样本完成上传、筛选、原件一致性、跨章图文、末章重开和离线恢复。MOBI、AZW3、FB2 和 FB2.ZIP 首个正文文档出现分别为 463、132、146、141 ms。带保护标记的 MOBI 返回 422，页面提示拒绝。
- 新增 KOReader 授权后执行备份、校验和隔离恢复，检查五份原件，缺失及损坏均为零。备份库与恢复库均通过 SQLite 快速检查及外键检查，登录会话和设备记录均为零。
- 恢复档重新启动恢复副本，五份下载原件逐字节一致。逐本重新索引四种可重排样本，按上述格式顺序得到 9、9、8、8 个可读节。

### 0027 历史镜像

当时以 `VERSION=0.1.0` 构建，镜像 ID 为 `sha256:1bad7230fcfffe998ca5e20fb441b60b832a5002f01493053e08174b5526cdbc`。此 ID 仅标识本地冻结构建。未发布到注册表，不能用同名旧版标签代替。仓库冒烟脚本通过健康、版本、运行 UID 和 Foliate 许可检查。

| 实际 Compose 限制 | 验证场景 | 结果 |
| --- | --- | --- |
| 2 CPU、2 GiB、512 PID | 隔离卷升级，上传 DOC、DOCX、RTF、ODT | 预览分别为 5、5、5、4 页 |
| 1.5 CPU、1536 MiB、320 PID | 隔离恢复副本，空缓存，逐本重建 | 四份预览首次返回 409，重建后页数和内容与备份前一致 |

两档均在独立动态回环端口运行，使用 `cap_drop: ALL`、`no-new-privileges` 和四个 tmpfs。实际验证登录、健康、Writer 可用性、中文内容、预览摘要和大小、HTTP 206 以及原件一致性。仅测试上述样本，资源上限不代表任意大小文件都能完成转换。

- 从 0015 迁移至 0027，保留 102 条旧书摘的序号、旧外部封面两种尺寸 JPEG 和五份原件的 SHA-256。
- 五本书完成在线备份、校验和隔离恢复。孤立、缺失、损坏均为零，SQLite 快速检查与外键检查通过。原库保留会话和设备，备份及恢复副本均已清除。副本登录后核对动态书架与封面。

## 0027 基线的检查范围

- 0027 基线的 `go test -count=1 ./...` 和 `go vet ./...` 通过，包含 18 个有测试的包。覆盖备份迁移连续性及旧版外部封面保留。
- Go 定向测试覆盖默认关闭元数据匹配、允许自动查询的格式白名单、跨类型书摘顺序、字面搜索、旧游标转换、分页中删除游标记录、旧库迁移和外键级联、文档位置修订冲突与重试、目录导入和重复识别。测试使用隔离数据。
- 目录导入覆盖失败重试和重启后内容去重。备份在隔离文件夹创建、校验、恢复并重新开库，测试损坏副本被拒绝。隐私测试使用本地模拟上游。设备测试读取 OPDS 目录与原件，验证浏览器与设备认证分离、私密书过滤、撤销和会话失效。
- 定向 Chromium 覆盖四格式书包离线冷启、TXT 跨端进度冲突、万本模拟书库、真实 CBZ/CBR 与复用图片的 3000 页模拟漫画，以及任务、设备会话、隐私、备份管理。模拟数量验证节点窗口和交互，不能替代同规模真实文件集的系统负载测试。
- 批量 API 覆盖事务回滚、标签、系列排序及回收恢复。全文索引覆盖 TXT、Markdown、EPUB、PDF 和四种 Writer 格式。Chromium 验证 50+3 条翻页、万行 TXT 第 9600 行、EPUB 第 3 章和 1500 页 PDF 第 1478 页定位。页面字典集中的 PDF 样本大小为 12,774,033 字节，6 次 206 传输 387,729 字节。页面字典和内容交错时，远跳可能读取全部分块。
- Linux amd64 主机验证 Writer 隔离下的四格式转换，子进程无法读写工作区外测试文件或创建 IPv4、IPv6 套接字。KOReader 使用模拟协议请求，Kobo 使用单书表单请求，思源使用回环模拟服务器，未连接真实设备或外部笔记服务。恢复测试验证 KOReader 进度随设备撤销，思源需重新授权。
- Chromium 断网 EPUB 书签与笔记恢复、冲突选择、书摘检索及 Markdown 导出通过。另一个 118,095,845 字节的 1500 页合成 PDF 首画第 329 页，冷开 14 次 206 传输 917,477 字节，暖开没有 PDF GET。该样本与历史同体积样本布局不同。
- API 使用 31,956,027 字节 RAR4 样本，复用两张图片生成 3000 个实体条目。按 2990、1、2801、3000、2 页远跳，核对原件字节。万条合成章节笔记按关键词查询 100 页，检查顺序与数量。Chromium 对 100 本真实单页 CBZ 系列批量下载，用时 3087 毫秒，断网抽验第 1、50、100 本。
- KOReader 在测试客户端上报后由浏览器比对并撤销，Kobo 配送码通过无会话浏览器表单领取真实 TXT，二次请求返回 403。思源授权与撤销使用回环模拟服务。Obsidian 选择器使用模拟返回，实际写入浏览器私有文件系统，未验证本地应用。
- 进度重置 API 测试覆盖手动与自然完成、回放旧变更、标为未读后保留历史和撤销。百万行 TXT 通过头、中、尾重复窗口读取。浏览器验证标签与动态书架、整理数据预览和导入、万条模拟书摘全量导出和失效重搜。
- 0027 隔离 HTTP 测试验证私网封面拒绝跨端口、重定向和停用来源，外部封面在缓存清理、旧缓存升级后重新索引和独立备份恢复中保留。Chromium 回环目录验证两本书批量补全跳过私密书、请求前字段预览、封面预览的同源请求、应用和活动记录。
- Chromium 验证 PDF 重置、撤销、标记未读、预计剩余时间、跨端冲突、修复遇 503 后保留旧包再重试。5000 页 PDF 的任务取消后从界面重试成功。3000 页漫画退出后图像和画布节点清零，强制 GC 后 JS 堆下降，未测常驻内存。
- 前端 0027 回归通过 lint、样式检查、类型检查、tsc 构建、45 个文件共 439 个单元测试和生产构建。构建保留大于 500 kB 的分块提示和 PWA 插件 inlineDynamicImports 弃用警告。
- 0027 定向 Chromium 用例 reader-offline-assets、reading-reset、offline-edits、metadata-privacy、task-retry 和 library-management 通过。弱网取样为至少 5 次 PUT 延迟 500 ms，另覆盖 503 重试及离线恢复，未模拟持续带宽限制、丢包或真实移动网络。
- keyboard-recovery 在 360 × 800 的 Chromium 验证键盘操作。Tab 和 Enter 触发书摘 503 后的重试，验证空书摘和无匹配提示。空格触发任务 503 后的重试，核对完成记录及失败筛选空态。方向键、Shift+Tab 和 Esc 关闭后焦点恢复，未发送查询。PDF 下载阻塞时键盘取消，重开无残包并可重新下载。书摘、任务、详情和已下载页面均无横向溢出。未使用实体屏幕阅读器，也未逐路由审计无障碍。
- 浏览器业务测试使用隔离实例。实体 iPhone Safari 和主屏幕 PWA、Android 实机、arm64 主机及实体阅读器仍缺验证。

## 历史版本的验证记录

- 隔离 Chromium 验证过 EPUB、PDF、CBZ、CBR 的真实阅读，以及 TXT、Markdown、DOC、DOCX、RTF、ODT 的在线预览和原件下载。Office 验证包括中文、带版本的 PDF Range、失败重试和缓存重建。
- 目录范围通过十种格式样本，覆盖 PDF 原生目录和远页、EPUB 同章文字与图像定位、漫画逐页和错误恢复、TXT 原文行及 Markdown 的标题、表格、代码。
- 四种正式阅读格式已做受信来源的冷启动离线验证。按书和原件版本授权，明确的未认证响应和退出会撤销旧的本机授权。
- 版本 0.1.0 的隔离生产镜像通过 Firefox TLS 首次设置、登录、CSRF 拒绝和重启续用。旧 SQLite 0014 至 0015 已使用经校验的冷备验证数据、索引、外键、原件 SHA-256 和从新冷备恢复后的重新登录。OIDC 验证使用模拟身份提供方，正常部署可按实际提供方复验。
- 大 PDF 有 139,828,197 字节样本的 Range 与缓存测量，以及 1544 页、41,353,405 字节样本的连续滚动和远页测量。指标只适用于对应样本、机器和网络条件。
- 全格式按需加载在隔离 Chromium 验证了 EPUB 远章、漫画远页、PDF 远页以及文本远行的实际内容。118,095,845 字节的 PDF 首画在第 329 页。冷开 366 个 `206` 响应传输 23,986,149 字节，暖开 175 个传输 11,468,800 字节，两次均只请求必要结构和页面片段。四种 Office 格式同版本暖开均恢复第 32 页，正文传输为零。
- EPUB 桌面首拖、重开首拖及移动独立显示模式的深色选区通过实际浏览器操作。保存高亮后清除选区、调整视图或重开均可见，撤销高亮仍保留书摘。本轮移动测试使用 Chromium 模拟独立显示，实体 iPhone 尚未验证。

## 阅读性能诊断

阅读器地址可临时附加 `?diagnostics=1`，已有其他参数时用 `&diagnostics=1`。诊断默认隐藏，每秒刷新。资源调度命中率按命中数占命中与完成数之和计算。PDF 另显示分段下载字节、跳页画布就绪耗时、画布数量和渲染窗口。内存缓存和渲染缓存仅表示阅读器内部计数，不含浏览器其他内存。关闭面板即可停止刷新，移除地址参数后重开不会显示。

### 1000 本书库

在最终入口 `index-CngAUxQS.js` 和 0031 隔离生产实例中，使用 Chromium 153.0.8010.12、1360 × 850，禁用 Service Worker。单个账号串行上传 1000 个不同的小型合成 TXT，耗时 6544 ms，均已就绪。从进入书库到首张书卡可见为 285 ms，首批 48 本。每隔 100 ms 滚动到底，21 次分页请求共计 2354 ms，收到 1000 个无重复 ID。按书名 `QaLibrary0511` 搜索唯一命中。

| 视图 | 中点挂载 | 末端挂载 | 中点至末端 | 打开末书详情并返回 |
| --- | ---: | ---: | ---: | --- |
| 网格 | 72 | 70 | 121 ms | 恢复锚点，回收后 JS 堆 13,105,804 字节 |
| 列表 | 17 | 17 | 63 ms | 恢复锚点，回收后 JS 堆 8,948,928 字节 |

### 100 MB PDF 远跳和连续滚动

最终入口 `index-CngAUxQS.js`、0031 隔离生产实例、Chromium 153.0.8010.12、1440 × 900，禁用 Service Worker。样本为 100,000,000 字节、1500 页、页面字典集中的合成 PDF。首画 783 ms，空闲时累计 12 个 206 响应共 778,496 字节。跳末页耗时 228 ms，累计 20 个 206 响应共 1,302,784 字节。

连续布局从 10 → 500 → 20 页时延迟一个旧 Range 1800 ms，第 20 页画布在 63 ms 后可见，2600 ms 后旧响应未覆盖。连续滚动 500 次，最后 75 次反向，终点第 243 页蓝色图块可见。挂载峰值为 14 个页面节点和 14 个画布。累计 318 个 206 响应共 20,832,512 字节，无重复、失败或取消。退出后无挂载画布，强制回收后 JS 堆为 12,185,444 字节。

### 300 MB PDF 连续阅读

2026 年 12 月 29 日，Chromium 153.0.8010.12，以 1440 × 900 视口连接隔离回环生产服务，禁用 Service Worker。前端冻结资源为 `index-BNPw4BuT.js` 和 `pdf-core-Cw6Oi7cx.js`。样本及重现步骤见下节。测试期间同机运行过单核 Calibre 样本生成与定向 Go 回归，未并行执行其他重型验证。

| 场景 | 时间与响应 |
| --- | --- |
| 冷开第 1 页 | 976 ms，23 个 206 响应，1,549,056 字节 |
| 跳转至第 500、1500 页 | 分别为 163 ms、226 ms |
| 第 830 页至第 1190 页 | 北京时间 16:19:56 至 16:49:56，实测 1,800,001 ms，360 次翻页，P95 为 58 ms。新增 1069 个 206 响应，71,237,632 字节 |
| 全程含远跳和快跳 | 1236 个 206 响应，82,944,768 字节，无重复 Range、失败或取消。资源调度命中 364 次 |
| 保存、退出、暖开 | 服务器保留第 1190 页，暖开显示该页耗时 713 ms，未新增 PDF 请求 |

长读结束时，阅读器缓存记录 48 个画布、21,600,000 像素，页面实际挂载 1 个画布，退出后为 0。CDP 的 JS 堆从 10,005,376 字节开始，采样最大 16,829,364，结束回收后 12,673,736，退出回收后 11,163,164。后备存储采样最大 36,051,953 字节，退出后 2,017,380 字节。不能据此推算进程常驻内存或排除更长时间的泄漏。本例快跳未触发网络取消，文件结构、设备及缓存条件会影响实际流量和时延。

另在新隔离实例的 300 MB 样本中跳向第 1234 页，延迟 Range 请求 2 秒。确认请求在途后退出阅读器，130 ms 离开阅读页。观察到 1 次 Fetch 取消及网络 ERR_ABORTED，延迟请求无完成记录，退出后无在途请求或挂载画布。

## 定向复验

以下命令在 `web` 目录执行。浏览器需要安装 Playwright 对应引擎。下表三个场景通过 `IREAD_BROWSER` 选择 `chromium`、`firefox` 或 `webkit`，默认 Chromium。每种场景单独使用上述隔离实例及独立临时数据。移动用例需要包含 Service Worker 的生产构建。

| 复验场景 | 运行命令 |
| --- | --- |
| 阅读工具 | `IREAD_TOOLS_E2E_URL="$test_origin" node tests/reader-tools.e2e.mjs` |
| 本机下载预算与清理 | `IREAD_BUDGET_E2E_URL="$test_origin" node tests/offline-budget.e2e.mjs` |
| 移动视口与离线启动 | `IREAD_MOBILE_E2E_URL="$test_origin" node tests/mobile-pwa.e2e.mjs` |

300 MB 长读采用 Chromium 专用 CDP 脚本。请使用独立的回环实例，准备足够的临时磁盘和内存用于生成与上传样本。

```bash
IREAD_PDF_BENCH_URL="$test_origin" IREAD_PDF_SOAK_MINUTES=30 node tests/pdf-soak.e2e.mjs
```

此脚本上传 300,000,000 字节的合成 PDF，1500 页，页面字典集中。视口 1440 × 900，禁用 Service Worker 以观察阅读器缓存。先远跳并访问末页，模拟 140 ms 延迟、每秒 2,000,000 字节下行及 90 ms 间隔的连续跳页，再恢复正常链路，从第 830 页起每 5 秒翻一页。长读结束后检查保存、退出和热启动。流量按 PDF 响应的 Content-Length 累加，包含响应后取消的部分，不计请求头、页面及其他资源。峰值为采样最大值，并非全程连续记录。

Office 用例额外依赖本机 `soffice` 生成合成文件。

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

实体 iPhone Safari、主屏幕 PWA、Android Chrome 的安装、旋转、后台恢复和更新尚无整套证据。浏览器窄视口与安全区模拟用于复验布局。300 MB PDF 连续阅读覆盖 30 分钟的单一合成样本。千本书库走真实接口，但只使用小型 TXT，万本书库使用模拟响应。未测 3000 本混合格式的真实书库。设备限制和可选功能保留在 OpenSpec 账本，正式发布状态以对应镜像和工作流为准。
