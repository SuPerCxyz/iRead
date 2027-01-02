# iRead 页面与交互设计

> 状态注记（2026-11-10）：阶段1–8代码已实现，当前验收以根 README 与 tasks.md 为准；以下保留设计基线。

## 2026-11-10 阅读器修订

本轮已授权代码实施与隔离浏览器验证，原“本轮只文档”仅属于设计阶段。默认官方皮肤不变；阅读面板编辑即时预览、默认本书自动保存，本机草稿持久化后串行CAS。面板底部提供“设为全局默认”和“恢复本书默认”。同步出现写入失败时，在提示旁提供“重新同步”。本书自动保存成功后，仍可将本次改动显式设为全局。PDF搜索提供命中身份、当前/总数、前后/Enter/Shift+Enter与滚入可见区，关闭/换词取消旧任务。正文真实iframe内键盘/轻触须与链接、输入、选区和滚动协调，不放宽书内脚本权限。对应验收见tasks阶段8。

当前实现的阅读Slider在reader私有适配器通过官方Root ref与layout effect给实际单Thumb绑定已有label，首渲染/StrictMode重挂/值变化均保持可访问名；不修改官方Slider、模板清单、视觉class或守卫。短视口设置以单ScrollArea容纳字段和操作，内容在滚动轨道一侧预留间距，自动保存状态在滚动区外可见；面板关闭由官方CloseAutoFocus生命周期恢复触发点，搜索快捷键不抢输入。

## 1. 已确认范围与模板基线

用户已确认方案1：**沿用 sidebar-07 和 shadcn 官方组件样式，替换为 iRead 业务内容，保留原文动态阅读设置。**“页面内容严格使用模板内容，不要自定义样式”约束开发者的默认视觉基线，不禁止用户通过已定义设置调整自己的界面/阅读偏好。（历史设计阶段约束）当时只写设计文档，不生成代码、CSS、依赖、服务、预览或截图；当前阶段1–8代码已实现，视觉/浏览器验收以根 README 与 tasks 为准，该句不再限制当前实现。

已通过GitHub只读接口核验官方仓库`shadcn-ui/ui`的commit **`8ab27715521cbd4f87ae6886cd989cbb678f6de7`**（提交时间2026-11-08T08:14:55Z）。以下来源均固定该commit，未将模板代码复制到本项目：

