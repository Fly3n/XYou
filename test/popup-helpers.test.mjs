import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readSummary, stepRuleValue,
  fmtCompactTime, fmtTapInline, profileUrl, displayHandle,
} from '../src/ui/popup-helpers.js';

test('readSummary、fmtCompactTime 与 fmtTapInline：精确到分钟展示旁听时间与条数', () => {
  const now = new Date(2026, 10, 21, 10, 0, 45).getTime();
  assert.equal(readSummary(null, null), '暂无旁听记录');
  assert.equal(readSummary(now, { read: 10, added: 2 }), '11/21 10:00 · 扫描 10 条 · 新增 2 条');
  assert.equal(readSummary(now, null), '11/21 10:00');

  assert.equal(fmtCompactTime(null, now), '暂无旁听');
  assert.equal(fmtCompactTime(new Date(2026, 10, 21, 8, 5, 59).getTime(), now), '今天 08:05');
  assert.equal(fmtCompactTime(new Date(2026, 10, 19, 23, 9, 12).getTime(), now), '11/19 23:09');

  assert.equal(fmtTapInline(null, null, now), '暂无旁听');
  assert.equal(fmtTapInline(new Date(2026, 10, 21, 9, 58, 30).getTime(), { read: 12, added: 1 }, now), '今天 09:58 · 扫 12 / +1');
  assert.equal(fmtTapInline(new Date(2026, 10, 19, 21, 5, 0).getTime(), { read: 5, added: 0 }, now), '11/19 21:05 · 扫 5 / +0');
});

test('stepRuleValue 与主页链接/展示名格式化', () => {
  assert.equal(stepRuleValue('topN', 10, 1), 50);
  assert.equal(stepRuleValue('topN', 50, 1), 100);
  assert.equal(stepRuleValue('topN', 50, -1), 10);
  assert.equal(stepRuleValue('topN', 100, -1), 50);
  assert.equal(stepRuleValue('minCount', 2, 1), 3);
  assert.equal(stepRuleValue('minCount', 2, -1), 1);

  assert.equal(profileUrl('9988', ''), 'https://x.com/i/user/9988');
  assert.equal(profileUrl('9988', '9988'), 'https://x.com/i/user/9988');
  assert.equal(profileUrl('9988', 'alice_1'), 'https://x.com/alice_1');
  assert.equal(displayHandle('9988', '9988'), 'ID 9988');
  assert.equal(displayHandle('9988', 'alice_1'), '@alice_1');
});
