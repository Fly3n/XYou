# 架构与模块职责

Chrome Manifest V3 插件，无构建步骤，零运行时依赖，Service Worker 与弹窗使用原生 ESM，内容脚本按经典脚本注入，全仓 **100% 零主动网络请求、零 `setInterval` 轮询、零空转 `MutationObserver`**。

## 数据流

```text
X 页面自身网络响应
  ──▶ tap.js (world: MAIN, document_start)
  ──私有随机 CustomEvent 通道──▶ rel.js (document_start, 内存解析关系/归属/原文与旁听缓冲)
  ──▶ content.js (document_idle, 账号会话识别与消息转发)
  ──chrome.runtime.sendMessage──▶ background.js + src/bg/*
        │ parser.js 解析 ──▶ db.js 入库 (IndexedDB)
        │ rank.js 算榜 ──▶ 快照写入 chrome.storage.local
        ▼
  content.js / schedule-ui.js / share-copy.js 监听 storage 变化，在页面渲染标签与辅助（零额外请求）
```

弹窗（`popup.js`）仅通过 `chrome.runtime.sendMessage` 与后台通信读取/修改本机数据，绝不直接发起任何 X 请求；后台也不向内容脚本发起任何抓取指令（仅 `xir:ping` 只读探测页面版本与会话）。

## 文件职责

