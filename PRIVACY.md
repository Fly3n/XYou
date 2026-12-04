# 隐私政策 / Privacy Policy

最后更新：2026-12-04

## 简体中文

「X 友」（XYou — Reply Rank for X）是一款本地运行的开源 Chrome 浏览器扩展，严格遵循**数据仅存本机、零云端上传、零跟踪统计**原则：

1. **我们收集与存储什么数据**
   - 仅在你明确为某个 X 账号开启本扩展后，在本地浏览器（IndexedDB 与 `chrome.storage.local`）保存该账号的回复互动记录（发帖人 ID、用户名、头像链接、时间、帖子 ID、简短摘要）、你的显示/榜单偏好设置，以及最近 48 小时精简运行诊断日志。
   - 所有互动记录仅保留最近 90 天，超出部分自动滚动清理；你随时可以在扩展设置页一键清空全部本机数据。

2. **我们不做什么**
   - **不上传任何数据到任何第三方或开发者服务器**，无埋点、无分析 SDK、无广告、无远程代码执行。
   - **不读取或外传登录凭据**，不申请 `cookies`、`tabs`、`scripting`、`history` 等宽泛权限。
   - **不代用户执行任何写操作**：绝不自动点赞、关注、转发、发帖、发回复或点击排期确认，也不主动打开通知页修改已读状态。

3. **页面旁听与手动补读说明**
   - 日常默认通过页面旁听（0 额外网络请求）记录你自行浏览 X 通知页、个人回复栏或发回复时页面已收到的数据。
   - 仅在你手动点击「补读」时，扩展才会经由你当前前台已登录的 X 页面向 `x.com` 发起只读 `GET` 请求；不会与任何其他外部域名通信。

---

## English

**XYou (X 友 — Reply Rank for X)** is an open-source, local-first Chrome extension.

- **Local-only storage**: Reply statistics, user settings, and compact 48-hour diagnostic logs are stored exclusively inside your browser's local storage (`IndexedDB` and `chrome.storage.local`). Historical records automatically roll off after 90 days and can be erased at any time from Settings.
- **Zero external data transmission**: The extension has no backend server, no analytics, no telemetry, no ads, and never transmits user data or credentials to any third party.
- **Read-only by design**: The extension never posts, replies, likes, follows, or submits scheduled posts on your behalf. Network requests are strictly read-only `GET` requests to `x.com` / `twitter.com` initiated only when you manually click backfill.
