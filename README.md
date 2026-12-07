# XYou — Reply Rank for X

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="https://chromewebstore.google.com/detail/xyou/gkkigajbfmojjahbldfjihhikdcockba">Chrome 应用商店安装</a>
</p>

开源、纯本地、**100% 零主动网络请求**的 Chrome 浏览器扩展（Manifest V3，原生 JS，零构建、零运行时依赖），帮你直观识别 **「谁最常在你的 X 帖子下回复你」**，在时间线与评论区用户名旁直接标出小药丸与互关关系，并附带推文「复制原文」与可配置发帖排期快捷档期。

> **隐私与安全承诺**：所有数据仅保存在你的本机浏览器（IndexedDB / `chrome.storage.local`），**绝不带 Cookie 主动请求任何 X 接口、不上传任何服务器、无埋点、无广告、绝不代用户执行点赞/关注/发帖/排期确认等写操作**。详见 [PRIVACY.md](PRIVACY.md)。

---

## 界面预览

| 双向互动榜单与周期全库搜索 | X 页面内联小药丸 · 互/粉 · M |
| :---: | :---: |
| ![双向互动榜单](docs/assets/01-leaderboard.jpg) | ![页面内联标签](docs/assets/02-inline-badges.jpg) |
| **纯旁听零抓取与独立开关** | **可配置发帖排期快捷档期** |
| ![纯旁听设置页](docs/assets/03-settings-privacy.jpg) | ![发帖排期快捷档期](docs/assets/04-schedule.jpg) |

---

## 一、核心功能与统计口径

### 1. 双向互动统计（对称、100% 确切）

| 方向 | 计入统计 | 不计入 |
|---|---|---|
| **别人回我**（决定排名） | 对方**直接回复我主帖的第一层** | 二/多级追评；在我帖子下回别人；他帖下回我；引用、普通 `@` |
| **我回别人**（展示「我回 N」，不加分） | 我**直接评论对方主帖的第一层**，记在帖主名下 | 二/多级深层回复；我在自己帖子下回别人 |

- **榜单范围**：支持 **7 天 / 半个月 / 1 个月 / 2 个月 / 3 个月** 切换（仅重算本机数据，零请求）；本机滚动保存最近 90 天，满 80 天提前提醒备份。
- **周期全库搜索**：默认展示满足门槛与前 N 名的榜单成员；输入关键词时搜索**当前周期内全部互动成员**（含回复次数不足、超出前 N 名及仅我回过对方的成员），未上榜者自动标注「未上榜」并照常支持点击展开双方最近 50 条互动明细。
- **数据备份（JSON）**：设置页提供「备份数据 / 恢复备份」双按钮，导出自带 `_readme` 字段与口径说明的账号级 JSON，方便换电脑、切换版本或直接交给 AI 分析；恢复采用安全合并去重。

### 2. 100% 零主动请求 · 纯旁听收集

```text
零主动网络请求（Zero Active Fetch）:
  X 页面自身网络响应 ─▶ tap.js (MAIN) ─随机私有通道─▶ rel.js ─▶ content.js ─▶ Service Worker ─▶ IndexedDB
```

- **彻底零主动请求**：插件绝不主动发起任何 `fetch` / `XMLHttpRequest`，不读取或发送 `x-csrf-token`，不内置 X Bearer Token，全仓零 `setInterval` 轮询与零空转观察器。
  - **别人回我**：在电脑浏览 X「通知 / 提及」页时，自动旁听页面已加载的 `NotificationsTimeline` 响应并按帖子 ID 去重入库。
  - **我回别人**：在电脑发送评论（短帖 `CreateTweet` / 长文 `CreateNoteTweet`）或浏览本人主页「回复」栏（`UserRepliesTimeline`）时自动旁听入库（浏览他人主页自动跳过）。
  - **排期主帖校准**：开启发帖排期后，发原创/引用主帖（含长文）或浏览本人主页「帖子」栏（`UserTweets`）时，自动以「只进不退」方式校准最近主帖时间。
- **如何补齐手机端或近期互动**：只需自己在电脑点开 X「通知」页或个人「回复」栏往下多滑几屏，插件零请求顺手就全收进来了。

### 3. X 页面内联标注与轻量辅助（均配独立开关、零额外请求）

