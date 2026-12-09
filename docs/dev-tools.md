# 开发工具、调试与测试说明

## 原维护期本机桥与快照页（已归档）

- 原维护期使用的本机数据桥（`127.0.0.1:17321`）与只读诊断快照页（`snapshot.html`）已从主干彻底移除，完整代码归档于 Git 标签 `archive/with-live-bridge`；旧版主动抓取实现归档于 `archive/with-active-fetch`。
- 如需定位本机浏览器中的扩展存储，可在扩展管理页开启开发者模式查看当前加载目录派生的扩展 ID，再到对应 Profile 的 `Local Extension Settings/<extension-id>/` 与 `IndexedDB/` 查看。

## 弹窗本地预览与展示图渲染

- **弹窗与页面演示本地预览**（`scripts/popup-preview.mjs`）：
  ```bash
  npm run popup:preview
  ```
  仅监听 `127.0.0.1:17322`（可用 `PORT` 环境变量覆盖），基于 `scripts/demo-data.mjs` 纯虚构数据提供真实 `src/ui/popup.html` 预览，以及 `/demo/feed`（时间线小药丸）与 `/demo/schedule`（排期弹窗）演示页。
- **一键渲染商店与 README 展示图**（`scripts/render-store-assets.mjs`）：
  ```bash
  npm run assets:render
  ```
  自动启动本地预览并用无头 Chrome 渲染 4 张 `1280×800` 无马赛克展示图，同步输出到 `docs/assets/` 与 `dist/store-assets/`。

## 自动化门禁与测试

- **日常提交前唯一门禁**：
  ```bash
  npm run check
  ```
  串联 `scripts/check-contracts.mjs`（全量 `node --check`、版本与 CHANGELOG 对齐、权限白名单、模块隔离红线、后台模块无环及无自建监听校验、跨上下文消息名与 storage 键对齐、零主动请求与零 `setInterval` 守卫、`AGENTS.md` 体积与文档链接检查）与 `npm test`。
- **正式分发前自检与打包**：
  ```bash
  npm run release:check
  npm run pack
  ```
  `release:check` 在 `check` 基础上校验无 `127.0.0.1` 权限、无 `.local` 跟踪文件且工作区干净；`pack` 在 `dist/` 生成纯净发行包 `XYou-vX.Y.Z.zip`。
- **测试文件说明**（依赖仅 `fake-indexeddb`，假数据按预期接口形态编写，验证解析、统计与后台调度自洽性，不证明 X 真实线上返回结构）：
  - `test/rank.test.mjs`：榜单、双向对称一级口径、规则合法化、颜色分档、通知 `M` 归属与周期全库搜索池（`allRows`）
  - `test/parser.test.mjs`：提及/通知旁听/我的回复/`parseCreatedReply`（含长文 `CreateNoteTweet`）/`parseMyLatestPost`（`UserTweets`）/已排期增删与列表解析边界
  - `test/rel.test.mjs`：关注关系提取、帖子归属与二/三级对话旁证识别
  - `test/schedule.test.mjs`：排期档位、硬性防撞、中点居中、顺延缓冲与自定义窗口/步长联动
  - `test/share-copy.test.mjs`：原文提取（含折叠长文 `note_tweet`、外链展开、媒体直链）与分享菜单「复制原文」注入
  - `test/db.test.mjs`：IndexedDB 主键去重与 `mergeKnown` 空值不覆盖
  - `test/session.test.mjs`：页面私有随机通道握手（零 `window.postMessage`）、仅旁听已启用会话与切号丢弃迟到响应
  - `test/bg-accounts-and-tabs.test.mjs`：多账号启用隔离、排期旁听与扩展重载三处更新提示（不静默刷新页面）
  - `test/bg-incremental.test.mjs`：通知页与提及页零请求旁听收集、开关控制与非帖子通知过滤
  - `test/bg-outbound.test.mjs`：`CreateTweet` / `CreateNoteTweet` 发帖旁听、本人主页「回复」栏与「帖子」栏（`UserTweets`）旁听及 `lastPostAt` 只进不退校准
  - `test/bg-manual-and-maintenance.test.mjs`：快照补齐、双向明细、JSON 备份导出与安全合并恢复、清空数据、90 天自动清理与 72 小时按需调试日志开关/导出/清空
  - `test/interface.test.mjs`：弹窗纯旁听精简布局静态约束
  - `test/popup-helpers.test.mjs` / `test/popup-preview.test.mjs`：弹窗纯函数与本地预览服务安全校验

## 运行排查

- **AI 本机直查扩展存储（默认优先，不让用户手动导出）**：
  - 排查线上运行、旁听入库、排期 `lastPostAt` 或榜单异常时，直接只读扫描本机所有 Chromium 系浏览器配置目录（例如 macOS 下 `~/Library/Application Support/Google/Chrome`、`~/Library/Application Support/Citro Labs/ego lite` 等），按 `Preferences` / `Secure Preferences` 定位加载当前仓库的扩展 ID，并按修改时间找出最近活跃的 Profile。
  - 只读解析对应 Profile 下 `Local Extension Settings/<extension-id>/*.log`（按 LevelDB 32KB block WAL 格式解出最新 WriteBatch，**绝不写入或锁坏浏览器文件**），即可直接查看 `lastPostAt:*`、`scheduled:*`、`cursor:*`、`settings:*`、`diagnostics:*`（72 小时调试日志）的真实运行记录。
- **72 小时按需调试日志**：在弹窗「设置 → 高级设置与说明 → 调试日志」开启「记录调试日志（保留 72 小时）」（默认关闭、零写入）；外部用户反馈时可通过「导出日志」导出脱敏 JSON，排查完可随时关闭开关或点「清空日志」。
- **后台控制台**：`chrome://extensions` → XYou →「Service Worker」；执行 `chrome.storage.local.get(null).then(console.log)` 可只读查看当前存储键。
- **页面控制台**：`x.com` 页面 DevTools 控制台。
- **核对零请求**：打开 `x.com` DevTools Network 面板确认标签渲染及旁听期间无额外请求；扩展更新后请手动刷新已打开的 X 页面。
