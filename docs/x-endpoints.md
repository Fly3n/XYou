# X 旁听接口结构与已知未知

最后核对日期：2026-12-07（全插件 100% 零主动网络请求，仅旁听 X 网页自身已加载的响应；每次实测得出新结论时同步更新本文档与 `docs/product.md`）。

## 已确认旁听接口

### 1. 通知与提及时间线（`NotificationsTimeline`）

- X 网页版读通知（全部 / 提及 / 已认证）发送 `GET /i/api/graphql/<id>/NotificationsTimeline?variables=...&features=...`，变量包含 `timeline_type`（`All` / `Mentions` / `Verified`）与可选 `cursor`。
- 返回路径为 `data.viewer_v2.user_results.result.notification_timeline.timeline.instructions`，条目为 `TimelineTimelineItem`，帖子在 `itemContent.tweet_results.result`（含 `TweetWithVisibilityResults` 解包），`legacy` 字段包含 `id_str`、`user_id_str`、`in_reply_to_*`、`conversation_id_str`。
- `parseNotificationsTap` 对 `Mentions` 维持严格校验；对 `All` / `Verified` 允许跳过点赞、关注等非帖子通知条目。
- **提及短时延迟实测（2026-11-21）**：X 提及时间线本身可能存在十几分钟级短时滞后，属平台侧延迟而非解析漏收。
- **历史兼容**：`parseMentions` 同时保留旧版 REST `globalObjects` + `timeline.instructions` 结构解析与测试覆盖。

### 2. 本人主页「回复」栏（`UserRepliesTimeline` / `UserTweetsAndReplies`）

- 浏览 X 个人主页「回复」栏时，页面发送 `GET /i/api/graphql/<id>/UserRepliesTimeline?variables=...&features=...`（旧名曾为 `UserTweetsAndReplies`，`tap.js` 的 `^User\w*Replies` 兼容匹配）。
- 后台 `handleRepliesTap` 通过 `repliesTapTargetUserId(url)` 校验 `variables.userId === me.userId`，浏览他人主页时静默跳过。
- 返回结构在对话模块中带出我发出的回复，但深层回复不一定带出根帖（2026-11-19 实测 63 条深层回复仅约一半可直接认出根帖作者），因此「我回 N」口径定为只统计直接回复根帖的第一层（`reply_to_id === conversation_id`）；我在自己帖子下的回复标记 `own: true` 仅作通知列表 `M` 归属旁证。

### 3. 网页发帖与发回复实时旁听（`CreateTweet` / `CreateNoteTweet`）

- **短帖 / 短回复（`CreateTweet`，2026-11-23 真实账号实测通过）**：`parseCreatedReply` 读取 `data.create_tweet.tweet_results.result`（含 `TweetWithVisibilityResults` 解包）。
- **长文 / 长回复（`CreateNoteTweet`，v0.53.1 新增，待真实账号复测确认）**：兼容读取 `data.notetweet_create.tweet_results.result` 与 `data.create_note_tweet.tweet_results.result`，优先提取 `note_tweet.note_tweet_results.result.text` 摘要。
- 非回复（无 `in_reply_to_status_id_str`）在发帖排期开启时刷新 `lastPostAt`；回复在 `tapOutEnabled` 开启时直接写入 `OUT` 表。

### 4. 本人主页「帖子」栏（`UserTweets`，v0.54.0 新增）

- 仅当发帖排期总开关（`showSchedule`）开启时，`tap.js` → `rel.js` → `content.js` → `handlePostsTap` 旁听 `GET .../UserTweets`。
- 先校验 `variables.userId === me.userId`（他人主页静默跳过），再由 `parseMyLatestPost` 跳过置顶（`TimelinePinEntry`）、纯转推、回复评论与他人帖子，提取最新本人原创/引用主帖时间戳，以「只进不退」方式校准 `lastPostAt`（用于补漏手机端等外部设备发出的主帖）。

### 5. 发帖排期相关接口（`FetchScheduledTweets` / `CreateScheduledTweet` / `DeleteScheduledTweet`）

- 仅当 `showSchedule` 开启时由 `scheduled.js` 旁听处理，零主动请求：
  - `FetchScheduledTweets`：`parseScheduledTweets` 读取 `scheduled_tweet_list`，兼容秒/毫秒 `execute_at`，全量校准待发列表并保留近 24 小时已到点条目到 `recentSent`；
  - `CreateScheduledTweet` / `DeleteScheduledTweet`：`tap.js` 同时截取请求体与响应体（上限 200 KB），`parseScheduledCreate` / `parseScheduledDelete` 增量增删本地缓存。

### 6. 页面关系、归属与完整原文旁听（`rel.js`，纯内存不落盘）

- 旁听页面常规时间线与详情接口，内存中提取：
  - 关注关系：`relationship_perspectives.following / followed_by` 与旧 `legacy` 字段；
  - 帖子归属：对话根帖与一级回复的作者 ID（`convOwners`）；
  - 推文完整原文：`article.article_results`、`note_tweet.note_tweet_results`、`legacy.full_text`、`entities.urls`、`quoted_status_permalink` 与 `extended_entities.media`（视频取最高码率 mp4）。

## 未确认 / 待实测清单

1. **长文发帖 `CreateNoteTweet` 真实返回载荷**：已在 `parser.js` 兼容 `notetweet_create` / `create_note_tweet` 两种根键，待开启 72 小时调试日志在真实账号发长文后复测确认。
2. **本人主页 `UserTweets` 旁听补漏**：已实现并覆盖单元测试，待开启 72 小时调试日志在真实账号打开本人主页后复测确认 `scheduled_posts_tap` 校准效果。
3. **关系 / `M` 旁听字段兼容性**：`relationship_perspectives` 与旧 `legacy` 字段如遇 X 改版，仅不显示小标，不影响榜单。
4. **排期快捷档期弹窗兼容**：真实排期弹窗的选择器兼容性、日期联动与填入效果需随实际反馈调整。
5. **通知页「全部」（`timeline_type: "All"`）折叠形态**：若 X 对密集回复出现折叠摘要条目，可通过开启 72 小时调试日志导出 `inbound_tap` 事件核对 `nonTweetKinds` 与 `decisions`。
6. **X 发版导致的结构变更**：接口解析失败时不静默吞错或冒充空结果，结构不符即记录异常或提示用户。
