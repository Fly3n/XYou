# 隐私政策 / Privacy Policy

最后更新：2026-12-15

## 简体中文

XYou（Reply Rank for X）是一款本地运行的开源 Chrome 浏览器扩展，严格遵循**数据仅存本机、零云端上传、零跟踪统计**原则：

1. **我们收集与存储什么数据**
   - 仅在你明确为某个 X 账号开启本扩展后，在本地浏览器（IndexedDB 与 `chrome.storage.local`）保存该账号的回复互动记录（发帖人 ID、用户名、头像链接、时间、帖子 ID、简短摘要）、你的显示/榜单偏好设置，以及你手动私密标记的 AI 账号名单（纯本机存储，不接入任何云端黑名单）。
   - 设置页「高级设置与说明」中提供**默认关闭、按需开启**的「调试日志（保留 72 小时）」开关；关闭时零写入，开启后仅在本机保存 72 小时内的精简运行事件（含条数与体积上限保护），支持随时手动导出 JSON 或清空。
   - 所有互动记录与相关状态缓存仅保留最近 90 天（过期排期摘要保留 24 小时），超出部分自动滚动清理；你随时可以在扩展设置页一键清空该账号的互动记录与缓存（账号绑定、规则设置与手动 AI 标记名单保留）。

2. **我们不做什么**
   - **不上传任何数据到任何第三方或开发者服务器**，无埋点、无分析 SDK、无广告、无远程代码执行。
   - **不读取或外传登录凭据**：仅在本机页面内读取非敏感公开数字账号 ID（`twid`）用于多账号隔离，绝不读取登录凭据（`auth_token`）或 CSRF Token（`ct0`），不申请 `cookies`、`tabs`、`scripting`、`history` 等宽泛权限。
   - **不代用户执行任何写操作**：绝不自动点赞、关注、转发、发帖、发回复或点击排期确认，也不主动打开通知页修改已读状态。

3. **100% 零主动网络请求（纯旁听）**
   - 本扩展**绝不主动调用任何 X 接口抓取数据**（不发 `fetch` / `XMLHttpRequest`，不读取或发送 `x-csrf-token`，不内置 X Bearer Token），仅在你的浏览器正常浏览 X（通知页、时间线、个人主页、回复栏、发帖或排期界面）时，旁听页面自身已加载的响应数据并在本机完成统计与显示；弹窗展示榜单时，浏览器会按需加载公开的用户头像图片。
   - 不与任何第三方域名通信。

---

## English

**XYou (Reply Rank for X)** is an open-source, local-first Chrome extension.

- **Local-only storage**: Reply statistics, user preferences, and your optional manual AI-account tag list (strictly private, never synced to any community or cloud blocklist) are stored exclusively inside your browser's local storage (`IndexedDB` and `chrome.storage.local`). Optional 72-hour debug logs are **off by default** (zero writes unless explicitly enabled in Settings → Advanced, capped by both entry count and size budget) and can be exported as JSON or cleared at any time. Historical interaction records and status caches automatically roll off after 90 days (expired scheduled-post summaries roll off after 24 hours); you can clear an account's interaction records and caches anytime from Settings (account binding, preferences, and manual AI tags are preserved).
- **Zero external data transmission**: The extension has no backend server, no analytics, no telemetry, no ads, and never transmits user data or credentials to any third party.
- **Zero active X API requests**: The extension never initiates any `fetch` or `XMLHttpRequest` calls to X APIs on its own, never reads or sends login credentials (`auth_token`), CSRF tokens (`ct0`), or Bearer tokens (it only reads the non-sensitive public numeric account ID `twid` locally in-page for multi-account isolation), and never posts, replies, likes, follows, or submits scheduled posts on your behalf. It only passively observes responses already loaded by `x.com` / `twitter.com` during normal browsing (when you open the popup leaderboard, your browser loads public user avatar images on demand).