| 作用 | 固定来源与已核验事实 |
|---|---|
| 来源说明 | [registry/README.md](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/README.md)，blob `962b2582bb502171c9a8c83bb9ab59473cb22c26`：new-york-v4是直接编写并提交的官方源，不是nova等生成组合 |
| 外壳 | [sidebar-07/page.tsx](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/blocks/sidebar-07/page.tsx)，blob `c388c63ee469b4259f97bbd3f9324e63004f7b14`；SidebarProvider/AppSidebar/SidebarInset、Breadcrumb头栏和内容区域 |
| 侧栏业务替换 | [app-sidebar.tsx](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/blocks/sidebar-07/components/app-sidebar.tsx)，blob `165e79eb23450f8b00f5fbbdec04f31ade3d0fe2`；实际为Sidebar collapsible=icon，未额外指定inset variant |
| 组件样式 | [new-york-v4/ui](https://github.com/shadcn-ui/ui/tree/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/ui)：只用同registry的默认组件/既有variant，不混base-nova、aria或docs站皮肤 |
| 真实主题 | [registry.ts](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/registry.ts)引用`_legacy-themes.ts`，后者引用[baseColorsV4](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/_legacy-base-colors.ts#L758)；neutral、stone、zinc、slate是同源主题数据，不用文件前段旧HSL baseColors混配 |
| 移动/抽屉 | [sidebar.tsx](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/ui/sidebar.tsx)、[use-mobile.ts](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/hooks/use-mobile.ts)、[sheet.tsx](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/ui/sheet.tsx)、[drawer.tsx](https://github.com/shadcn-ui/ui/blob/8ab27715521cbd4f87ae6886cd989cbb678f6de7/apps/v4/registry/new-york-v4/ui/drawer.tsx)；Sheet基于Radix Dialog，Drawer基于Vaul，可拖动手机底部面板使用后者，不能假称Sheet本身具备拖动 |

未来实施先按该commit获取确切文件/registry依赖，在实施记录列文件blob或内容hash；确认组件依赖版本与Tailwind v4兼容并锁定。默认token采用同源`baseColorsV4.neutral.light/dark`，字体/字号/间距/圆角/阴影/层级沿用这些源文件及其依赖默认值，不能自选品牌蓝/暖色或另设字体。sidebar源有宽度和移动断点，集中样式时只能搬迁等价值，不改数值；源码本身的常量不能继续散落在iRead组件里。

官方手动安装页当前示例可能选择base-nova，故不能把其整套preset当new-york-v4默认。字体若源组件未声明，继承其Tailwind/浏览器默认系统栈，不添加外链字体；正文出版社字体是独立格式能力。未在文档抄录全部数值的token由未来实施从本节固定源导出，不能从“latest”或设计经验补值。

## 2. 允许替换、默认样式与唯一文件

允许替换模板演示文本、路由、图标语义和业务数据，将页面组合成阅读器；保留官方组件层级/variant/状态外观。禁止保留无关Team/Projects/Billing/Upgrade能力，禁止假头像、演示书籍、编造统计、品牌渐变或另造组件皮肤。官方内容占位区域改为以下真实业务区域；它不是必须保留的统计仪表盘。

未来唯一实际样式文件为`web/src/styles/iread.css`：等价集中官方tokens、组件样式、既有布局/状态规则及产品必需的响应式/安全区定位，不能在业务组件散布utility、任意值或设计字面量，不能借归并改变模板外观。组件只引用语义class/data状态；官方utility可作为迁移输入，需保持选择器、variant、状态优先级和计算结果等价，不因禁分散而重画组件。

| 语义来源 | 官方token/规则 | iRead使用位置 |
|---|---|---|
| 页面/正文外壳 | `--background`、`--foreground` | 应用背景/文本，默认不额外染色 |
| 内容/浮层 | `--card*`、`--popover*` | 真正需要Card的继续阅读/详情、Dialog/Select/Sheet |
| 操作/弱反馈 | `--primary*`、`--secondary*`、`--muted*`、`--accent*`、`--destructive` | 官方Button/Badge/Alert、选中/错误状态；不把accent任意理解为自选蓝 |
| 边界/焦点 | `--border`、`--input`、`--ring` | 输入/分隔/键盘焦点，不能移除focus样式 |
| 侧栏 | `--sidebar*`及固定桌面宽度 | 桌面固定导航、窄屏抽屉与书架子组折叠 |
| 圆角/字号/间距/阴影 | `baseColorsV4[theme].light.radius`及该theme的dark继承规则、固定组件class/Tailwind默认依赖；不存在可直接读的根属性baseColorsV4.radius | 从源导出，不建立另一张自选尺寸表 |
| 正文桥接 | `--reader-bg/text/link/selection`等语义别名 | 默认引用已选官方theme，用户调整后引用受控偏好；不复制颜色常量 |

主题切换只选固定源主题映射；用户动态偏好通过一个受控适配器验证枚举、单位、范围、颜色对比度后更新白名单CSS自定义属性/data状态。测量几何只来自视口/内容Rect/分页结果，不作为塞入任意设计常量的后门。导航开合统一通过 useAppDrawer 判断，其余业务复用既有移动状态，不再复制断点。原生media条件不能直接读CSS变量，条件值在唯一文件按基线一次维护。

EPUB出版方CSS在隔离内容环境使用，PDF.js必要文字/注释层样式按官方锁定依赖引入；这两类第三方内容样式在唯一入口声明来源并限定边界，不作为应用自定义皮肤的豁免。字体/图片/资源必须通过contracts的索引、安全与会话边界。

## 3. 全局外壳、路由与响应式

| 区域 | 官方组件与iRead内容 | 行为 |
|---|---|---|
| SidebarHeader | SidebarMenuButton、品牌图标与 `iRead` 文字 | 回首页。品牌图标为 32px，窄屏抽屉提供关闭按钮。 |
| SidebarContent | SidebarGroup/Menu/Button | 主页`/`、书库`/library`、书摘`/excerpts`、设置`/settings`；当前项aria-current；最近阅读只显示真实记录；书架、智能书架、系列可折叠 |
| 顶栏账号菜单 | Button、DropdownMenu | 上传右侧的 32px 圆形头像，缺图用首字符。宽约 176px 的菜单不重复头像，展示用户名、登录方式、账号设置和退出登录。开发免认证不提供退出。 |
| 子页顶栏与面包屑 | 共享返回箭头、窄屏菜单按钮、Breadcrumb | 首页/书库/书名/书摘/设置层级；已下载、整理、正文搜索与元数据来源提供顶栏返回；搜索Input跳书库q参数，上传Button打开真实上传Dialog/Drawer |
| 移动和独立窗口底栏 | nav语义+同源SidebarMenuButton/asChild路由链接 | 主页/书库/书摘/设置；选中态复用官方样式，不假用Tabs角色代替页面导航 |
| 主区 | SidebarInset中的业务内容区域 | 仅用官方组件组合；首页、书库、书摘、详情和设置共享页面边距、内容外缘、移动底栏留白；阅读路由另见第8节，不留常驻外层栏 |

电脑普通网页侧栏宽屏固定显示，1280px 起宽 240px，1024 至 1279px 宽 216px。电脑网页 1024px 以下使用 Sheet 抽屉。手机和平板浏览器横竖屏、所有独立安装窗口均仅用底栏，书库保留书架管理和系列入口，上传与阅读设置优先使用底部 Drawer。书库的搜索与筛选在窄屏共用一个入口，次要操作可从菜单展开。长标题截断或换行时提供可访问全名，书架列数按第 10 节的密度规则自适应。

内容面板和分组卡片采用无外框、无内侧高光线的主题底色和轻柔浅影，嵌套层不叠加阴影。主底栏在移动浏览器浅色不透明度 64%、深色 68%，已安装 PWA 浅色 50%、深色 54%，顶线 8%，模糊 20px，覆盖原底部安全区；减少透明度、强制颜色或不支持模糊时回退实色。

所有页面使用动态视口和safe-area-inset；普通业务底栏不盖住内容或焦点，桌面阅读工具栏占布局，手机阅读工具栏按第8节悬浮在正文上方并保留安全区。保留浏览器缩放，尊重prefers-reduced-motion。图标统一Lucide，纯装饰隐藏于辅助技术；图标按钮有中文aria-label，触控有效区继承官方组件/可访问变体，不缩成无法点击的小图标。

已下载、批量整理、系列管理、正文搜索和元数据来源使用主区顶栏左上角返回箭头并显示唯一页面标题，内容区保留 sr-only h1 与 `data-route-heading`；直接打开时回到对应默认页，从书库或设置进入时保留来源筛选。移动端浏览器与安装 PWA 同样显示该返回；联网已下载页不保留空 header，主书库紧凑顶栏、离线独立页重连退出、详情和阅读器已有返回保持不变。

电脑网页窄窗侧栏打开时，根画布、页面背景与抽屉顶部安全区使用当前主题的侧栏色，控件保留在安全区以内。关闭后恢复页面主题色和焦点。设置、书库、详情、首页、书摘、整理、已下载、元数据来源、阅读器设置、文档预览、阅读器外壳、离线入口和弹窗的标准单行输入、textarea、原生 select、Radix SelectTrigger、`SearchControl` 字段型触发器与普通操作按钮统一 36px；标准字段使用主题卡片色背景（浅色主题为白色、深色主题仍用卡片深色）、统一可见柔和边框、约 8px 圆角和默认无阴影，在白色卡片上仍可辨识。textarea 保持多行高度。网页、移动浏览器和安装 PWA 均不因断点或触控规则放大标准字段到 40/44px；仅明确语义的紧凑图标、筛选 chip、日历格和专用工具栏保留独立尺寸，普通 outline 与其他 action 按钮保持现有语义。保留清楚的 hover、focus-visible、错误、禁用和强制颜色反馈。

路由状态：搜索/筛选/排序进入URL；书库视图/密度在LibraryViewSettings；列表滚动、打开来源和焦点锚点按history条目保存。进入详情记录from地址/选中bookId，返回恢复同筛选和滚动；深链接没有来源则回书库。缓存数据立即显示、背景刷新不替换成全屏Skeleton。404使用Empty、回首页/书库按钮；API失败使用Alert+有效重试，不把错误显示成空库。

## 4. 首次初始化与登录

这是单管理员接入门，不新增多用户页面体系。客户端先按contracts第2节读取auth/status，未初始化显示官方Card+Field/Input/Label/Button/Alert组成的“设置管理员密码”；输入密码/确认密码，确认值只做本地校验，提交体仍为`{password}`。显示密码按钮是有标签的真实操作，秘密不进URL/日志/持久存储。

已初始化但未认证时显示同组件“登录iRead”，只有密码和登录，不出现注册/邀请码/角色/社交。setup/login均获取预认证CSRF上下文并发送X-CSRF-Token；提交中禁重复，错误就近提示且焦点落到相关字段/错误摘要，失败保留合理输入但不回显密码到文本消息。401显示“密码不正确”，429按Retry-After提示稍后再试，离线说明无法建立新会话。

登录成功回到已校验的站内原目标路由；不接受任意外部return URL。退出使用contracts的logout，清可读资源和会话任务，未同步位置按契约保留待重新认证状态；不能只跳转登录却保留可读内容。没有认证完成前不接真实书籍资源；阶段1未鉴权开发仅本机，不冒充完整登录已交付。

## 5. 首页 `/`

首页最近阅读用官方封面和进度呈现最多三本真实阅读过的书。各书的封面和标题均直接进入阅读器，展示已保存进度和最后关闭日期时间。桌面另提供阅读按钮，移动端从封面或标题进入。没有关闭记录时显示「未记录」，只有关闭记录且无保存位置时可打开实际起点。空书库沿用上传和查看书库入口。

连续阅读卡片只保留标题、热力图和月份标识，不显示当前/最长天数、日期状态摘要或“最近 N 天”文字。网页、手机/平板浏览器和所有独立窗口统一按自然周竖列显示含今天在内的最近若干自然周（扣除星期栏后按容器宽度计算，最多 52 周），每列周一至周日竖排 7 个方块；方块边长约 13px，横纵间距均为 3px，调整窗口宽度时保留仍可见的选中日期，月份标签空间不足时优先显示较近的月份，末尾不完整周用不可见占位补齐，整套方块图在卡片内左右居中且不横向滚动。顶部在每月首次出现的周列显示如 `10月`/`11月`/`12月` 的月份标签，最后两列靠右对齐；左侧显示精简星期标签（一、三、五、日）。宽屏统计区四张卡片等宽，连续阅读约占四分之一，中等宽度自动收束，移动端单列。0 分钟为灰色，正时长按当前可见窗口的最大单日时长用 `--primary` 与 `--card` 混合为四档相对色；保留点选高亮、方向键（左右跨周、上下换日）/Home/End、`aria-pressed` 与包含日期、阅读时长或状态/未知的 `aria-label`/`title`。第四张卡片为「本月阅读」，复用年度 `byDay` 按当前自然月显示累计时长、阅读天数与最长一天；无记录显示明确 0/空态，不提供链接或书架计数。

最近阅读通过 `GET /api/v1/reading/recent` 读取，最近添加沿用现有列表。进入 `/read/:id` 后按已有进度与 manifest 恢复 locator。最近添加沿用紧凑封面卡，只显示封面和两行书名，封面与书名均链接到详情，不显示阅读进度小圆点；书库网格与详情页进度保持不变，无封面时用占位和真实标题。

状态：缓存已有内容保持可操作；初次加载局部Skeleton；无最近阅读隐藏对应卡；服务器错误局部Alert/重试；解析中显示真实Badge并链接详情；不可读显示原因不冒充继续按钮。手机将主操作保留在可触达位置，最近添加自适应封面网格；读取失败不导致底部导航消失。

## 6. 书库 `/library` 与上传

桌面一行展示当前范围、真实结果数、搜索筛选和视图操作。关键字输入与筛选按钮共用 `SearchControl`，格式、阅读状态、排序和清除筛选位于同一面板。窄屏仍从该入口访问筛选，并通过菜单访问已下载、视图和返回操作。URL 保留 `q`、`format`、`readingState`、`sort`、`cursor` 和 `limit` 的语义，筛选变化重置游标。

各展示区域内封面位等宽等高，同排书名、作者和阅读状态对齐。真实封面按原图比例居中完整显示，无底、边框或阴影。网格项书名单行，作者可选，格式和状态采用无框文本，无阅读进度时不留空行。列表使用轻透圆角整行，左定宽封面、中单行书名和作者、右无框竖向三点；仅有进度或异常时显示简洁提示。卡片显隐、封面占位比例和间距取 LibraryViewSettings。封面和书名点进详情，继续操作直达已读位置；嵌套操作不得让一次点击同时打开详情和阅读器。卡片/列表项提供“下载原件”操作，文件名使用显示书名+原扩展名；详情页提供下载与“编辑书名”。1000–3000本由分页/Virtual限制实际挂载，封面只请求受限缩略图。

空库显示“书库还没有图书”；有筛选但空结果显示“没有匹配的图书”及真实清除筛选；服务/权限错误不能显示前两种空态。（历史阶段1约定）阶段1图书服务未接入时明确“图书功能尚未接入”，不提供会假成功的上传/搜索/继续按钮；当前书库已接入，该未接入分支不适用。

上传Dialog（桌面）/Drawer（手机）由官方Input type=file、Item、Progress、Badge、Button、Alert组成；支持选择/拖拽/批量，手机不要求拖拽。按contracts第5节先预留意图再流式上传，每行展示文件名、字节进度和后台处理阶段，网络100%后转“验证/整理中”，不称可读。

| contracts状态 | 行内反馈/真实操作 |
|---|---|
| awaiting-upload/uploading | “等待上传/上传中”、字节进度、取消；关闭面板不等于取消，重新打开仍能查看批次 |
| stored + queued/running | “已保存，正在整理”；书籍可在详情看任务，派生任务取消与上传取消分开 |
| duplicate | “书库中已有此文件”，使用duplicateOfBookId进已有详情；不新建第二本或取消已有原件 |
| failed | 展示具体错误；retryable时整文件重试，明确从头上传；不支持断点续传 |
| cancelled/expired | “已取消/上传已过期”，不假称图书被删除；需要重新选文件或创建新意图 |
| cancellationRequested | “正在取消处理”，等待服务器终态，不立即伪报已取消；提交先赢按409重新查询结果 |

损坏/加密/类型/超限/安全错误使用稳定code对应的人类提示，不能只显示console；失联或最后响应丢失先GET upload重查，不盲目重发覆盖原件。批次部分失败不重置成功项；局部重试/重新选择和取消均有结果反馈，重开面板按真实意图/任务恢复。

## 7. 详情 `/books/:id`

共享顶栏的返回按钮沿用详情的历史来源。主区沿用真实封面、标题、作者、副标题、格式、文件信息、阅读状态。主阅读操作和唯一「更多」在封面下方，宽屏分为封面、正文信息和书籍信息，手机纵向排列。原件下载与编辑书名沿用「更多」中的调用。

相关图书以固定宽度的小封面左对齐横排，保留书名和实际关系。单本沿用同一尺寸，空间不足时在行内横向滚动，点击可进入对应详情。

ready显示“开始阅读”或“继续阅读”；indexing显示任务阶段/Progress，允许查看/取消符合契约的派生任务；error给真实原因和retryable时“重试整理”；unsupported说明原件已保留但当前不能阅读/DRM限制。取消索引后应显示可重试的error态，不能永久Loading；404用Empty+返回书库。版本/会话失配停止读取旧资源并提示重新载入，不能悄悄换一本书。

详情页提供“下载原件”和“编辑书名”：下载走`GET/HEAD /books/{id}/download`，以真实显示书名+原扩展名给出文件名，不用阅读流冒充；编辑书名提交`PATCH /books/{id}`，成功后刷新标题、原始文件名与下载名，索引中返回409时提示稍后重试。不提供删除、格式转换或完整的提取元数据编辑器。返回需恢复筛选/滚动/焦点；从外部深链接进详情则返回书库。阅读前只查manifest/locator，不下载全书准备另一个确认弹窗。

在线元数据补全是增值操作，不是阅读前置门禁：详情页可提供“补全信息”入口，调用`POST /books/{id}/metadata/refresh`后以真实`filledFields`提示哪些字段被补写；搜索候选走`GET /books/{id}/metadata/candidates?q=`，应用走`POST /books/{id}/metadata/apply`且只提交用户勾选的字段；用户未明确勾选“同时更新书名”时不得改显示书名。抓取失败、无网络、429/超时只显示“暂未获取到在线信息”，保留本地元数据与阅读入口，不能把书籍显示成错误态；已有字段显示为不可覆盖，UI不得提示会覆盖用户数据。外部元数据源在独立设置页管理，`authValue` 输入只写不读，保存后只显示“已配置”。

## 8. 沉浸阅读 `/read/:id`

阅读路由独立于Sidebar/Breadcrumb/手机底栏，阅读内容占当前动态视口。桌面顶部/底部各只保留一行工具栏并占布局，均用官方Button/Tooltip/Badge/Input/Slider组合，背景/边界沿用官方token；不得另做玻璃/渐变皮肤。手机上下工具栏相对阅读器悬浮，普通浏览器与独立窗口分别在安全区内保留 8px 和 6px。沿用约 90% 的背景与 14px 模糊、圆角、边框和阴影，不支持模糊时回退不透明背景。正文始终铺满阅读区域，工具栏的自动收起与点按恢复不改变正文高度。底栏提供位置、章节或翻页操作和百分比跳转。放大、缩小、适宽、适页、布局、旋转和跳页集中在更多工具。PDF引擎不创建自己的中间工具栏，所有PDF操作由共享Shell承载。工具栏包括返回来源、书名/状态、目录、格式允许的搜索、阅读设置、位置/跳转、全屏；不存在能力的按钮不显示。

桌面目录/设置用官方Sheet，手机用官方Drawer底部面板，标题/说明、焦点约束/恢复和关闭控件保持官方行为。阅读导航按可用能力用 Tabs 展示目录、页面、书签和标注，ScrollArea承载条目，当前项标识和滚入可见；设置按第9–10节分组。一次只开一个阅读面板，切换不叠全屏模态、不重建会话。已有缓存页先展示，单资源失败局部占位+重试，不以整屏Loading覆盖已有正文。

基础书签：工具栏提供“添加当前位置书签”，调用contracts的POST bookmarks，以当前稳定locator创建；提交中禁重复，成功显示“书签已添加”，响应丢失按clientMutationId/列表对账不重复创建。书签Tab列真实标签（默认章节/页码）、定位摘要和创建时间；空态“还没有书签”。点击条目在当前会话跳到该locator并关闭面板，复用已有资源；条目上的“移除书签”只移除定位记录，成功后刷新列表，失败保留条目并给重试。当前定位已有书签时显示“移除当前位置书签”；失联不假报已保存/已移除，过时fileVersion明确不可直接跳转，不退回第1页。基础书签不提供文字选区高亮、批量/文件夹管理或图书删除；复杂管理/高亮仍P1。

| 格式 | 主要内容/操作 | 状态与恢复 |
|---|---|---|
| EPUB | 章节/图片/字体按需；目录与内部链接；分页/滚动、适用双栏；字体/出版方CSS | 重排前取稳定locator，重排后回原段落附近，不用旧页号；样式变化不重下章节 |
| PDF | URL/Worker/真实Range，可视Canvas+文字/注释层；文本搜索/选中复制、目录/跳页/缩放 | 显示真实page/pageCount；远跳优先新页，旧请求取消；恢复页内offset与视图，禁止内嵌字体伪设置 |
| CBZ/CBR | 服务器按页图像、自然排序；方向/单双页/连续/适应模式 | 显示真实页码，按书恢复方向/模式；大图解码/缓存受限，不下载整包 |

手机中区轻触切工具栏、两侧点击翻页，只在单点且未滚动/选择/缩放时触发；点击区域由实际阅读Rect/模式计算，不在组件写死设计尺寸。双指进入整体缩放：Shell只仲裁手势并把中心/倍率交给当前引擎，PDF缩放页面、漫画缩放图片、EPUB缩放整页而非字号；双指期间不翻页/不切工具栏，结束后200ms内抑制click/tap。阅读内容区以非被动touchmove及Safari gesturestart/gesturechange抑制浏览器原生捏合，工具栏及其他页面保留浏览器缩放，不设置全局user-scalable=no。长按选择、链接、交互控件和纵向滚动不触发导航。Drawer拖动交给官方组件，正文滚动与抽屉拖动互不抢占。

快捷键：左右翻页、Esc关闭最上层面板（没有面板才退出阅读）、F全屏、S目录、`/`搜索；PDF 可搜索时 Ctrl/Cmd+F 由 Shell 接管并打开搜索面板，阻止浏览器默认查找。输入/可编辑区域不抢键，可配置并提示浏览器不支持的全屏等能力。退出先本地保存并尽力提交，再返回来源；离线/同步失败显示“已保存在本机，等待同步”，不能称跨端已保存。旋转/地址栏收缩/工具栏出现按locator保持位置，不反复开书。

## 9. 设置 `/settings` 与三级阅读偏好

外观、书架、阅读默认、缓存与 PWA、元数据来源使用同一排设置导航链接，标明当前项，窄屏可以在行内横向滑动。主区展示对应路由的设置内容，字段有单位、当前值/继承来源和有效错误。没有业务效果的未实施字段不伪装可操作。

外观：系统/浅色/深色、官方theme映射、强调色和密度、页面宽度/导航紧凑度；即时预览不导航、不刷新、不丢滚动。书架：网格/列表、密度、显示作者/阅读百分比/格式/副标题、封面占位比例/封面圆角/卡距。阅读默认：按EPUB/PDF/漫画能力分别编辑，不把不支持字段硬塞给所有格式。缓存与PWA：分开显示浏览器/服务端可测用量及估算标识、“清理阅读缓存”、安装说明、更新状态；不出现任意原件数据删除功能。

阅读器内设置面板提供“仅此书”“设为所有书籍默认值”“恢复此书默认设置”；每字段旁以官方Badge/说明标出“内置/全局/本书覆盖”。稀疏overrides、空对象恢复、全局revision与GET/PUT包络严格按contracts第8节；不能把effectiveValues复制回本书或将改本书写成改全局。设全局只写选择的字段，不隐式删除别书覆盖。

全局阅读默认与阅读器设置面板共用同一字段布局和控件样式：下拉只显示一次并占满控制列，开关位于字段头右侧，滑杆数值按安装 PWA 与普通网页分别位于标签内或滑轨右侧，颜色字段保持共同结构；来源/未保存徽标与桌面宽屏左右信息/控件布局保留。

主设置页的外观与书库视图即时应用并防抖自动保存。全局阅读默认保留显式保存按钮，草稿标记占用固定空间。普通保存状态留给辅助技术。真实读写失败和离线说明位于页面右下，窄屏避开底部导航。版本冲突提供载入服务器值和保留本机后重新保存的选择。关闭本书阅读设置面板时保留有效本地选择与待同步队列。清理缓存前用AlertDialog说明只删可重建阅读缓存，成功重查用量，部分失败有范围/重试，再打开书可重建且原件/定位/偏好不变。

PWA 更新使用现有通知提示。阅读时可延后更新，退出且待保存已处理后可以立即更新。安装说明按 iOS 主屏幕和 Android 安装入口区分。已授权的完整离线书从已下载入口查看。

## 10. 用户可调参数与默认来源

以下是用户显式设置的字段/单位/输入边界，**不是开发者另定的默认皮肤**。未覆盖时沿用官方基线或出版方/当前格式计算值；恢复操作移除覆盖，重新解析继承。数值范围是防坏输入/失控排版的业务验证，不用于给组件换默认字号/圆角/边距。所有值由同一个版本化定义供前后端使用。

| 字段/格式 | 控件、单位与允许范围 | 默认/恢复 |
|---|---|---|
| themeMode/lightPreset/darkPreset | themeMode=system/light/dark；浅色保留template/paper/white，深色保留template/gray/midnight；两侧均可取 pearl/mist/rice/sage/ink/wisteria/rose/oat/celadon | 初始 system 与两个 pearl，旧 revision 0 未修改缓存按珠光白显示，已保存 template 保留中性外观 |
| accent | 官方preset id或通过对比度验证的用户sRGB颜色；文本/操作对比度不合格不应用，字段显示错误 | 官方primary/ring等对应token；恢复移除用户覆盖 |
| density/contentWidth | compact/standard/relaxed映射现有官方sm/default/lg与间距token；宽度auto或用户百分比50–100%且不超视口 | standard使用原模板；不重新定义一套spacing值 |
| library | grid/list；列数auto或2–8，手机限制2–3；作者/百分比/格式/副标题为布尔 | auto按视口/容器；不改底层官方组件 |
| cover/card | ratio为original/2:3/3:4；radius为none或已有官方radius档位；gap为官方既有间距token | 原组件/实际封面比；用户主动选择后才覆盖 |
| reflow font | publisher/system-sans/serif/Chinese-system；可用出版方字体只来自书资源；自定义上传字体P1 | publisher优先，未有字体时系统fallback，不加载外部字体 |
| reflow typesetting | fontSize 12–48px、weight仅实际字体支持100–900、lineHeight 1.2–2.4无单位、paragraphSpacing 0–3em、indent 0–2em；对齐start/justify | 跟随出版方/已解析全局值；首次控件显示实际解析值 |
| reflow page | 左右margin 0–12vw、上下0–12vh，maxWidth auto或40–100ch且限视口；pagination/scroll、1/可用时2栏、none/light动画 | 当前格式默认/出版方，改变后保持locator |
| reader colors/CSS | 背景/文字/链接/选择色为官方预设或经对比度验证的用户颜色；publisher/user CSS优先 | 当前主题/出版方；不允许活动脚本或任意CSS注入主应用 |
| PDF | layoutMode=single/continuous/horizontal；zoomMode=fit-width/fit-page/manual，manualScale以比例0.25–4存储（UI25–400%）；无显式覆盖时默认manual 100%；页距官方spacing档位 | 两维可组合；fit按实际视口算effectiveScale，双页P1，无正文font/lineHeight控件，无引擎中间工具栏 |
| comic | LTR/RTL、single/double/continuous、fit-screen/fit-width/original；页距引用官方spacing档位 | 继承全局或单书；Webtoon/自动裁边P1 |
| preload/device | data-saver/ balanced/fast对应节省1/1、均衡2/4、极速3/6候选窗口，版本化本机保存 | 初始balanced；不写全局reader/单书override，具体作用域见表后 |

主题联动：用户选“暖纸/纯白”时设置对应lightPreset并显式切themeMode=light；选“深灰/深蓝黑”设置对应darkPreset并切dark，界面反馈模式变化。再选择system时按OS明暗解析各自已保存的preset，另一侧保留但不生效；比如先选深蓝黑再选system，OS浅色时使用lightPreset，OS深色时使用midnight，不存在同时套两组token。OS变化只更新计算态，不写用户revision；恢复全部外观则两个 preset 均回 pearl，旧 template 无需写回。ReaderGlobalSettings的阅读主题另可inherit-app或固定paper/white/gray/midnight；固定阅读主题只作用于正文，单书字段缺省继续三级继承。选择阅读预设会批量恢复该颜色组自定义覆盖，字段说明须提前说清，不能只改背景残留不匹配前景。

PDF布局/缩放互相独立，可single+fit-width、continuous+manual或horizontal+fit-page；切layout保留页/页内锚点，fit模式按新视口重算，不能把manualScale当fit结果。手动缩放/双指缩放切zoomMode=manual并保存手动比例；fit时保留上次手动比例以便切回，但effectiveScale只由测量得到。手动输入边界不用于假截断fit布局，渲染分辨率另受预算控制；这两个字段和locator恢复一起对账。单书视图偏好按web（视口≥768px）/mobile（<768px）profile隔离保存，两profile共享同一本书revision；新书默认manual 100%，旧进度locator自动写入的fit-width忽略，当前profile显式fit-width仍保留。视口变化只把尺寸通知引擎，不重新调用进度restore。

设备预加载偏好仅保存在浏览器localStorage键`iread.device-preferences.v1`：`{schemaVersion:1,preloadProfile:"balanced"}`。作用域为同origin、同浏览器配置/存储分区；桌面、手机以及平台隔离的PWA各自可不同，不能承诺跨分区自动共享。它不进入app_settings.reader、BookReaderOverrides或跨端同步payload；同分区标签通过storage事件更新，改变档位只调整当前候选预取，不重置位置。存储失败提示“档位仅本次会话生效”，内存继续当前选择，不回写全局服务器设置。

| 用户主题预设 | 真实官方来源映射（不另写hex） |
|---|---|
| 纯白 | `baseColorsV4.neutral.light`的background/foreground整组token |
| 暖纸 | `baseColorsV4.stone.light`整组，阅读纸张用该组sidebar/foreground这一现有暖灰白配对；仅用户选择后应用，不改初始neutral |
| 深灰 | `baseColorsV4.zinc.dark`整组及对应foreground |
| 深蓝黑 | `baseColorsV4.slate.dark`整组及对应foreground |

用户强调色预设精确取同文件另一个export `baseColorsOKLCH.blue/green`的light/dark成对条目，不能误取不存在的`baseColorsV4.blue/green`；baseColorsV4只提供本节基础中性色组。文字/按钮前景成对取值，不只改背景；自定义颜色验证失败保留字段错误。PDF背景只影响纸张外UI，反色/滤镜若提供须提示图文失真且默认关闭。EPUB与漫画用户背景不能越过隔离层改外壳。

## 11. 焦点、错误与验收矩阵

Dialog/Sheet/Drawer有标题/说明、初始焦点、焦点约束、Esc/关闭和触发点恢复；打开目录时当前项可见，路由变化后聚焦页面标题且不抢用户正在输入。Alert不是仅颜色提示，Progress有可读进度文案，未知总量不绘假确定百分比。表单可用Tab/Shift-Tab/方向键；可拖动操作均有点击/键盘替代，手机横竖屏和安全区不遮焦点。

| 使用路径 | 后续实现必须实际验证的结果 |
|---|---|
| 初始化/登录/退出 | 正确预认证CSRF→会话→原目标；401/429/失联清楚；退出后受保护资源不可读 |
| 首页/书库/详情/返回 | 真实数据、空/错误区别；封面不传原图；筛选/排序/历史/滚动和焦点恢复 |
| 选择/拖拽/批量上传 | 预留→传输→原件保存→异步处理→书库反馈；重复/部分失败/取消竞争不误删原件 |
| EPUB/PDF/漫画 | 目录/局部失败/重试、按需/缓存/精准locator、格式设置差异与手势不冲突 |
| 外观/单书设置 | 即时预览→本地→服务器→重开/跨端；继承来源、恢复默认、冲突处理正确 |
| 基础定位书签 | 创建→持久列表→同locator跳转→移除；重复/失联/条件冲突/旧版本有反馈，不误删图书；复杂高亮仍P1 |
| 缓存/PWA/生命周期 | 清理结果/用量/重建、原件与进度保留；读书不强刷，iOS后台暂停与前台恢复诚实 |
| 模板/样式 | 与固定源的组件/默认计算样式一致，只有业务内容替换和用户显式偏好不同；全部应用自有样式只在唯一文件，保留可访问性 |

（历史文档验收记录）当时仅检查这份设计与spec/contracts/tasks/模板来源的一致性、覆盖与可执行交接，以及OpenSpec strict和独立文档审查；当时未运行应用、未生成预览，不能将文档通过描述为以上浏览器/真机/性能路径已经通过。当前阶段1–8代码已实现并有独立 E2E 记录；本节不替代实际浏览器/真机/性能验收。

## 共用阅读页

顶栏提供返回、书名、目录与书签组合入口和设置，底栏保留上一页、当前位置及下一页。窄屏将格式操作放入可以滚动的更多菜单；切换到宽屏后工具栏可恢复。加载、失败和重试在正文区域就地反馈。关闭或取消面板回到触发按钮；从目录、书签或跳页完成定位时，焦点可转入正文。

阶段 25 在外观显示米纸、雾绿、夜蓝的书页和侧栏小样。米纸偏暖象牙和低饱和棕色，雾绿使用灰绿，夜蓝使用偏灰的蓝色。分层使用背景和明度，强调色标记可操作、选中与键盘焦点。点选小样同时写入浅深预设并沿用现行模式，首屏与持久化共用现有设置。EPUB 可单独选这三套主题，按照当前明暗解析其颜色；PDF 和漫画仅适配页外背景和控件。新配色集中于 `iread.css`。

阶段 26 缺图时按图书 ID 固定选择米色圆弧、墨绿错位色块、藏蓝斜切色带或酒红半圆拼块。书名位于左上，图案在下方。英文尽量按整词换行，超长词可断行。小图缩减图案区和可见行数，并保留完整标题提示。实际封面优先，书名修改后即时更新。参考开源阅读器的书名排版与封面构图。[BookOrbit](https://github.com/bookorbit/bookorbit/blob/54cba36e0914f307e2c9d82571d04e626f1586e1/client/src/features/book/lib/placeholder/styles/bauhaus.ts) · [Calibre](https://github.com/kovidgoyal/calibre/blob/master/manual/metadata.rst#all-about-covers) · [Readest](https://github.com/readest/readest/blob/main/apps/readest-app/DESIGN.md)

「设置 → 阅读默认」提供自定义字体管理与样张预览。上传后，同实例的重排 EPUB 字体下拉菜单可以选择该字体。阅读中预览字体、按本书保存、设为全局或恢复默认分别沿用已有操作。

## 11. 搜索、选区、书摘与详情分布

共享搜索面板按 EPUB 章节展示渐进结果，阅读工具栏提供返回跳转原处。正文真实选区出现复制、高亮、翻译和收藏，并与触摸选择手柄、滚动和翻页协调。目录面板增加标注页签，书摘作为桌面和手机导航入口，可筛书、撤销收藏、查看原件版本失效和回原文。详情在继续阅读附近展示只读已读分布横条。聚焦、悬停和触摸提供同样的章/节或页码提示。沿用现有官方组件和单一 CSS。

## 12. 书库入口与收藏

“书库”下按相同顺序展示书架、智能书架、系列和收藏。智能书架和系列默认收起，手动开合在本机保存。书架分组右侧用带加号的文件夹图标打开创建窗口，并提供可访问名称，创建成功后可以再次单独创建。创建、改名、删除、空态及错误使用一致的书架术语。书籍归属多选界面预选当前书架，用户主动保存后更新列表和数量。部分写入失败时显示已更新和待重试的数量，保留选择并允许重试未完成项。卡片、列表、详情的整书收藏操作使用可访问的选中状态与失败反馈。收藏选择返回既有书库列表区域，沿用筛选、排序和分页。移动端复用现有选择面板和安全区。

## 13. 阅读器层级目录

有子项的目录行左侧以标题和箭头共同组成可聚焦的展开按钮，并通过 `aria-expanded` 表达状态。父项有定位或安全外链时在右侧显示有名称的独立操作。纯分组的标题与箭头可展开，叶子标题直接打开目标。当前项使用 `aria-current`，打开面板时自动露出祖先并在当前滚动区内可见。窄屏目录限制视觉缩进并允许长标题换行。保留桌面 Sheet、手机 Drawer、书签和标注页签以及原有提示。

## 14. 书籍管理菜单

书库卡片、列表和详情各有一个竖向三点「更多」，提供管理书架、收藏切换、修改书名、手动编辑、刷新元数据和下载原件。书库顶栏、详情和阅读器的 action menu 触发器统一使用竖向三点，面包屑省略号保持横向导航语义；菜单行为、可访问名称和焦点恢复不变。书库卡片与列表的书名、封面和菜单中的「查看详细信息」进入同一详情，并记录原书库来源。详情的同一菜单提供实际适用的整理命令，开始/继续阅读是独立主操作，所属书架仅显示名称。

点击刷新才查询在线源。操作有忙态，固定提示区显示补全字段、无结果或实际失败。手动编辑使用预填值，保存时只发送改动字段，保留表单的错误和重试。使用现有官方控件、Radix 菜单和唯一业务样式文件，鼠标、触控、键盘都可打开和选择菜单。

## 15. 元数据来源设置

设置导航同排提供「元数据来源」，书籍「更多」中在「刷新元数据」旁提供「元数据来源设置」。独立页面显示「首页 / 设置 / 元数据来源」及同一设置导航，并标明当前分组。顶栏左侧返回箭头在从书库、详情或设置进入时恢复来源和实际滚动，直接打开时返回设置。

内置区列出部署实际启用的源。自定义区按现有优先顺序排列，提供新建、编辑、启停及删除确认。在编辑中仅显示认证配置状态，从空输入开始，同地址同认证头时留空保留，换地址或认证头时明确更新或清除。页面沿用官方表单、对话框、空态和错误反馈，窄屏可操作长地址与行按钮。

## 16. 书籍操作反馈与滚动位置

书库和详情在固定角落显示刷新进行中及结果、改名、手动编辑、归架和收藏等书籍操作反馈。提示可关闭，移动端位于底部导航及安全区之上，菜单与对话框仍可操作。未获得新数据时保留已有内容；后台读取失败的重试放在固定区。启用的标题、作者、副标题使用现有显示行数，空值也预留对应行。真实结果变化时保留可见且仍存在的书籍相对位置。

## 17. 首页最近阅读

独立区块位于阅读统计上方，桌面三列，手机纵向排列。按实际最近活动倒序展示至多三本，记录不足时按实际数量布局。每本显示封面、书名、已保存进度、以设备时区显示的最后关闭日期时间，以及可操作的阅读和详情入口。加载、错误和重试只影响对应区块。已有进度但无关闭记录时不把进度时间当作关闭时间。

## 18. 书籍详情布局

参考基线为 BookOrbit v3.8.0 `450c18e2acf79ddd39b6dee022a523281448e5e6`，iRead 目标基线为 `b78ad14` 上已发布的阶段 17 Web 快照。保留 iRead 的共享导航、真实读写动作、反馈与数据投影。

| ID | Feature / observable behavior | Scope | Reference evidence | Target evidence | Status | Verification | Notes / divergence |
|---|---|---|---|---|---|---|---|
| F-018.1 | 详情顶部左侧返回，原来源、直链、加载和错误均可用 | In | [BookDetailHeader](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/BookDetailHeader.vue#L35-L51) | `web/src/app/app-shell.tsx:25` 中共享顶栏按详情路由提供返回 | Implemented | Pass | 隔离实际加载、错误、精确筛选和滚动返回，8081 复验。 |
| F-018.2 | 封面下实际阅读和唯一更多，保留管理闭环 | In | [DetailsTab actions](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/DetailsTab.vue#L1567-L1623) | `web/src/pages/book-page.tsx:123` 中封面操作复用阅读入口和原菜单 | Implemented | Pass | 隔离实际阅读、菜单、写入和回显，8081 只读复验。 |
| F-018.3 | 宽版封面、主内容、信息三栏，窄版纵排 | In | [DetailsTab layout](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/DetailsTab.vue#L1379-L1385) | `web/src/styles/iread.css:3036` 根据详情可用宽度分列 | Implemented | Pass | 独立宽屏和 390px 触控视口验收。 |
| F-018.4 | 长标题单行悬停、空作者与副标题的紧凑显示、有效书籍标识 | In | [DetailsTab identity](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/DetailsTab.vue#L1704-L1728) 与 iRead 已确认的紧凑显示 | `BookDetails` 的标题和 `detailFactRows` | Implemented | Pass | 布局变动后独立核对完整标题和空字段。 |
| F-018.5 | 书籍切换、内容页签、简介、星级与书评、试读和相似书 | Out | [DetailsTab discovery](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/DetailsTab.vue#L2413) | — | Out-of-scope | Not applicable | 后续交付按真实数据逐步接入。 |

## 19. 章节收藏、笔记与导出

目录行的独立星形按钮有可访问名称与已收藏状态，与展开和跳转分开操作。书摘沿用书籍筛选；详情将真实记录置于现有信息下方的「划线与收藏」，沿用既有布局和统一样式。各条目提供对应的原文、收藏和笔记操作，以及独立的失败反馈。窄屏允许标题与操作换行，失效定位以说明代替可点击入口。

| ID | Feature / observable behavior | Scope | Reference evidence | Target evidence | Status | Verification | Notes / divergence |
|---|---|---|---|---|---|---|---|
| F-019.1 | 多级真目录节点独立收藏、取消和回跳 | In | 已确认的 iRead 目录行为 | `ReaderTocTree`、`pdf/outline.ts` 与真实 EPUB/PDF 定位 | Implemented | Pass | 独立验证重复标题、EPUB 同资源锚点、PDF 同页坐标、外链和无目录。 |
| F-019.2 | 书摘按书查找，详情展示已有划线、收藏和笔记，保留跳回原文 | In | [HighlightsTab entries](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/HighlightsTab.vue#L268-L325) | `/excerpts` 和书籍详情分区 | Implemented | Pass | 隔离操作和 8081 只读入口复验。 |
| F-019.3 | 定位笔记保存、清空及按书导出 | In | [HighlightsTab commands](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/HighlightsTab.vue#L142-L173) | 真实条目笔记和 Markdown 下载 | Implemented | Pass | 验证同 ID 保留笔记、分页下载、失败重试和 390px 触控。 |
| F-019.4 | 颜色、设备来源、其他导出格式及额外详情页签 | Out | [HighlightsTab options](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/HighlightsTab.vue#L268-L286) | — | Out-of-scope | Not applicable | 本轮只交付确认的记录操作与 Markdown。 |

## 20. 手动读完与从头重读

卡片、列表及详情沿用每书一个「更多」，按该书实际状态提供手动读完或撤销标记、对能打开的书提供从头重读。普通继续阅读仍使用原入口。读完反馈复用固定提示，书库刷新沿用数据在位与可见锚点。重读时进入原阅读器，真实首章或首页加载失败保留重试和正常返回。新位置被确认前，显示正在开始或冲突结果，允许重试或按原进度阅读，不用临时定位冒充已保存状态。

## 21. 详情页签、相关书和试读

阶段 18 的保留项按 BookOrbit v3.8.0 `450c18e2acf79ddd39b6dee022a523281448e5e6` 核对。iRead 延续共享顶栏和封面下唯一管理入口。阶段 31 将详情、文件、日志和划线与收藏展开到同一页，相关书归到末尾。文件属性及离线下载在宽屏右栏合为一块，窄屏随正文纵排。简介、评价、活动和本地相关书采用真实来源，保留标题与失败反馈。

| ID | 可观察行为 | 范围 | 参考证据 | iRead 路径 | 状态 | 验证 | Notes / divergence |
|---|---|---|---|---|---|---|---|
| F-021.1 | 详细信息、文件、阅读日志和划线与收藏同页浏览 | In | [BookOrbit 文件区](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/FilesTab.vue)、[阅读日志](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/ReadingLogTab.vue) | `book-page.tsx` 同页分区及 `BookFilePanel` | Implemented | 阶段 31 | 文件区展示当前原件，管理操作沿用封面按钮。 |
| F-021.2 | 真简介编辑、个人星级与书评可保存或清空 | In | [DetailsTab](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/DetailsTab.vue)、[个人内容编辑](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/composables/usePersonalNote.ts) | 手动元数据与 `BookReview` | Implemented | Pass | iRead 独立存储个人星级和书评，多行内容以纯文本展示。 |
| F-021.3 | 真实阅读活动、按书分页和出版事实 | In | [BookReadingActivityCard](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/details/BookReadingActivityCard.vue)、[ReadingLogTab](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/ReadingLogTab.vue) | `BookActivity`、`BookReadingLogPanel` 和书籍事实 | Implemented | Pass | 会话保留只读。已有页数按实显示，旧完成时间说明来源。 |
| F-021.4 | 按原书库查询切换相邻书籍并返回锚点 | In | [useBookNavigation](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/composables/useBookNavigation.ts) | `BookNeighbors` 与 `detail-navigation.ts` | Implemented | Pass | 保留原筛选、页深和滚动锚，独立详情没有来源序列。 |
| F-021.5 | 查本地相关书与匹配理由 | In | [RecommendedBooksRow](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/RecommendedBooksRow.vue) | `BookRelatedPanel` 和本地关系查询 | Implemented | Pass | iRead 限定系列、作者和手动书架真实关系。 |
| F-021.6 | 临时试读、实际翻页及退出 | In | [ReaderView 的 mode=peek](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/reader/ReaderView.vue#L78-L82)、[DetailsTab 的试读入口](https://github.com/bookorbit/bookorbit/blob/450c18e2acf79ddd39b6dee022a523281448e5e6/client/src/features/book/components/detail/tabs/DetailsTab.vue#L1216-L1227) | 封面更多和 `/read/{bookId}?preview=1` | Implemented | Pass | iRead 另外保证正式位置与本机队列在试读期间独立。 |
| F-021.7 | 多版本文件合并、编辑会话、外部推荐及离线整本 | Out | 本次用户确认范围 | — | Out-of-scope | Not applicable | 本阶段用已有真实原件、真实会话和本地关系。 |

## 22. 整本离线

图书详情的「文件」显示该浏览器的实体下载状态和实际字节数。「更多」跳转到文件区，保留原件下载动作。下载使用真实进度条，失败或取消保留说明与重试。移除只作用于本机图书包。书库提供「已下载」，联网子页通过共享顶栏返回书库，断网同一入口允许受权读者冷启动并保留重连与退出。

阅读页保留正常翻页和目录，标出在用的本机内容与未同步进度。线上写入工具不出现在离线模式，待确认的正式保存和关闭事件保留。普通局域网 HTTP 保留现有在线页面，并提示需要受信源及可用离线组件。移动视口沿用现有 safe area 和组件。

独立验收在受信 localhost 的 Chromium 中断开实际网络，验证 EPUB、PDF、CBZ 和 CBR 冷启动、真实末页、离开后重连同步，以及从详情进入离线读者后返回「已下载」。8081 在桌面及 390 像素模拟视口复核在线入口和普通 HTTP 的能力提示。iOS 和 Android 真机尚未验证。

## 23. 手机书库与阅读设置

手机联网书库的顶栏沿用其他页面的导航按钮与当前页标题，当前数量和搜索、筛选、更多、上传在同一行。书架与智能书架作为下方两个直接入口，沿用真实图书数、当前选择和返回全库行为。向键盘用户提供可读展开状态、可达列表、重试及关闭回焦。

安装 PWA 的手机阅读设置使用居中标题和既有握柄。可从设置顶部下滑关闭、点遮罩或按 Esc，关闭后回到触发按钮，内容仍可滚动和自动保存。

## 全站主题预设

阶段 66 以珠光白为默认。全站预设依次为珠光白 pearl、云雾灰 mist、暖米纸 rice、鼠尾草 sage、远山蓝 ink、淡藤紫 wisteria、烟霞粉 rose、燕麦棕 oat、青瓷 celadon。成对选择保留当前的系统、浅色或深色模式。沿用页面、卡片、侧栏、浮层、边线、正文、焦点和选中态语义变量，保持交互控件清晰。九套主题的桌面侧栏与手机抽屉选中项保留背景和文字强调，移除 3px 左内阴影。旧单侧预设及阅读器正文的独立米纸、雾绿、夜蓝继续有效。

浅色珠光白以 `#fcfcfd` 为底，叠加极淡的蓝、紫、金、粉、青色静态渐变。背景不加网格或移动光斑，避免影响封面辨识和文字对比度。

## 书籍详情布局

页签为「详情」「阅读日志」「划线与收藏」。宽屏详情左侧放封面与操作，中间展示书名、简介、评价、进度与统计，右侧分组展示书籍信息和文件操作。相关图书放在底部。手机重排分栏，连续长文本不得挤出控件。

## 全站界面协同

沿用九套主题、既有导航和阅读器独立正文。首页、书库与系列展示续读线索、进度和明确筛选范围；多选保留当前视图，批量动作显示选择量并允许恢复失败项。书籍详情保留三个页签。日志和书摘使用真实记录，空态与加载失败明确区分。目录、搜索、选区、笔记和离线流程兼顾键盘与触控。设置按用途分类，离开前保留或确认未保存值；设备密钥不写入常驻存储。

## 阅读设置面板

手机阅读设置标题相对整个面板居中，关闭按钮独立可点，内容水平内距 16px。页签等分可用宽度，保留一份自动保存说明。下拉框不在外侧重复值，开关、标签、数值与来源标识沿行对齐，分隔各项。表单独立滚动，底部两项操作等宽且避开系统安全区。桌面保留现有面板交互和键盘焦点路径。

## 手机沉浸阅读

上下工具栏进入阅读或唤回后空闲 3 秒自动隐藏，翻页或滚动可提前收起，点正文中部恢复。沿用边缘翻页，保护选段、链接、进度、面板和键盘焦点，不加常驻按钮。手机浏览器（非主屏幕安装窗口、非全屏）阅读态由文档根滚动承载，固定外壳之外放不可见占位层；连续模式把根滚动映射到正文滚动容器，分页模式用按屏页槽的纵向滑动翻页，横向滑动不翻页，便于浏览器收起底部工具栏。安装窗口、全屏与桌面不启用文档滚动。浏览器中全屏由用户点按，不支持时引导通过主屏幕独立打开。桌面行为保持不变。

手机独立窗口工具栏距系统安全区内侧 6px。手机浏览器和安装模式下，进度条拖动时显示目标百分比和章节或页码，支持输入百分比、从当前章进入目录、切换相邻章节及返回原处。保留更多操作和交互时的隐藏保护。极简状态栏可选，默认关闭。独立模式只在已进入原生全屏时显示退出全屏。

## 阅读导航和弹层

「阅读导航」标题相对面板居中，关闭按钮独立。按当前格式实际展示的 1 至 4 个页签平分宽度，说明与可用项一致。列表文字左对齐，操作对齐。搜索、更多、选文笔记、全屏说明、读完和异常弹层避开系统安全区和键盘，窄横屏可滚动至末项。

## 独立窗口滑块与移动阅读

独立安装窗口的阅读设置将字号、字重、行高、段间距、首行缩进、左右留白、上下页边距、PDF 手动缩放的实时数值和单位紧跟左上角名称。保留来源，滑轨另起一行，两侧留白等宽。浏览器和全局设置不变。

窄屏设置标题在纵向排列时按内容占高，避免沿用横排的固定宽度作为高度。检查浏览器缓存、服务器缓存、PWA 和相同布局。保留桌面横排留白与操作。

手机连续阅读在滚动时收起工具栏，轻点显示。保留文件书库与阅读器入口，更新桌面、手机和独立窗口导航。

## 手机连续阅读滚动条

两侧常驻对称安全距离，排版设置为零时同样生效。右侧采用随主题变化的低调圆角细条，静止后淡出，滚动或触碰右侧时显示。触摸范围大于可见滑块，轻触不跳读，按住加粗，拖动时显示实时进度，松开后恢复。触摸范围避开正文及弹层操作，显隐和拖动不改变正文宽度。