| 文件 / 目录 | 职责 | 何时改 |
|---|---|---|
| `src/x/parser.js` | 解析层：`parseMentions`、`parseNotificationsTap`、`parseMyReplies`、`parseCreatedReply`、`parseMyLatestPost`、`parseScheduledTweets`、`parseScheduledCreate`、`parseScheduledDelete`、`notificationsTapMeta` / `repliesTapTargetUserId` / `repliesTapHasCursor`；结构不符抛 `ParseError` | X 改返回结构 |
| `src/content/tap.js` | 页面脚本环境（`world: MAIN`、`document_start`）旁听层：缓存原生事件与 JSON 引用，包住 XHR / `fetch`，经页面加载时协商的随机通道通过 `document` `CustomEvent` 传给 `rel.js`（握手完成后发 `{ ack: 1 }` 摘除引导监听，不走全局 `window.postMessage`），附带通知页 / 个人回复栏 / 本人主页帖子栏旁听元数据；吞掉全部异常，不改请求与返回 | X 改页面请求方式或接口名 |
| `src/content/rel.js` | 解析旁听数据里的关注关系、帖子归属、推文完整原文（`note_tweet` / 外链展开 / 媒体直链）、通知页 / 个人回复栏 / 本人主页帖子栏 / `CreateTweet` / `CreateNoteTweet` / 排期旁听数据（含加载期短缓冲）；仅放页面内存（`rel` / `tweets` / `convOwners` 各最多 8000 条、`tweetTexts` 最多 2000 条），纯事件驱动切号（`cookieStore` / `focus` / `visibilitychange`），不落盘、不发请求 | 改旁听字段、关系判断或原文提取 |
| `src/content/page-core.js` | 页面共享轻量底座（`document_idle` 首个加载）：单次订阅分发 `snap:<account>`、合并常驻 `MutationObserver` 为单一按需观察器（无活跃模块或后台时 `disconnect`，不跨帧缓存 `article` 归属防虚拟滚动复用错人），收敛 `isInsideQuote` / `handleOf` / `tweetIdOf` / `isDarkPage` / `showToast` / `closeMenu` 公共工具 | 改共享页面工具或 DOM 观察调度 |
| `src/content/schedule.js` | 发帖排期纯逻辑：可配置时间窗口与档位间隔（默认 `07:00–24:00` / 30 分钟档）、归档区间、硬防撞间距、中点均分 / 顺排、具体档 ±1–3 分钟微调与前后参考时间差；无 DOM / Chrome 依赖 | 改档位规则 |
| `src/content/schedule-ui.js` | X 原生排期弹窗快捷档期条与发帖弹窗（`/compose/post`）顶部时间轴：按需挂载观察器，识别排期表单（`data-testid` 优先、语义兜底与新版 `x-web` Base UI 日历弹窗）及原创/引用发帖弹窗（排除回复框与草稿箱列表），排期弹窗默认常驻展示三段式时间轴（未选档时按「现在」计算，选档后切为「本条」），发帖弹窗同步展示「现在」时间轴；点击填入日期/时间，绝不代点确认或发布 | X 改排期/发帖弹窗结构 |
| `src/content/content.js` | 账号识别、转发旁听响应、注入名次小药丸 / 关系（互 / 粉）/ 通知归属（`M`）标签（纯 DOM `createElementNS` 构造 SVG）、一次性 DOM 结构自检与扩展更新后旧页右下角轻提示；未启用账号断开观察器；X DOM 选择器集中在顶部 `SEL` | X 改页面结构 |
| `src/content/share-copy.js` | 分享菜单注入「复制原文」：受账号启用状态与 `snap:<account>.show.shareCopy` 控制，仅在点击分享按钮后的短窗口内挂载观察器；优先读 `rel.js` 原文内存（`XIRRel.tweetText`），无则退回纯 DOM 解析；不发请求 | X 改分享菜单或推文 DOM |
| `src/content/ai-tag.js` | 手动 AI 账号标记与隐藏：受 `snap:<account>.show.aiTag` 与 `aiTags` 列表控制，借用推文原生 `···` 菜单短窗口注入「标记为 AI / 取消 AI 标记」，在用户名旁挂 `AI` 小标，按开关在通知页/评论区通过 CSS 隐藏已标账号条目（不删除 React 节点），零请求 | X 改更多菜单或推文 DOM |
| `src/content/velocity.js` | 推文流速与破圈倍数角标：纯逻辑计算（15 分钟平滑、72 小时活跃窗、500 粉平滑）+ 独立内容脚本，读 `rel.js` 旁听指标内存，按 `snap:<account>.velocityConfig` 门槛低噪渲染角标，关闭时断开观察器，零请求 | 改流速/破圈算法或推文 DOM |
| `src/content/badge.css` | 时间线小药丸（8 色实心调色板）、关系/`M` 小标、排期快捷档期条、复制原文提示与旧页更新轻提示样式（弹窗共用色板） | 改内联样式 |
| `src/background.js` | Service Worker 入口：集中注册 Chrome 事件监听（`runtime.onInstalled` / `runtime.onStartup` / `alarms.onAlarm` / `runtime.onMessage`），注册 12 小时本地维护闹钟 | 增删顶级事件入口 |
| `src/bg/runtime.js` | 后台共用常量（`TICK_ALARM` / `X_TABS`）、账号启用查询、并发 `busy` 锁、串行 `serial` 队列、`updateCursor`、`board` 与 `refreshSnapshot` 快照计算 | 改锁或快照计算 |
| `src/bg/accounts.js` | 账号升级迁移（`migrateAccounts`）、会话校验 `senderAccount`、启停控制、`staleXTabs` / `hasStaleActiveXTab` 只读检测、`syncUpdateBadge` 工具栏 `↻` 角标与用户主动点击触发的 `reloadActiveXTab` | 改账号隔离或页面探测 |
| `src/bg/incremental.js` | 别人回我：通知页 / 提及页纯旁听 `handleInboundTap`（受 `tapInEnabled` 控制，零主动请求） | 改入站旁听逻辑 |
| `src/bg/outbound.js` | 我回别人：发帖实时旁听 `handleOutboundTap`（`CreateTweet` / `CreateNoteTweet`，排期开启时对非回复主帖串行刷新 `lastPostAt`）与本人主页回复栏旁听 `handleRepliesTap`（受 `tapOutEnabled` 控制，他人主页静默跳过） | 改出站旁听逻辑 |
| `src/bg/scheduled.js` | 发帖排期纯旁听与本地增量维护：受 `showSchedule` 总开关控制，零主动请求，`handleScheduledTap` 全量校准、`handlePostEvent` 增删维护 + 24 小时已发留存、`handlePostsTap` 旁听本人主页 `UserTweets` 只进不退校准 `lastPostAt` | 改排期旁听与缓存维护 |
| `src/bg/rpc.js` | `maybePrune`、`clearData`（同步清调试日志）、JSON 备份导出/安全合并恢复（`exportBackup` / `importBackup`）、72 小时调试日志导出/清空（`exportDebugLogs` / `clearDebugLogs`）与全量 `handlers` 消息路由表 | 改 RPC 消息接口 |
| `src/rank.js` | 纯函数：口径过滤 `underMyPosts`、聚合、榜单与周期全库搜索池 `ranking`、标签快照 `badgeSnapshot`、`countsFromMe`、规则默认值 `DEFAULT_RULES`（含 `showShareCopy: true`、新账号 `showSchedule: false`、`debugLog: false`、可配置排期参数）与 `cleanRules` | 改统计口径或规则范围 |
| `src/db.js` | IndexedDB 封装与 `chrome.storage.local` 键名 `keys`；同批与重读同一条按 `mergeKnown` 合并（空值不覆盖已知事实）；整表冻结缓存与异常自动重连 | 改数据模型或存储键 |
| `src/diagnostics.js` | 按需 72 小时调试日志：默认关闭、零写入；开启后按小时分键写入，受单桶（200 条）与总条数（2000 条）及字段长度上限保护，支持按账号读取与清理 `clearDiagnostics` | 改日志字段或保留期 |
| `src/ui/popup-helpers.js` | 弹窗纯函数与常量：格式化、旁听摘要、步进计算、安全主页链接/ID 展示与 `STORAGE_WATCH` | 改弹窗文案或格式化 |
| `src/ui/popup.html` / `popup.js` / `popup.css` | 弹窗「榜单」「设置」两页渲染与事件处理；固定主视图尺寸内部滚动、全套内联二次确认、滑动开关、JSON 备份恢复（弹窗自动切标签页选文件）与拍平高级设置区 | 改界面 |
| `scripts/check-contracts.mjs` / `release-check.mjs` / `pack.mjs` | 静态契约门禁（含零主动请求与零 `setInterval` 守卫）、正式分发自检、纯净发行 zip 打包 | 改工程护栏或打包 |
| `scripts/demo-data.mjs` / `popup-preview.mjs` / `render-store-assets.mjs` | 纯虚构演示数据、本地 `127.0.0.1:17322` 弹窗与页面演示预览服务、一键渲染 4 张 1280×800 展示图 | 改预览或展示图 |

