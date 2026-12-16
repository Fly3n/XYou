# X 旁听接口结构与已知未知

最后核对日期：2026-12-16（全插件 100% 零主动网络请求，仅旁听 X 网页自身已加载的响应；每次实测得出新结论时同步更新本文档与 `docs/product.md`）。

## 2026-12-16 新版前端（`x-web`）接口迁移与双兼容实测结论

2026-12-16 实测确认 X 网页版新前端（`x-web`）已将 GraphQL 流量整体切换至独立域名与新载荷结构；插件所有旁听入口（`tap.js`、`rel.js`、`parser.js` 及后台处理器）均保持 **新版 `x-web` + 旧版 `/i/api/graphql/` 双兼容**：

- **域名与路径**：由同源 `/i/api/graphql/<hash>/<OpName>` 迁至跨域 `https://api.x.com/graphql/<hash>/<OpName>`（通过 `window.fetch` 发出）。`tap.js` 同时匹配两类路径，并在记录 `notifUrl` / `repliesUrl` / `postsUrl` 时仅放行 `location.origin` 与 `https://api.x.com`。
- **首屏水合差异**：`window.__INITIAL_DATA__` 仅含基础元数据（`viewerId` / `viewerScreenName` 等），不含时间线/帖子数据；`/home` 首屏由客户端 `fetch` 拉取 `HomeTimeline`；`/notifications` 与个人主页（`/<handle>`）硬刷新首屏由 React 19 SSR 流式输出并直接水合进页面 Relay Store（无客户端 `fetch`），切换标签或滚动翻页才会触发客户端 `window.fetch`。对此，当已启用账号开启「推文浏览量」或「推文流速角标」且页面存在缺指标的推文时，`rel.js` 通过私有通道按需通知 `tap.js` 只读同步一次页面已有 Relay Store 中的推文指标（100% 零主动网络请求、零轮询）。
- **新版 Tweet 结构（`__typename: "Tweet"` 或 `TweetWithVisibilityResults.tweet`）**：
  - 编号：`rest_id`（`legacy.id_str` 与 `legacy.user_id_str` 已移除）。
  - 正文与时间：`details: { created_at_ms, full_text, display_text_range, ... }` 替代 `legacy.created_at` / `legacy.full_text` / `legacy.display_text_range`；`legacy` 收缩为 `{ conversation_id_str, entities, lang, possibly_sensitive, quoted_status_permalink? }`。
  - 回复关系：`reply_to_results: { rest_id }` 替代 `legacy.in_reply_to_status_id_str`；`reply_to_user_results: { rest_id, result: { rest_id, core: { screen_name } } }` 替代 `legacy.in_reply_to_user_id_str` 与 `in_reply_to_screen_name`。
  - 指标与实体：`views.count`（不变）；`counts: { bookmark_count, favorite_count, quote_count, reply_count, retweet_count }`；`url_entities` 替代 `legacy.entities.urls`；`media_entities2` 替代 `legacy.extended_entities.media`；`quoted_tweet_results` 替代 `quoted_status_result`；`note_tweet.note_tweet_results.result` 路径不变。
- **新版 User 结构（`core.user_results.result`，无 `user.legacy`）**：
  - `rest_id`、`core: { name, screen_name }`、`avatar: { image_url }`；
  - `relationship_perspectives: { blocking, followed_by, following, muting }`（另含顶层 `is_following: boolean`）；
  - `relationship_counts: { followers, following }` 替代 `legacy.followers_count`；
  - `verification: { is_blue_verified }` 替代顶层 `is_blue_verified`。
- **新版时间线信封（snake_case + `__typename`）**：
  - `entry_id`（替代 `entryId`）、`client_event_info`（替代 `clientEventInfo`）、`cursor_type`（替代 `cursorType`）；
  - 指令类型使用 `__typename`（如 `TimelinePinEntry`、`TimelineAddEntries`，替代 `type`）；
  - 条目类型使用 `itemContent.__typename`（`TimelineTweet` / `TimelineNotification`，无 `itemType`），非帖子通知图标改为 `itemContent.icon`（替代 `notification_icon`）。

