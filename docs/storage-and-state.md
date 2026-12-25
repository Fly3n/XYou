# 存储模型与纯旁听写入机制

## IndexedDB（库 `xir`，版本 2）

两张表均以 `[account, id]` 为复合主键，靠主键去重。`src/db.js` 将整表读（`getEvents`）结果以冻结数组缓存在 Service Worker 内存中，写入、清理或清空时作废（调用方排序须先复制）；数据库连接关闭或版本变化时自动重连。`putEvents` 同批次及重读同一条时均调用 `mergeKnown`：新响应里的 `null` / 空串不覆盖已有的根帖归属、正文、头像等已知事实。

### 表 `events`（别人回我）

| 字段 | 含义 |
|---|---|
| `id` | 回复帖子 ID |
| `actor_id` / `actor_handle` / `actor_name` / `actor_avatar` | 回复者身份与头像 |
| `created_at` | 毫秒时间戳 |
| `target_post_id` | 被回复的帖子 ID（我的帖子或评论） |
| `conversation_id` | 对话根帖 ID |
| `root_mine` | 根帖是否属于我：`true` / `false` / `null`（该页未带出时） |
| `text` | 去掉开头 `@`、最多 100 字的摘要；拿不到为空串（2026-11-14 前入库无此字段） |

表内保留直接回复我的记录（含二/多级与 `root_mine === false`），算榜时由 `rank.js` `underMyPosts` 严格按一级直接回复过滤（`root_mine === true` 且 `target_post_id === conversation_id`）；通知列表小 `M` 则由 `replyPlaces` 单独结合 `myConversations` 识别我帖子下的全层级回复（含二/三级），改口径无需重抓。

### 表 `out`（我回别人）

| 字段 | 含义 |
|---|---|
| `id` | 我的回复帖子 ID |
| `created_at` | 毫秒时间戳 |
| `reply_to_id` | 直接回复的帖子 ID；等于 `conversation_id` 即直接评论根帖（`countsFromMe` 仅算此类） |
| `to_user_id` | 直接回复的对象 ID |
| `root_user_id` | 对话根帖作者 ID（`null` 表示该页未带出根帖；第一层必有） |
| `root_handle` | 根帖主人 `@ID`（用于全库搜索与备份显示） |
| `conversation_id` | 对话根帖 ID |
| `own` | 我在自己帖子下的回复标记为 `true`：不计数、不计入导出提示条数，仅作通知列表小 `M` 对话归属旁证（JSON 备份完整保留以保证恢复后 `M` 归属一致） |
| `text` | 内容摘要 |

### 90 天保留与清理

两张表仅保留最近 90 天（`rank.js` `KEEP_DAYS`），由后台每 12 小时一次的 `tick` 本地维护闹钟调用 `maybePrune` 执行（每天最多清一次，多账号 `Promise.allSettled` 互不拖垮）；清掉过期数据后记 `cursor.prunedAt`。最早数据满 80 天（`WARN_DAYS`）且未清理过时弹窗上方红字提示备份，清理过后转为灰色小字提示。量级参考：单条约 300–500 字节，一周 1 万条回复的量级下，90 天约 13 万条、约 50 MB，全表读取约数百毫秒。

## `chrome.storage.local` 键设计（`src/db.js` `keys`）

| 键 | 内容 |
|---|---|
| `accounts` | `{ [dataKey]: { handle, userId, enabled, activation } }`；以 `userId` 为唯一身份基准 |
| `settings:<账号>` | `{ tapInEnabled, tapOutEnabled, windowDays, topN, minCount, tiers: [{ min, color }], baseColor, showRank, showRel, showPlace, showShareCopy, showAiTag, aiHideHome, aiHideNotifications, aiHideReplies, aiExcludeBoard, showViews, viewsFormat, showVelocity, showSchedule, scheduleStartHour, scheduleEndHour, scheduleStepMin, schedulePriorityWindows, debugLog }` |
| `aiTags:<账号>` | `{ [userId]: { userId, handle, name, taggedAt } }`：用户手动标记的 AI 账号本机名单（按数字 `userId` 索引，不受 90 天清理影响，随 JSON 备份导出与合并恢复） |
| `userMeta:<账号>` | `{ [userId]: { blue?: boolean, rel?: 'mutual' \| 'fan' \| 'following' \| 'none', at: number } }`：互动库内成员的蓝 V 与关注关系状态缓存（由通知页旁听与全站浏览旁听增量校准，明确新值覆盖旧值、空值不覆盖已知事实，不存路人，清空账号数据时同步清除） |
| `cursor:<账号>` | `{ newestId, earliestTs, lastPruneAt, prunedAt, inLastTapAt, inLastTapCounts, outLastTapAt, outLastTapCounts }`（老账号升级可能保留历史 `out.lastAt` 供「有啥显示啥」兼容判断） |
| `scheduled:<账号>` | `{ items, recentSent, syncedAt }`：已排期列表本地缓存（`items` 为待发、`recentSent` 为近 24 小时已到点发出的排期，纯旁听增量维护，零主动请求） |
| `lastPostAt:<账号>` | 最近一次本人原创/引用主帖时间戳（由 `CreateTweet` / `CreateNoteTweet` 与本人主页 `UserTweets` 旁听以只进不退方式维护，不含回复评论） |
| `snap:<账号>` | 标签快照 `{ at, windowDays, show, scheduleConfig, aiTags, users }`；内容不变不写入 |
| `alert:<账号>` | 最近一次异常提示，用户关闭后移除 |
| `domWarning:<账号>` | 内容脚本结构自检异常标记 |
| `diagnostics:<小时>` | 按需开启的 72 小时调试日志（`settings:<账号>.debugLog === true` 时才写入；单桶最多 200 条、总计最多 2000 条，过期或清空账号数据时同步清理，`src/diagnostics.js`） |