## 模块隔离与工程约束

1. **接口 / DOM 隔离红线**（由 `scripts/check-contracts.mjs` 自动校验）：
   - X 接口字段与路径只能出现在 `src/x/parser.js`，旁听层 `src/content/tap.js` 与 `src/content/rel.js` 为明确例外，仅做旁听路由与内存解析，不得发请求或落盘候选数据。
   - X 页面 DOM 选择器只能出现在 `src/content/page-core.js`、`src/content/content.js`、`src/content/schedule-ui.js`、`src/content/share-copy.js`、`src/content/ai-tag.js` 与 `src/content/velocity.js`，各自在顶部 `SEL` 集中维护。
2. **零主动请求与零轮询红线**（同样受契约校验）：
   - `src/` 下除 `tap.js` 拦截包裹 `window.fetch` 外，禁止出现 `fetch(`；全仓 `src/` 禁止出现 `x-csrf-token`、内置 Bearer Token、`xir:fetch` 与 `setInterval(`。
3. **后台模块化红线**（同样受契约校验）：
   - `src/bg/*.js` 之间保持严格无环 DAG，且内部不得注册 `chrome.*.addListener`，所有监听集中于 `src/background.js`。
4. **与其他插件共存**（2026-11-13 实测 FeedSieve）：
   - 标签挂在 `[data-testid="User-Name"]` 的**最后一个子节点内部**，不直接作为它的子节点；若成为最后一个直接子节点，FeedSieve 会把自身标记塞进我们的标签里。

## 关键实现约定

- **账号识别与会话隔离**：新账号数据键为 `uid-<用户 ID>`，升级旧账号沿用原键；启用状态独立于 `tapInEnabled` / `tapOutEnabled` 旁听开关。页面层仅旁听已启用会话，切号清空页面内存缓存；每次旁听上报均经 `senderAccount` 核验 `userId` 与 `activation`。
- **规则校验单点化**：默认值、上下限与合法化集中在 `src/rank.js`（`DEFAULT_RULES`、`LIMITS`、`SCHEDULE_STEPS`、`cleanRules`）；读出与写入时统一走 `cleanRules`，「恢复默认」只重置 `topN`、`minCount`、`tiers`、`baseColor`。
- **标签渲染与显示开关**：`rank.js` `COLORS` 对应 `src/content/badge.css` `[data-xir-c]`（实心底色+固定字色，不随 X 主题变；弹窗复用该 CSS）。名次小药丸、关系小标（`互`/`粉`）与归属标（`M`）均不显示悬浮提示（规则说明集中在弹窗设置页 `?`）；推文浏览量使用纯 CSS 即时浮层显示精确查看数。`show`（`rank` / `out` / `rel` / `place` / `shareCopy` / `aiTag` / `views` / `velocity` / `schedule`）与 `scheduleConfig` 随快照下发。
- **弹窗交互约定**：小问号使用 `<button class="q" data-tip="id">` + `<div class="tip" id="id" hidden>`，由 `popup.js` 单一事件委托处理；列表行仅头像是外链，点击行其余区域展开双方最近 50 条互动明细；搜索基于当前周期全库（`allRows`），未上榜项标注「未上榜」；全部危险操作改用内联二次确认，零原生 `alert`/`confirm`。
- **扩展更新后的三处刷新提示**：不再静默调用 `chrome.tabs.reload()` 刷新用户页面，改由旧 X 页面右下角可关闭轻提示、弹窗顶部「立即刷新」按钮与扩展工具栏 `↻` 角标三处联动，仅在用户主动点击时刷新。
- **发帖排期辅助（纯旁听、零主动请求）**：由 `showSchedule` 总开关控制（新账号默认关闭），旁听 `FetchScheduledTweets` / `CreateScheduledTweet` / `DeleteScheduledTweet` 维护本地排期缓存与 24 小时已发留存；短帖 `CreateTweet`、长文 `CreateNoteTweet` 与本人主页 `UserTweets` 共同以「只进不退」方式校准 `lastPostAt`。纯档位计算在 `schedule.js`，原生表单填入在 `schedule-ui.js`。

