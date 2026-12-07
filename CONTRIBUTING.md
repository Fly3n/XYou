# 贡献指南

欢迎提交 Issue 与 Pull Request！本项目采用原生 JavaScript（Chrome Manifest V3，零构建、零运行时依赖）。

## 本地开发

```bash
npm install
npm run check          # 提交前必跑：静态契约校验 + 全部单元测试
npm run popup:preview  # 本地浏览器预览弹窗（默认 127.0.0.1:17322）
npm run pack           # 在 dist/ 生成纯净发行 zip
```

## 变更原则

1. **红线底线**：
   - 账号安全 > 数据完整与正确 > 轻量低噪声 > 及时性。
   - 保持同一帖子 ID 只算一次、空值不覆盖已知事实、100% 零主动网络请求（绝不带 Cookie 主动调用 X 接口），绝不代用户做写操作。
   - 提交和文档中不得包含个人账号、令牌、真实隐私截图或本地绝对路径。
2. **模块边界**：
   - X 接口字段与路径解析仅允许出现在 `src/x/parser.js`（旁听例外为 `src/content/tap.js` 与 `src/content/rel.js`）。
   - X 页面 DOM 选择器仅允许出现在 `src/content/content.js`、`src/content/schedule-ui.js`、`src/content/share-copy.js`。
   - `src/bg/*.js` 保持无环依赖，Chrome 事件监听统一注册在 `src/background.js`。
3. **提交前验证**：确保 `npm run check` 全绿，如有行为变化请同步更新 [docs/product.md](docs/product.md) 与 [CHANGELOG.md](CHANGELOG.md)。