## 已确认旁听接口

### 1. 通知与提及时间线（`NotificationsTimeline`）

- **新版 `x-web`**：`GET https://api.x.com/graphql/<hash>/NotificationsTimeline?variables=...`，URL 变量为驼峰 `timelineType`（`All` / `Priority` / `Mentions`）、`count`、`cursor`；路径 `data.viewer_v2.user_results.result.notification_timeline.timeline.instructions`，信封与帖子字段按上述新版结构。
- **旧版兼容**：`GET /i/api/graphql/<id>/NotificationsTimeline?variables=...`，变量 `timeline_type`（`All` / `Mentions` / `Verified`），`legacy` 全量字段；`parseMentions` 同时保留旧版 REST `globalObjects` + `timeline.instructions`。
- `parseNotificationsTap` 对 `Mentions` 维持严格校验；对 `All` / `Priority` / `Verified` 允许跳过点赞、关注等非帖子通知条目并输出去敏类型清单。
- **提及短时延迟实测（2026-11-21）**：X 提及时间线本身可能存在十几分钟级短时滞后，属平台侧延迟而非解析漏收。

### 2. 本人主页「回复」栏（`UserRepliesTimeline` / `UserTweetsAndReplies`）

- **新版 `x-web`**：`GET https://api.x.com/graphql/<hash>/UserRepliesTimeline?variables=...`，URL 变量改用 `screenName`（不再传 `userId`），返回路径 `data.user_result_by_screen_name.result.profile_user_replies_timeline.timeline.instructions`。
- **旧版兼容**：`GET /i/api/graphql/<id>/UserRepliesTimeline`（或 `UserTweetsAndReplies`），URL 变量为 `userId`。
- 后台 `handleRepliesTap` 优先校验 `variables.userId === me.userId`；无 `userId` 时改校验 `variables.screenName`（不区分大小写）匹配 `me.handle`，浏览他人主页静默跳过。
- 返回结构在对话模块中带出我发出的回复，但深层回复不一定带出根帖（2026-11-19 实测 63 条深层回复仅约一半可直接认出根帖作者），因此「我回 N」口径定为只统计直接回复根帖的第一层（`reply_to_id === conversation_id`）；我在自己帖子下的回复标记 `own: true` 仅作通知列表 `M` 归属旁证。

### 3. 网页发帖与发回复实时旁听（`CreateTweet` / `CreateNoteTweet` / `createTweetNoteTweetMutation`）

- `rel.js` 路由同时识别 `CreateTweet`、`CreateNoteTweet` 与新版 `createTweetNoteTweetMutation`。
- `parseCreatedReply` 兼容 `data.create_tweet` / `data.notetweet_create` / `data.create_note_tweet` / `data.create_tweet_note_tweet` 与新版/旧版 Tweet 字段，优先提取 `note_tweet.note_tweet_results.result.text` 摘要。
- 非回复（无 `in_reply_to_status_id_str` / `reply_to_results.rest_id`）在发帖排期开启时刷新 `lastPostAt`；回复在 `tapOutEnabled` 开启时直接写入 `OUT` 表。

### 4. 本人主页「帖子」栏（`UserOriginalsTimeline` / `UserTweets`）

- 仅当发帖排期总开关（`showSchedule`）开启时，`tap.js` → `rel.js` → `content.js` → `handlePostsTap` 旁听 `GET .../UserOriginalsTimeline`（新版 `x-web`，变量 `screenName`，路径 `data.user_result_by_screen_name.result.profile_user_originals_timeline.timeline.instructions`）与 `GET .../UserTweets`（旧版，变量 `userId`）。
- 后台先校验 `userId` 或 `screenName` 归属本人（他人主页静默跳过），再由 `parseMyLatestPost` 跳过置顶（`TimelinePinEntry`）、纯转推、回复评论与他人帖子，提取最新本人原创/引用主帖时间戳，以「只进不退」方式校准 `lastPostAt`（用于补漏手机端等外部设备发出的主帖）。