## X.com 多页面展示矩阵与 DOM 实测基线（2026-12-16 双兼容基线）

所有页面增强均基于真实浏览器的官方 DOM 实测，坚持**顺应官方布局做最小侵入式挂载**，并由 `src/content/page-core.js` 提供**旧版 `data-testid` 与新版 `x-web`（Tailwind + Base UI）双兼容底座**。X 改版时优先核对本节再修改对应内容脚本：

### 1. 各页面展示矩阵（显示什么 / 不显示什么 / 对应脚本）

| 页面场景 | 名次小药丸 (`content.js`) | 关系 `互`/`粉` (`content.js`) | 归属 `M` (`content.js`) | AI `🤖` / 隐藏 (`ai-tag.js`) | 流速胶囊 (`velocity.js`) | 浏览量 (`views.js`) |
|---|---|---|---|---|---|---|
| **首页时间线 / 搜索 / 个人主页推文流** | ✅ 用户名行末尾（无悬浮） | ✅ 用户名行末尾（无悬浮） | ❌ 不显示 | ✅ 显示 `🤖`；`/home` 可选 CSS 隐藏 | ✅ 右上角 `···` 左侧（72h 内、≥100、非回复） | ✅ 底部操作栏点赞右侧（即时浮层看精确数） |
| **帖子详情页焦点主帖** (`/status/<id>`) | ✅ 第一行昵称+蓝标后（与右侧流速水平齐平） | ✅ 第一行昵称+蓝标后（无悬浮） | ❌ 不显示 | ✅ 显示 `🤖`（**永不隐藏主帖**） | ✅ 右上角 Grok/`···` 左侧 | ❌ **跳过**（官方时间行自带「XXX 查看」） |
| **帖子详情页评论区** (`/status/<id>`) | ✅ 用户名行末尾 | ✅ 用户名行末尾（无悬浮） | ❌ 不显示 | ✅ 显示 `🤖`；可选 CSS 隐藏回复 | ❌ 不显示（仅非回复主帖） | ✅ 底部操作栏点赞右侧（原生无浏览量时补显） |
| **通知页** (`/notifications`) | ✅ 用户名行末尾 | ✅ 用户名行末尾（无悬浮） | ✅ 我帖子下全层级回复（无悬浮） | ✅ 显示 `🤖`；可选 CSS 隐藏条目 | ❌ 通知页多为回复 | ✅ 含操作栏的推文且原生无浏览量时补显 |
| **个人主页资料卡** (`/<handle>`) | ❌ | ❌ | ❌ | ✅ 顶部资料卡用户名旁显示 `🤖`（不隐藏主页） | ❌ | ❌ |
| **原生菜单与弹窗** | — | — | — | `···` 菜单插入「标记/取消 AI」 | — | 分享菜单顶部插入「复制原文」(`share-copy.js`)；排期弹窗插入快捷档期与常驻时间轴、发帖弹窗顶部插入「现在」时间轴(`schedule-ui.js`) |

### 2. 官方 DOM 实测结构与双兼容策略