## 纯旁听收集流程（100% 零主动请求）

- **别人回我（`tapInEnabled`，默认开启）**：
  - `tap.js` → `rel.js` → `content.js` 捕获 X 页面自身发出的 `NotificationsTimeline` GET 响应，发往 `xir:inbound:tap` → `handleInboundTap`；关闭 `tapInEnabled` 时静默跳过不写库。
  - `Mentions` 严格按 `parseMentions` 校验，`All` / `Verified` 允许跳过点赞/关注等非帖子条目并记录 `nonTweetEntries` / `nonTweetKinds`。结果按主键去重写入 `events` 表，更新 `cur.inLastTapAt` / `cur.inLastTapCounts` / `cur.newestId` / `cur.earliestTs`，有新增时立即刷新快照。
- **我回别人（`tapOutEnabled`，默认开启）**：
  - **发帖实时旁听**：`CreateTweet` / `CreateNoteTweet` 响应经 `xir:outbound:tap` → `handleOutboundTap` 处理。原创/引用主帖（`reason === 'not_reply'`）在 `showSchedule` 开启时通过 `serial()` 以只进不退方式刷新 `lastPostAt`（不受 `tapOutEnabled` 影响）；回复事件在 `tapOutEnabled` 开启时写入 `OUT` 表，更新 `cur.outLastTapAt` / `cur.outLastTapCounts`，有新增时刷新快照。
  - **本人回复栏旁听**：`UserRepliesTimeline` / `UserTweetsAndReplies` GET 响应经 `xir:replies:tap` → `handleRepliesTap` 处理，先核验 URL 中 `variables.userId === me.userId`（他人主页静默跳过），调用 `parseMyReplies` 写入 `OUT` 表并更新 `cur.outLastTapAt` / `cur.outLastTapCounts`。
- **发帖排期旁听（`showSchedule`，新账号默认关闭）**：
  - `FetchScheduledTweets` 经 `xir:scheduled:tap` → `handleScheduledTap` 做全量校准，同时将已到点的旧排期归档入 `recentSent`（保留 24 小时）；
  - `CreateScheduledTweet` / `DeleteScheduledTweet` 经 `xir:postEvent` → `handlePostEvent` 增量增删；
  - 本人主页「帖子」栏 `UserTweets` 经 `xir:posts:tap` → `handlePostsTap` 核验 `variables.userId === me.userId` 后提取最新本人原创/引用主帖时间（跳过置顶、转推、回复），以只进不退方式校准 `lastPostAt`。
- **显示口径（有啥显示啥）**：
  - `board()`、`refreshSnapshot()` 与弹窗 `renderBoardPage()` 只要 `OUT` 表存在任一条非 `own` 记录，或 `cur.outLastTapAt` / 历史 `cur.out?.lastAt` 存在，即在榜单与时间线标签按当前 `windowDays` 聚合展示「我回 N」；仅当三者皆无时显示「—」。

## 并发与串行控制（`src/bg/runtime.js`）

- **`serial(fn)`**：串行队列，保护 `accounts`、`cursor:<账号>`、`settings:<账号>`、`scheduled:<账号>`、`lastPostAt:<账号>` 的读改写，防止并发覆盖。
- **`tryAcquireBusy()` / `releaseBusy()`**：清空数据（`clearData`）与备份恢复（`importBackup`）之间的互斥锁。