- **小药丸（名次 · 他回我 · 我回他）**：在榜上用户名旁显示实心 8 色胶囊，按回复次数分档配色，适配 X 浅色 / 暗蓝 / 纯黑三种主题。
- **关系小标**：「互」（互关）、「粉」（粉丝），全站非本人用户均可标注，仅读当前页旁听内存。
- **归属小标 `M`**：仅在通知列表标注发生在你帖子下的回复；**与榜单解耦**，通过对话根帖旁证完整覆盖一/二/三级回复。
- **推文分享菜单「复制原文」**（默认开启）：在「复制链接」下方插入「复制原文」，优先从旁听内存取折叠长文全文、展开 `t.co` 外链并附带图片/最高码率 mp4 直链，无旁听时自动回退 DOM 解析。
- **发帖排期快捷档期**（新账号默认关闭，总开关控制）：在 X 宽屏排期弹窗插入快捷档位条，支持自定义每日时间窗口（`00:00–24:00`，默认 `07:00–24:00`）与每档间隔（`15 分钟` 至 `2 小时`，默认 `30 分钟`），自动防撞、刚发主帖顺延并展示三段式时间轴；纯旁听维护，只填时间绝不代点确认。

### 4. 多账号严格隔离
- 按 X 后台数字用户 ID（`uid-<userId>`）隔离存储、设置与缓存，改 `@用户名` 不丢归属；未开启 XYou 的账号页面零采集、零标签、零 DOM 注入。

---

## 二、安装与打包

### 方式一：Chrome 应用商店一键安装（推荐）
直接前往 **[Chrome 应用商店 — XYou](https://chromewebstore.google.com/detail/xyou/gkkigajbfmojjahbldfjihhikdcockba)** 点击「添加至 Chrome」，后续新版本将自动静默更新。

### 方式二：手动安装 GitHub 发行包
1. 在 [GitHub Releases](https://github.com/Fly3n/XYou/releases) 下载最新 `XYou-vX.Y.Z.zip` 并解压到**固定目录**（切勿随意移动，否则开发者模式扩展 ID 会变化）。
2. 打开 `chrome://extensions`，开启右上角 **「开发者模式」**。
3. 点击 **「加载已解压的扩展程序」**，选择解压目录。

### 方式三：从源码检查与打包
```bash
npm install
npm run check          # 静态契约校验（含零主动请求守卫）+ 全部单元测试
npm run release:check  # 发布前权限与工作区洁净度自检
npm run pack           # 在 dist/ 生成纯净发行 zip
npm run popup:preview  # 本地 127.0.0.1:17322 预览弹窗（带 mock 数据）
```

### 上手 3 步
1. 打开并登录 `https://x.com`（若刚安装或刚更新插件，请刷新一下当前 X 页面）。
2. 点击浏览器右上角「XYou」图标，点击 **「为此账号开启」**。
3. 开启后照常刷 X 通知页和个人回复栏即可零请求自动积累；想补齐近期手机端互动，打开通知页往下多滑几屏即可。

---

## 三、权限与安全说明

本扩展仅申请最小必要权限：
- `storage`：本地保存回复统计、用户设置，以及按需开启的 72 小时调试日志（默认关闭、零写入，受条数与体积上限保护）。
- `alarms`：仅用于每 12 小时一次的本地维护任务（每日最多执行一次 90 天过期数据清理与快照校准），不发起任何网络请求。
- `https://x.com/*`、`https://twitter.com/*`：用于在 X 页面渲染内联标签、复制原文与排期辅助，以及在正常浏览时零请求旁听页面已加载的响应。

**不申请** `cookies`、`tabs`、`scripting`、`history`、`http://127.0.0.1/*` 等宽泛或本地回环权限。

---

## 四、文档导航（面向开发者与 AI Agent）

| 文档 | 内容 |
|---|---|
| [docs/product.md](docs/product.md) | 完整产品说明书、统计口径与安全红线（唯一产品事实源） |
| [docs/architecture.md](docs/architecture.md) | 架构数据流、全量文件职责表、模块隔离红线与共存约定 |
| [docs/storage-and-state.md](docs/storage-and-state.md) | IndexedDB 表结构、`chrome.storage.local` 键表与状态说明 |
| [docs/x-endpoints.md](docs/x-endpoints.md) | X 网页旁听接口结构与字段说明 |
| [docs/dev-tools.md](docs/dev-tools.md) | 弹窗本地预览、打包与自动化测试清单 |
| [PRIVACY.md](PRIVACY.md) | 中英双语隐私政策 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地开发、模块边界与贡献规范 |
| [CHANGELOG.md](CHANGELOG.md) | 各版本更新流水 |

## 许可证

[MIT](LICENSE)