#### A. 新版 `x-web` DOM 实测结构（2026-12-16，全量移除推文/菜单/资料卡 `data-testid`）
- **推文与引用帖**：顶层推文为 `<article>`（含 `[data-post-avatar]`、`[id$="-author"]`、`[role="group"]` 或 `[data-engagement-action]`），引用帖为**嵌套 `<article>`**；通知页点赞/转发/关注卡为 `<article aria-labelledby="...">`（无操作栏、无头像标记，`tweetsOf` 自动排除）。
- **作者与时间戳**：
  - 时间线 / 推文流：作者容器为 `[id$="-author"]`（横向 flex，直接挂载小药丸/关系标避免塞进 `<a>`），时间链接为 `a[id$="-time"][href*="/status/"]`（无 `<time>` 标签）。
  - 帖子详情页焦点主帖：`<article>` 头部左侧作者块为 `div.flex.flex-col.items-start`（子 1 为昵称 + 蓝标 `<div>`，子 2 为 `@handle` 行；`findDetailAuthor` 仅排除头像 `.x-avatar`/`[data-post-avatar]` 而不误排昵称内 twemoji `<img>`；`badgeHostOf` 对 `div.flex.flex-col.items-start` 且含独立 `@handle` 行的两行焦点主帖，固定挂到子 1 昵称+蓝标行末尾，使名次小药丸/关系标与右侧流速角标、Grok/`···` 按钮保持同一水平线，绝不钻进 `<a>` 内），时间行含 `a[href*="/status/<id>"]`（无 `<time>`）与 `a[href*="/analytics"]`；右上角保留 Grok + `···` 按钮（`svg use[href="#icon-more-dots-hor"]`）。
  - 通知页与时间线虚拟列表：外层为 `<ul>` + `<li data-index="N" style="position:absolute;transform:translateY(...)">` + `<div role="article"><article role="none">...</article></div>`；隐藏 AI 条目时将 `.xir-ai-hidden` 切在 `div[role="article"]`，CSS 必须压成 `height: 1px; overflow: hidden; opacity: 0; visibility: hidden; pointer-events: none`（绝不用 `display: none`，否则 x-web 虚拟列表 `ResizeObserver` 忽略 `0px` 高度而留下数百像素大片空白）。
  - 个人主页顶部资料卡：`<main>` 内 `div.min-w-0.flex.flex-col.items-start`（子 1 为 `h1` 昵称，子 2 为 `span.flex.items-center` 含 `@handle`，排除左导航 X Logo 的 `h1 > a[href="/home"]`）；`.xir-ai-chip` 挂在子 2 `@handle` 旁。
- **底部操作栏（`[role="group"]`）**：按钮以 `[data-engagement-action="reply"|"like"|"bookmark"|"share"]` 或 `svg use[href="#icon-reply"|"#icon-heart"|"#icon-bookmark"|"#icon-share-ios"]` 识别；`.xir-views`（`flex: 1 1 0%; min-width: 0`）插入点赞槽位之后。
- **分享菜单与更多（`···`）菜单（Base UI）**：容器为 `[role="menu"][data-slot="xds-menu-content"]`（分享菜单独有 `data-share-menu` 属性）；菜单项 `[role="menuitem"][data-slot="xds-menu-item"]` 中 `span` 包裹 `<svg>`，文本在 **`div.flex-1`**（通过 `XIRPage.setMenuItemText` 修改，绝不覆写 `span` 导致图标丢失）；关闭菜单通过向 `document` 派发 `Escape` 键完成。
- **正文与媒体 DOM 回退（`share-copy.js`）**：正文为 `[id$="-text"]`，媒体图片为 `[data-engagement-action="media"] img[src]` 或 `img[src*="pbs.twimg.com/media/"]`。
- **左导航账号识别（`content.js`）**：`a[data-testid="AppTabBar_Profile_Link"]` 缺失时，回退扫描 `nav a[href^="/"]` 匹配单段 handle 并排除扩展后的 `XIRPage.RESERVED` 保留路径。

#### B. 旧版 X DOM 基线（100% 保留兼容）
- **推文头部行（`article[data-testid="tweet"]` 内）**：左侧为 `[data-testid="User-Name"]`（FeedSieve 共存规范：标签挂在 `lastElementChild` 内部），右侧为 `button[data-testid="caret"]` 及其外层横向容器。
- **底部操作栏（`[role="group"]`）**：依次为 `reply` / `retweet` / `like` / Grok / `bookmark` / 分享；`.xir-views` 插在 `like` 之后。
- **菜单与资料卡**：`[data-testid="Dropdown"]`（`#layers` 遮罩点击关闭）、个人主页 `[data-testid="UserName"]`。

### 3. `x-web` 新 UI 全链路适配协定（改任何页面/旁听能力前必核对）

