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
| `src/content/schedule-ui.js` | X 原生排期弹窗快捷档期条：按需挂载观察器，识别原生表单（`data-testid` 优先、语义兜底）、上下空档切换、三段式时间轴、点击填入日期/时间，绝不代点确认或发布 | X 改排期弹窗结构 |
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
- **标签渲染与显示开关**：`rank.js` `COLORS` 对应 `src/content/badge.css` `[data-xir-c]`（实心底色+固定字色，不随 X 主题变；弹窗复用该 CSS）。名次标签不带自定义悬浮详情，关系/`M` 小标保留原生 `title`。`show`（`rank` / `out` / `rel` / `place` / `shareCopy` / `schedule`）与 `scheduleConfig` 随快照下发。
- **弹窗交互约定**：小问号使用 `<button class="q" data-tip="id">` + `<div class="tip" id="id" hidden>`，由 `popup.js` 单一事件委托处理；列表行仅头像是外链，点击行其余区域展开双方最近 50 条互动明细；搜索基于当前周期全库（`allRows`），未上榜项标注「未上榜」；全部危险操作改用内联二次确认，零原生 `alert`/`confirm`。
- **扩展更新后的三处刷新提示**：不再静默调用 `chrome.tabs.reload()` 刷新用户页面，改由旧 X 页面右下角可关闭轻提示、弹窗顶部「立即刷新」按钮与扩展工具栏 `↻` 角标三处联动，仅在用户主动点击时刷新。
- **发帖排期辅助（纯旁听、零主动请求）**：由 `showSchedule` 总开关控制（新账号默认关闭），旁听 `FetchScheduledTweets` / `CreateScheduledTweet` / `DeleteScheduledTweet` 维护本地排期缓存与 24 小时已发留存；短帖 `CreateTweet`、长文 `CreateNoteTweet` 与本人主页 `UserTweets` 共同以「只进不退」方式校准 `lastPostAt`。纯档位计算在 `schedule.js`，原生表单填入在 `schedule-ui.js`。

## X.com 页面 DOM 实测记录（2026-12-15）

供内容脚本（`content.js` / `velocity.js` / `views.js` / `ai-tag.js` / `share-copy.js`）做最小侵入式挂载与排障核对，X 改版后优先更新此处再动代码：

- **推文头部行（`article[data-testid="tweet"]` 内）**：
  - 整行容器为横向 `div`（`display: flex; flex-direction: row; justify-content: space-between`），下含 **2 个直接子块**：
    1. 左侧：`User-Name` 容器（`display: flex; flex-direction: row`），内含昵称、`@handle`、时间链接及我们的名次小药丸 / 关系小标 / AI 标；
    2. 右侧：操作按钮容器（`display: flex; flex-direction: column; flex-shrink: 0; margin-left: 8px`）。**Grok 按钮已从右上角迁至底部操作栏**，当前右上角通常仅剩 `button[data-testid="caret"]`（`···`）单个按钮，其外层逐级包裹多层单子节点 `row` / `column` `flex-shrink: 0` 容器。
  - **流速角标挂载约定**：直接挂载在 `caret` 向上最近的不含 `User-Name` 且非纵向 flex 的横向容器内（插在 `caret` 分支之前），绝不依赖 `children.length >= 2`；确保无论右上角是否只有 `···` 一个按钮，流速角标都稳定贴在右上角 `···` 左侧，不漂移到 `User-Name` 末尾。
- **推文底部操作栏（`[role="group"]`）**：
  - 容器为横向 `div[role="group"]`（`display: flex; flex-direction: row; justify-content: space-between`），原生依次包含 **6 个直接子槽位**：
    1. `reply`（`flex-grow: 1`）
    2. `retweet`（`flex-grow: 1`）
    3. `like` / `unlike`（`flex-grow: 1`）
    4. **Grok 操作**（`flex-shrink: 0; margin-right: 8px`，从原右上角迁入）
    5. `bookmark` / `removeBookmark`（`flex-shrink: 0; margin-right: 8px`）
    6. 分享帖子（`flex-shrink: 0`）
  - **浏览量挂载约定**：在 `like` 槽位之后、Grok/书签槽位之前插入 `div.xir-views`（`display: flex; flex: 1 1 0%`），与 `reply`/`retweet`/`like` 四槽精确等宽；帖子详情页（`/status/<id>`）焦点主帖已在官方时间行自带「XXX 查看」，直接跳过不注入。
