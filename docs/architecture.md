# 架构与模块职责

Chrome Manifest V3 插件，无构建步骤，零运行时依赖，Service Worker 与弹窗使用原生 ESM，内容脚本按经典脚本注入。

## 数据流

```text
弹窗(popup) ──消息──▶ 后台(background.js + src/bg/*) ──tabs.sendMessage──▶ x.com 内容脚本(content.js)
                         │                                                     │ 调 fetcher.js 用页面会话发请求
                         │◀────────── 原始 JSON ───────────────────────────────┘
                         │ parser.js 解析 → db.js 入库(IndexedDB)
                         │ rank.js 算榜 → 快照写入 chrome.storage.local
                         ▼
内容脚本监听 storage 变化，读快照，在用户名旁画标签（不发请求）
```

请求必须从已登录的 `x.com` 页面里发出：同源、自带会话 cookie，`ct0` 可从 `document.cookie` 读到，因此无需 `cookies` 权限。必须存在同一已启用账号的登录页面；无匹配页面时该账号任务等待，页面上线发送 `xir:hello` 后恢复闹钟。

## 文件职责

| 文件 / 目录 | 职责 | 何时改 |
|---|---|---|
| `src/x/fetcher.js` | 抓取层：接口路径、参数、请求头；`fetchMentions` / `fetchMyReplies` 均返回 `{ ok, status, body, rateResetAt, userId, error }` 不抛异常；`own` 集合上限 500 | X 改接口 |
| `src/x/parser.js` | 解析层：`parseMentions`、`parseNotificationsTap`、`parseMyReplies`、`parseCreatedReply`、`parseScheduledTweets`、`parseScheduledCreate`、`parseScheduledDelete`、`repliesTapTargetUserId` / `repliesTapHasCursor`；结构不符抛 `ParseError` | X 改返回结构 |
| `src/x/mentions-diagnostics.js` | 提及诊断：裁剪请求与响应为条件指纹、帖子编号与时间线结构，不保存完整地址、游标或正文 | X 改提及返回结构或排查漏收 |
| `src/content/tap.js` | 页面脚本环境（`world: MAIN`、`document_start`）旁听层：在 `document_start` 缓存原生事件与 JSON 引用，包住 XHR / `fetch`，经页面加载时协商的随机通道名通过 `document` `CustomEvent` 传给 `rel.js`（握手完成后立即发 `{ ack: 1 }` 摘除引导监听，不走全局 `window.postMessage` 广播），并附带通知页/个人回复栏旁听元数据；吞掉全部异常，不改请求/返回 | X 改页面请求方式 |
| `src/content/rel.js` | 解析旁听数据里的关注关系、帖子归属、推文完整原文（`note_tweet` / 外链展开 / 媒体直链）、请求模板（`tplKind`）、通知页/个人回复栏/`CreateTweet` 旁听数据（含加载期短缓冲）与排期事件；仅放页面内存（`rel` / `tweets` 各最多 8000 条、`tweetTexts` 最多 2000 条），不落盘、不发请求 | 改旁听字段、关系判断或原文提取 |
| `src/content/schedule.js` | 发帖排期纯逻辑：07:00–24:00 半小时档、±15 分钟归档、25 分钟硬防撞、中点均分 / 30–40 分钟顺排、具体档 ±1–3 分钟微调与前后参考时间差；无 DOM/Chrome 依赖 | 改档位规则 |
| `src/content/schedule-ui.js` | X 原生排期弹窗快捷档期条：找原生表单（`data-testid` 优先、语义兜底）、上下空档切换、左右分栏前后参考卡、展示占用并点击填入日期/时间，不代点确认或发布 | X 改排期弹窗结构 |
| `src/content/content.js` | 账号识别、代发请求、注入名次/关系/`M` 标签（纯 DOM `createElementNS` 构造 SVG）、上报接口模板与通知页/`UserRepliesTimeline`/`CreateTweet` 及排期旁听响应（过滤自身主动请求）；X DOM 选择器集中在顶部 `SEL` | X 改页面结构 |
| `src/content/share-copy.js` | 分享菜单注入「复制原文」：受账号启用状态与 `snap:<account>.show.shareCopy` 独立开关控制，优先读 `rel.js` 原文内存（`XIRRel.tweetText`），无则退回纯 DOM 解析；纯 DOM `createElementNS` 构造图标，不发消息、不发请求 | X 改分享菜单或推文 DOM |
| `src/background.js` | Service Worker 入口：初始化与集中注册 Chrome 事件监听（`storage.onChanged` 独立桥接挂点、`runtime.onInstalled`/`runtime.onStartup`/`alarms.onAlarm`/`runtime.onMessage`） | 增删顶级事件入口 |
| `src/bg/runtime.js` | 后台公共常量 `PACE`、模拟真人停顿函数（`humanIncDelay`/`humanBackfillDelay`/`humanBatchPages`）、并发 `busy` 锁、串行 `cursor` 队列、`board` 与快照节流计算 | 调风控节奏或锁 |
| `src/bg/alarms.js` | 按账号命名闹钟清理、重试与恢复未完成的手动任务（`job:` / 手动 `inc:` / 手动 `out:`），清理历史遗留的自动定时闹钟 | 改闹钟恢复条件 |
| `src/bg/accounts.js` | 账号升级迁移、会话校验 `senderAccount`、启停控制、`hasVisiblePage` 前台检查、`hasStaleActiveXTab` 只读检测（不自动刷新用户页面） | 改账号隔离或页面探测 |
| `src/bg/transport.js` | `fetchViaTab`、`recordRateLimit`/`clearRateLimit` 账号级 429 退避、账号异常硬熔断、提及 `pull` 入库与诊断记录 | 改请求退避或入库流程 |
| `src/bg/backfill.js` | 别人回我手动长窗口回填状态机（启动含 10 分钟手动冷却、逐页、暂停、恢复、唤醒） | 改回填流程 |
| `src/bg/incremental.js` | 别人回我通知页/提及页旁听收集 `handleInboundTap`（受 `tapInEnabled` 控制），以及手动 `≤ 24h` 轻量补读（落盘 `incRunning` / `incResume` 进度供弹窗展示） | 改入站旁听或手动增量逻辑 |
| `src/bg/outbound.js` | 我回别人发帖实时旁听 `handleOutboundTap`（排期开启时对非回复主帖刷新 `lastPostAt`）与本人主页回复栏旁听 `handleRepliesTap`（受 `tapOutEnabled` 控制），以及手动补读（`syncOut` / `syncOutNow`，模板缺失不扣冷却） | 改出站旁听或手动同步策略 |
| `src/bg/scheduled.js` | 发帖排期纯旁听与本地增量维护：受 `showSchedule` 总开关控制，零主动请求，`xir:scheduled:tap` 全量校准与 `xir:postEvent` 增删维护 + 24 小时已发留存 | 改排期旁听与缓存维护 |
| `src/bg/rpc.js` | `maybePrune`、`clearData`（同步清诊断日志）、`dismissAlert`、双路手动补读与全量 `handlers` 消息路由表（`getState` 返回 `online` / `visibleOnline` / `stalePage`） | 改 RPC 消息接口 |
| `src/rank.js` | 纯函数：口径过滤 `underMyPosts`、聚合、榜单、标签快照、`countsFromMe`、规则默认值 `DEFAULT_RULES`（含 `showShareCopy: true`、新账号 `showSchedule: false`）与 `cleanRules` | 改统计口径或规则范围 |
| `src/db.js` | IndexedDB 封装与 `chrome.storage.local` 键名 `keys`；重读同一条按 `mergeKnown` 合并；整表冻结缓存 | 改数据模型或存储键 |
| `src/diagnostics.js` | 本机诊断日志按小时分键静默写入，保留最近 48 小时并限制单桶/总条数与大数组长度，支持按账号清理 `clearDiagnostics` | 改日志字段或保留期 |
| `src/ui/popup-helpers.js` | 弹窗纯函数与常量：格式化、状态文案（含两路任务阶段 `inTaskPhase` / `inIncStatusText` / `outTaskState`）、安全主页链接/ID 展示与防公式注入 CSV 导出构造 | 改弹窗文案或导出格式 |
| `src/ui/popup.html` / `popup.js` / `popup.css` | 弹窗「榜单」「设置」两页渲染与事件处理；全套内联二次确认、滑动开关、对称补读双按钮、拍平高级设置区；引入 `badge.css` 共用色板 | 改界面 |
| `src/snapshot.js` / `src/ui/snapshot.*` | 只读本机诊断快照页：把 `chrome.storage.local` 与 IndexedDB 合成 JSON 手动导出，在高级设置区提供入口 | 改快照格式 |
| `src/bridge.js` | 独立维护期本机数据桥（仅在 `src/background.js` 挂接，`manifest.json` 无 `127.0.0.1` 权限时自动禁用，`npm run pack` 自动剥离） | 改开发数据通道 |
| `scripts/live-bridge.mjs` / `install-bridge.mjs` | 回环 HTTP 接收器（写 `.local/xir-live.json` 与摘要）及用户级 LaunchAgent 启停 | 改本机桥服务 |
| `scripts/check-contracts.mjs` / `release-check.mjs` / `pack.mjs` / `popup-preview.mjs` | 静态契约门禁、正式分发自检、纯净发行 zip 打包、弹窗本地 mock 预览服务 | 改工程护栏或预览 |

