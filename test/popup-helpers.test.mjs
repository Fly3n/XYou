import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readSummary, stepRuleValue,
  buildCsv, buildBoardExportRows, buildAllExportRows,
  fmtCompactTime, latestOf, profileUrl, displayHandle,
} from '../src/ui/popup-helpers.js';

test('readSummary 与紧凑时间：精确展示旁听时间与扫描/新增条数', () => {
  const now = new Date(2026, 10, 21, 10, 0, 0).getTime();
  assert.equal(readSummary(null, null), '暂无旁听记录');
  assert.equal(readSummary(now, { read: 10, added: 0 }, true), '11/21 10:00:00 · 扫描 10 条 · 新增 0 条');
  assert.match(readSummary(now, null), /11\/21 10:00 · 暂无条数/);

  assert.equal(fmtCompactTime(null, now), '暂无旁听');
  assert.equal(fmtCompactTime(new Date(2026, 10, 21, 8, 5).getTime(), now), '今天 08:05');
  assert.equal(fmtCompactTime(new Date(2026, 10, 19, 23, 9).getTime(), now), '11/19 23:09');
  assert.equal(latestOf(null, 3, undefined, 7), 7);
  assert.equal(latestOf(null, undefined), null);
});

test('stepRuleValue：topN 在 10 与 50 之间直接跳，其余按步长增减', () => {
  assert.equal(stepRuleValue('topN', 10, 1), 50);
  assert.equal(stepRuleValue('topN', 50, 1), 100);
  assert.equal(stepRuleValue('topN', 50, -1), 10);
  assert.equal(stepRuleValue('topN', 100, -1), 50);
  assert.equal(stepRuleValue('minCount', 2, 1), 3);
  assert.equal(stepRuleValue('minCount', 2, -1), 1);
});

test('导出构造：CSV BOM 转义、榜单导出和全量导出过滤 own 并补全 @ID', () => {
  const csv = buildCsv([['a', 'b"c'], ['1', '2']]);
  assert.equal(csv, '\uFEFF"a","b""c"\r\n"1","2"');
  // CSV 防公式注入转义，但不破坏正常 @handle 与负数
  const safeCsv = buildCsv([['=1+1', '+cmd', '-cmd', '@SUM(A1)', '@alice', '-42']]);
  assert.equal(safeCsv, '\uFEFF"\'=1+1","\'+cmd","\'-cmd","\'@SUM(A1)","@alice","-42"');

  const ts = new Date(2026, 10, 21, 8, 0, 0).getTime();
  const boardVisible = buildBoardExportRows([
    { rank: 1, actor_id: '2', name: 'Alice', handle: 'alice', count: 5, replied: 2, last: ts },
    { rank: 2, actor_id: '9988', name: '无名', handle: '9988', count: 3, replied: 0, last: ts },
  ], true);
  assert.equal(boardVisible[1][4], 2);
  assert.equal(boardVisible[1][6], 'https://x.com/alice');
  assert.equal(boardVisible[2][2], 'ID 9988', '无合法 handle 不伪造 @数字ID');
  assert.equal(boardVisible[2][6], 'https://x.com/i/user/9988', '无合法 handle 跳 /i/user/<id> 避免 404');
  assert.equal(profileUrl('9988', ''), 'https://x.com/i/user/9988');
  assert.equal(displayHandle('9988', 'alice_1'), '@alice_1');
  const boardHidden = buildBoardExportRows([{ rank: 1, actor_id: '2', name: 'Alice', handle: 'alice', count: 5, replied: 2, last: ts }], false);
  assert.equal(boardHidden[1][4], '');

  const inbound = [
    { id: '1', actor_id: '2', actor_handle: 'alice', actor_name: 'Alice', created_at: ts, target_post_id: '10', conversation_id: '10', root_mine: true, text: '你好' },
    { id: '2', actor_id: '3', actor_handle: 'bob', actor_name: 'Bob', created_at: ts - 1000, target_post_id: '20', conversation_id: '20', root_mine: false, text: '他帖下' },
    { id: '5', actor_id: '4', actor_handle: '', actor_name: '', created_at: ts - 2000, target_post_id: '25', conversation_id: '25', root_mine: true, text: '缺ID名' },
  ];
  const outAll = [
    { id: '3', created_at: ts + 1000, reply_to_id: '30', conversation_id: '30', root_user_id: '2', text: '我回Alice' },
    { id: '4', created_at: ts + 2000, reply_to_id: '10', conversation_id: '10', root_user_id: '1', own: true, text: '自回复' },
  ];
  const all = buildAllExportRows(inbound, outAll);
  assert.equal(all.length, 5, '含表头共 5 行，已过滤 own 记录');
  assert.equal(all[1][0], '我回别人');
  assert.equal(all[1][3], '@alice');
  assert.equal(all[1][4], '是');
  assert.equal(all[2][4], '是');
  assert.equal(all[3][4], '否');
  assert.equal(all[4][3], '用户编号 4', '入站记录缺少 handle 时导出数字 ID 而非空 @');
});