### 5. 发帖排期相关接口（`scheduledPostsQuery` / `composeOpeningsScheduledListQuery` / `FetchScheduledTweets` / `CreateScheduledTweet` / `DeleteScheduledTweet`）

- 仅当 `showSchedule` 开启时由 `scheduled.js` 旁听处理，零主动请求：
  - **列表查询**：2026-12-16 实测点击「查看预排期帖子」发出 `GET https://api.x.com/graphql/<hash>/scheduledPostsQuery?variables=%7B%7D`，返回 `{"data":{"viewer_v2":{"scheduled_tweet_list":[...]}}}`；`rel.js` 同时识别 `scheduledPostsQuery`、`composeOpeningsScheduledListQuery` 与旧版 `FetchScheduledTweets`，由 `parseScheduledTweets` 递归定位 `scheduled_tweet_list` 并兼容秒/毫秒 `execute_at`。
  - **增删改变更**：2026-12-16 从 `x-web` 静态脚本核对确认新版 op 名为 `scheduleTweetCreateMutation`（`data.scheduledtweet_v2_insert`）、`scheduleTweetUpdateMutation`（`data.scheduledtweet_put`）与 `deleteScheduledTweetMutation`（`data.scheduledtweet_delete`），入参继续使用 `execute_at`、`post_tweet_request` 与 `scheduled_tweet_id`；`tap.js` 与 `scheduled.js` 同时兼容新旧 op 名，由 `parseScheduledCreate` / `parseScheduledDelete` 增量增删改本地缓存。

### 6. 页面关系、归属与完整原文旁听（`rel.js`，纯内存不落盘）

- 旁听页面常规时间线与详情接口（含 `HomeTimeline`、`NotificationsTimeline` 等），内存中提取：
  - 关注关系：`relationship_perspectives.following / followed_by` 与旧 `legacy` 字段（不使用单侧 `is_following` 伪造 `followedBy: false`，严格守住空值不覆盖已知事实）；蓝 V 状态兼容 `verification.is_blue_verified` 与顶层 `is_blue_verified`；粉丝数兼容 `relationship_counts.followers` 与 `legacy.followers_count`。
  - 帖子归属：对话根帖与一级回复的作者 ID（`convOwners`），兼容 `reply_to_results` / `reply_to_user_results` 与 `legacy.in_reply_to_*`。
  - 推文完整原文：`article.article_results`、`note_tweet.note_tweet_results`、`details.full_text` / `legacy.full_text`、`url_entities` / `entities.urls`、`quoted_status_permalink` 与 `media_entities2` / `extended_entities.media`（视频取最高码率 mp4）。

## 未确认 / 待实测清单

1. **新版长文 `createTweetNoteTweetMutation` 实发载荷**：普通发帖/发回复 `CreateTweet` 已于 2026-12-16 实测通过（14 次实时入库），排期增删改 mutation 名已从 `x-web` 编译产物核实并在代码侧全量兼容；长文 `createTweetNoteTweetMutation` 待后续实际发长文时顺手核对日志确认。
2. **通知页「全部」/「优先」（`timelineType: "All" | "Priority"`）折叠形态**：若 X 对密集回复出现新折叠条目，可通过开启 72 小时调试日志导出 `inbound_tap` 事件核对 `nonTweetKinds` 与 `decisions`。
3. **关系 / `M` 旁听字段兼容性**：`relationship_perspectives` / 旧 `legacy` 如遇 X 改版，仅不显示小标，不影响榜单。
4. **X 发版导致的结构变更**：接口解析失败时不静默吞错或冒充空结果，结构不符即记录异常或提示用户。
