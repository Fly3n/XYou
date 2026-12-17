import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('弹窗纯旁听精简布局：无主动补读/诊断面板/固定入口，小药丸合并且仓库入口置顶', () => {
  const html = read('src/ui/popup.html');
  const popup = read('src/ui/popup.js');
  assert.doesNotMatch(html, /id="pin"|固定为独立窗口/);
  assert.doesNotMatch(html, /id="diagnostics"|diagnoseMentions/);
  assert.doesNotMatch(html, /id="exportMenu"/, '导出菜单应从榜单页移入设置页独立卡片');
  assert.doesNotMatch(html, /id="showOut"|id="showOutRow"/, '名次与我回他应合并为单一小药丸开关');
  assert.doesNotMatch(html, /id="fetchAmount"|id="fetchUnit"|id="fetchInBtn"|id="fetchOutBtn"|id="pause"|id="resume"/, '纯旁听架构不保留手动补读按钮');
  assert.match(html, /id="advanced"/);
  assert.match(html, /id="repoLink"/);
  assert.ok(html.indexOf('id="repoLink"') < html.indexOf('id="tapInEnabled"'), 'GitHub 仓库反馈入口应在设置页最上方');
  assert.match(html, /id="inLastAt"/);
  assert.match(html, /id="outLastAt"/);
  assert.doesNotMatch(html, /id="inReadSummary"|id="outReadSummary"/, '最近旁听信息已直接放进行内中间，不再重复堆在问号里');
  assert.match(html, /id="tapInEnabled"/);
  assert.match(html, /id="tapOutEnabled"/);
  assert.match(html, /id="myRepliesLink"/);
  assert.match(html, /id="exportBackupCard"/);
  assert.doesNotMatch(html, /id="exportBoard"|id="exportAll"/, '不再提供单独 CSV 导出按钮，统一收口为 JSON 备份与恢复');
  assert.match(html, /id="backupExport"/);
  assert.match(html, /id="backupImport"/);
  assert.match(html, /id="backupFile"/);
  assert.match(html, /id="debugLog"/);
  assert.match(html, /id="debugLogExport"/);
  assert.match(html, /id="debugLogClear"/);
  assert.ok(html.indexOf('id="exportBackupCard"') < html.indexOf('id="advanced"'), '导出与备份卡片应在高级折叠区之前');
  assert.ok(html.indexOf('id="advanced"') < html.indexOf('id="debugLog"'), '调试日志开关应收纳在高级折叠区内');
  assert.match(html, /id="excludeAi"/, '榜单页筛选栏应包含「去 BOT」胶囊');
  assert.ok(html.indexOf('id="relFan"') < html.indexOf('id="excludeAi"'), '「去 BOT」胶囊应排在「粉丝」之后');
  assert.doesNotMatch(html, /id="aiExcludeBoard"/, '设置页不再重复保留「不计入回复榜」复选框');
  assert.doesNotMatch(popup, /pinned|openPinned|manualFetchIn|manualFetchOut|startBackfill|syncOutNow/);
  assert.doesNotMatch(popup, /diagnoseMentions|getDiagnostics/);

  const content = read('src/content/content.js');
  const css = read('src/content/badge.css');
  const popupCss = read('src/ui/popup.css');
  assert.doesNotMatch(content, /xir-tip|mouseenter|mouseleave|xir:fetch|XIRFetcher/);
  assert.doesNotMatch(css, /\.xir-tip/);
  assert.match(popupCss, /\.switch-row\s*\{[^}]*justify-content:\s*space-between;/, '页面显示开关行应统一右对齐，与旁听收集开关对齐');
});