为避免单点修补反复漏掉关联环节，所有涉及 `x-web` 的功能统一遵守以下 5 条架构协定：

1. **DOM 识别与引用隔离契约（`page-core.js` 单点收口）**：
   - 顶层推文一律经 `tweetsOf` / `closestTweet` 获取，自动排除嵌套引用 `<article>` 与非推文通知卡。
   - 引用隔离 `isInsideQuote(el, article, main)` 在存在嵌套 `<article>` 时，既拦截嵌套 `<article>` 内部节点，也拦截与嵌套 `<article>` 共享引用卡片外包容器的 overlay `<a href="/.../status/...">`（任意嵌套层级），同时遇到含外层 `mainAuthor` 或外层正文/操作栏标记（`[role="group"]` / `[data-engagement-action]` / `[id$="-text"]` / `[data-testid="tweetText"]`）的容器立即返回 `false`，防止头身分离布局（如详情页焦点主帖）误把外层操作栏或正文判进引用帖。
   - 严禁 `.remove()` 删除 React 管理的原生节点；隐藏类能力一律走 CSS 类（`1px` 压扁禁 `display: none`，防虚拟列表 `ResizeObserver` 留白），注入节点一律带 `.xir-*` 前缀并登记进 `page-core.js` 的 `OURS` 列表（防 `MutationObserver` 死循环）。
2. **SSR 首屏 Relay Store 按需水合契约（`tap.js` + `rel.js`）**：
   - `x-web` 个人主页、详情页与通知页硬刷新走 React 19 SSR 直接水合 Relay Store，无客户端 `fetch`。
   - 凡依赖页面内存数据的模块（`views.js` / `velocity.js` / `content.js` 关系与归属 / `ai-tag.js` 点开 `···` 补齐 `userId`）发现当前可见推文缺数据时，统一携带当前可见缺失推文 ID 列表调用 `XIRRel.requestHydrate(missingIds, { force? })`，经私有随机通道触发 `tap.js` 只读读取 Relay Store（100% 零主动网络请求、零轮询、未启用账号零读取）。
   - `rel.js` 按推文 ID 维护 8 秒短 TTL 负缓存（`hydratedAttemptAt`，切号清空），既防止缺失记录的推广/旧帖在滚动时反复扫库，又不因全局时间窗误杀同帧其他模块的不同 ID 请求；用户显式点击 `···` 菜单时传 `{ force: true }` 并在水合后立刻重算 `info`，确保菜单文案与 `userId` 准确。
   - `hydrateRelay(wantedIds)` 必须**先命中 `wantedIds`**，仅在首次冷启动或无 `wantedIds` 的全量水合时倒序补足最新 300 条（后续定向查询只提取 `wantedIds` 避免重复序列化全库）；同时完整提取顶层及 `legacy` 的 `conversation_id_str`、作者 `core` / `relationship_perspectives`（仅透传明确布尔值，绝不伪造 `false`）/ `relationship_counts.followers` / `verification.is_blue_verified` 与 `reply_to_results`（解包 `result` 及 `TweetWithVisibilityResults.tweet`）/ `reply_to_user_results`。
3. **GraphQL 载荷与接口双兼容契约（`tap.js` / `rel.js` / `parser.js`）**：
   - 同时放行 `https://api.x.com/graphql/` 与同源 `/i/api/graphql/`；`TweetWithVisibilityResults` 在主帖与 `reply_to_results.result` 中统一解包 `.tweet`；时间线信封同时兼容 camelCase 与 snake_case。
   - 每次修改前先用浏览器或本机存储核对真实载荷与 DOM 快照，同步更新本文与 `docs/x-endpoints.md`。
4. **原生菜单与弹窗挂载契约（Base UI 双兼容）**：
   - 菜单优先识别 `[role="menu"][data-slot="xds-menu-content"]`（分享菜单带 `data-share-menu`），菜单项文本写入 `div.flex-1`（保 `<svg>`），关闭统一派发 `Escape`；排期弹窗兼容 Base UI 日历 grid + 时间 listbox + 时钟子弹窗与旧版 `<select>`。
5. **防插件冲突与 SPA 切页防残留契约**：
   - 旧版用户名行标签挂在 `User-Name` 最后一个子节点内部（FeedSieve 兼容），新版 `[id$="-author"]` 直接挂载不塞进 `<a>`；每次扫描均按当前 `location.pathname` 与当前 `article` 实时校验（不跨帧缓存 DOM 归属），SPA 切页时自动清理不再适用的节点（如焦点主帖的 `.xir-views`）。