## 模块隔离与工程约束

1. **接口/DOM 隔离红线**（由 `scripts/check-contracts.mjs` 自动校验）：
   - 主动请求 X 接口字段与路径只能出现在 `src/x/fetcher.js`、`src/x/parser.js`、`src/x/mentions-diagnostics.js`；旁听层 `src/content/tap.js` 与 `src/content/rel.js` 为明确例外，仅做旁听路由与内存解析，不得发请求或落候选数据。
   - X 页面 DOM 选择器只能出现在 `src/content/content.js`、`src/content/schedule-ui.js` 与 `src/content/share-copy.js`，各自在顶部 `SEL` 集中维护本功能用到的选择器。
2. **后台模块化红线**（同样受契约校验）：
   - `src/bg/*.js` 之间保持严格无环 DAG，且内部不得注册 `chrome.*.addListener`，所有监听集中于 `src/background.js`。
3. **与其他插件共存**（2026-11-13 实测 FeedSieve）：
   - 标签挂在 `[data-testid="User-Name"]` 的**最后一个子节点内部**，不直接作为它的子节点；若成为最后一个直接子节点，FeedSieve 会把自身标记塞进我们的标签里。

## 关键实现约定

- **账号识别与会话隔离**：新账号数据键为 `uid-<用户 ID>`，升级旧账号沿用原键；启用状态独立于 `tapInEnabled` / `tapOutEnabled` 旁听开关。页面层仅旁听已启用会话，切号清空页面缓存；主动请求前及响应后均校验会话 `userId` 与 `activation`。
- **两个范围与向后兼容**：`windowDays`（`WINDOWS = [7, 15, 30, 60, 90]`）控制榜单、「我回 N」、时间线标签和汇总；`initDays`（`INIT_WINDOWS = [7, 15]`）只管点击「补历史」时回溯多远，旧设置里的 `30` 由 `cleanRules` 平滑降级为 `15`。`getSettings` 故意不从 `DEFAULT_SETTINGS` 补 `initDays`，以便 `cleanRules` 为 0.11.0 之前无此字段的设置沿用当时的 `windowDays`。
- **规则校验单点化**：默认值、上下限与合法化集中在 `src/rank.js`（`DEFAULT_RULES`、`LIMITS`、`cleanRules`）；读出时统一走 `cleanRules`，「恢复默认」只重置 `topN`、`minCount`、`tiers`、`baseColor`。
- **标签渲染与显示开关**：`rank.js` `COLORS` 对应 `src/content/badge.css` `[data-xir-c]`（实心底色+固定字色，不随 X 主题变；弹窗复用该 CSS）。名次标签不带自定义悬浮详情，关系/`M` 小标保留原生 `title`。`showRank` / `showOut` / `showRel` / `showPlace` / `showShareCopy` / `showSchedule` 随快照 `show` 字段下发。
- **弹窗交互约定**：小问号使用 `<button class="q" data-tip="id">` + `<div class="tip" id="id" hidden>`，由 `popup.js` 单一事件委托处理；列表行仅头像是外链，点击行其余区域展开双方回复时间与摘要预览；导出均在弹窗本地生成防公式注入 CSV；全部危险操作改用内联二次确认，零原生 `alert`/`confirm`。
- **扩展更新后的页面提示**：不再静默调用 `chrome.tabs.reload()` 刷新用户页面，改为弹窗打开时经 `hasStaleActiveXTab()` 只读探测前台 X 页版本并在顶部提示手动刷新。
- **发帖排期辅助（纯旁听、零主动请求）**：由 `showSchedule` 总开关控制（新账号默认关闭），旁听 `FetchScheduledTweets` / `CreateScheduledTweet` / `DeleteScheduledTweet` 维护本地排期缓存与 24 小时已发留存；原创/引用主帖仅在排期开启时刷新 `lastPostAt`。纯档位计算在 `schedule.js`，原生表单填入在 `schedule-ui.js`。
