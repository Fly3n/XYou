// 统计口径、榜单、规则合法化与标签快照（src/rank.js）
// 运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { ranking, outboundCounts, repliesOf, replyPlaces, badgeSnapshot, underMyPosts, cleanRules, colorOf, DEFAULT_RULES, DAY_MS } from '../src/rank.js';
import { NOW, ev, rules, board } from './helpers/fixtures.mjs';

test('回复榜：时间窗、同分按最近回复、次数不够的不上榜', () => {
  const events = [ev(1, 'a', 1), ev(2, 'a', 10), ev(3, 'a', 20), ev(4, 'b', 2), ev(5, 'b', 3), ev(6, 'c', 0.5), ev(7, 'c', 40)];
  // 15 天窗：a、b 都是 2 条，a 最近一次更近；c 只有 1 条不上榜
  assert.deepEqual(board(events, rules({ windowDays: 15 }), NOW).map((r) => [r.rank, r.handle, r.count]), [[1, 'A', 2], [2, 'B', 2]]);
  // 7 天窗：a 只剩 1 条，也掉出去
  assert.deepEqual(board(events, rules(), NOW).map((r) => r.handle), ['B']);
  // 最少次数调到 1：都上榜；总量不受口径影响
  const all = ranking(events, rules({ minCount: 1 }), NOW);
  assert.deepEqual(all.rows.map((r) => r.handle), ['B', 'C', 'A']);
  assert.deepEqual([all.people, all.replies], [3, 4]);
  assert.deepEqual([ranking(events, rules(), NOW).people, ranking(events, rules(), NOW).replies], [3, 4]);
});

test('回复榜：名次上限可调，默认 100', () => {
  const events = [];
  for (let i = 0; i < 120; i++) events.push(ev(i * 2, 'u' + i, 1), ev(i * 2 + 1, 'u' + i, 2));
  assert.equal(board(events, rules(), NOW).length, 100);
  assert.equal(board(events, rules({ topN: 10 }), NOW).length, 10);
  assert.equal(board(events, rules({ topN: 500 }), NOW).length, 120);
});

test('规则整理：越界夹回范围，档位排序去重，非法颜色兜底', () => {
  assert.deepEqual(cleanRules({}), DEFAULT_RULES);
  assert.equal(DEFAULT_RULES.tapInEnabled, true);
  assert.equal(DEFAULT_RULES.tapOutEnabled, true);
  const r = cleanRules({ windowDays: 45, topN: 9999, minCount: 0, baseColor: 'pink', tapInEnabled: false, tapOutEnabled: 0, showRel: false, showPlace: 0, tiers: [{ min: 5, color: 'green' }, { min: 30, color: 'nope' }, { min: 5, color: 'red' }, { min: 'x', color: 'red' }] });
  // 布尔开关：showRank/Rel/Place/ShareCopy 默认开；showSchedule/debugLog 默认关，仅显式 true 开启
  assert.deepEqual(r, { windowDays: 7, filterBlue: false, filterMutual: false, filterFan: false, tapInEnabled: false, tapOutEnabled: true, topN: 500, minCount: 1, baseColor: 'gray', showRank: true, showRel: false, showPlace: true, showShareCopy: true, showAiTag: false, aiHideHome: false, aiHideNotifications: false, aiHideReplies: false, aiExcludeBoard: true, showViews: false, viewsFormat: 'zh', showVelocity: false, showSchedule: false, debugLog: false, scheduleStartHour: 7, scheduleEndHour: 24, scheduleStepMin: 30, schedulePriorityWindows: [], tiers: [{ min: 30, color: 'gray' }, { min: 5, color: 'green' }] });
  assert.equal(cleanRules({ viewsFormat: 'en' }).viewsFormat, 'en');
  assert.equal(cleanRules({ viewsFormat: 'bad' }).viewsFormat, 'zh');
  const sched = cleanRules({ scheduleStartHour: 17, scheduleEndHour: 12, scheduleStepMin: 45 });
  assert.deepEqual([sched.scheduleStartHour, sched.scheduleEndHour, sched.scheduleStepMin], [17, 12, 45], '跨午夜窗口（17:00–次日 12:00）与自定义分钟间隔应原样保留');
  const sameHour = cleanRules({ scheduleStartHour: 20, scheduleEndHour: 20 });
  assert.deepEqual([sameHour.scheduleStartHour, sameHour.scheduleEndHour], [20, 21], '起止小时相同时自动顺延 1 小时');
  assert.equal(cleanRules({ scheduleStepMin: 5 }).scheduleStepMin, 15, '低于 15 分钟夹回到下限 15');
  assert.equal(cleanRules({ scheduleStepMin: 999 }).scheduleStepMin, 240, '高于 240 分钟夹回到上限 240');
  assert.equal(cleanRules({ scheduleStepMin: '' }).scheduleStepMin, 30, '空值回退默认 30 分钟');
  assert.equal(cleanRules({ scheduleStepMin: 'abc' }).scheduleStepMin, 30, '非法字符回退默认 30 分钟');
  const pw = cleanRules({
    schedulePriorityWindows: [
      { startMin: 1380, endMin: 120 }, // 跨午夜 23:00–次日 02:00 保留
      { startMin: 600, endMin: 600 }, // 单节点 10:00
      { startMin: 1380, endMin: 120 }, // 重复去重
      { startMin: -30, endMin: 2000 }, // 夹回 0–1440
      { startMin: '', endMin: 600 }, // 非法丢弃
      null,
    ],
  }).schedulePriorityWindows;
  assert.deepEqual(pw, [
    { startMin: 0, endMin: 1440 },
    { startMin: 600, endMin: 600 },
    { startMin: 1380, endMin: 120 },
  ], '重点窗口应保留跨午夜区间与单节点，排序去重并丢弃非法项');
  const manyPw = cleanRules({
    schedulePriorityWindows: Array.from({ length: 12 }, (_, i) => ({ startMin: i * 60, endMin: i * 60 + 30 })),
  }).schedulePriorityWindows;
  assert.equal(manyPw.length, 8, '重点窗口最多保留 8 段');
  assert.equal(cleanRules({ showSchedule: true, showShareCopy: false }).showSchedule, true);
  assert.equal(cleanRules({ showSchedule: true, showShareCopy: false }).showShareCopy, false);
  assert.equal(cleanRules({ topN: 3 }).topN, 10);
  assert.equal(cleanRules({ tiers: [1, 2, 3, 4, 5, 6].map((min) => ({ min, color: 'red' })) }).tiers.length, 4);
  assert.deepEqual(cleanRules({ tiers: [] }).tiers, []);
});

test('榜单范围支持到 3 个月（90 天）', () => {
  assert.deepEqual([60, 90].map((d) => cleanRules({ windowDays: d }).windowDays), [60, 90]);
  const evs = [ev(1, 'a', 50), ev(2, 'a', 80), ev(3, 'a', 95)];
  assert.equal(board(evs, rules({ windowDays: 90, minCount: 1 }), NOW)[0].count, 2);
});

test('标签颜色：按次数分档，不按名次', () => {
  assert.deepEqual([2, 4, 5, 9, 10, 19, 20, 50].map((n) => colorOf(n, DEFAULT_RULES)), ['gray', 'gray', 'blue', 'blue', 'orange', 'orange', 'red', 'red']);
  assert.equal(colorOf(99, cleanRules({ tiers: [], baseColor: 'purple' })), 'purple');
});

test('点开某人：窗口内、我主帖下的一级直接回复，新的在前', () => {
  const events = [{ ...ev(1, 'a', 1), text: '早' }, ev(2, 'a', 3), ev(3, 'a', 10), { ...ev(4, 'a', 2), root_mine: false }, { ...ev(6, 'a', 1.5), target_post_id: 'deep' }, ev(5, 'b', 1)];
  const d = repliesOf(events, 'a', rules(), NOW);
  assert.deepEqual([d.total, d.items.map((x) => [x.id, x.text])], [2, [['1', '早'], ['2', '']]], '只计一级直接回复，深层与别人帖子下的不算');
  assert.equal(repliesOf(events, 'a', rules(), NOW, 1).items.length, 1);
});

test('点开某人：我回他的时间和原帖 ID 对应榜单次数', () => {
  const out = (id, days, patch = {}) => ({
    id, created_at: NOW - days * DAY_MS, conversation_id: 'root', reply_to_id: 'root', root_user_id: 'a', ...patch,
  });
  const sent = [
    out('older', 7), out('newer', 1), out('after-now', -1), out('out-of-range', 8),
    out('deep', 1, { reply_to_id: 'comment' }), out('mine', 1, { own: true }),
    out('another-author', 1, { root_user_id: 'b' }),
  ];
  const { outbound } = repliesOf([], 'a', rules(), NOW, 1, sent);
  assert.equal(outbound.total, outboundCounts(sent, 7, NOW).get('a'));
  assert.deepEqual(outbound, { total: 2, items: [{ id: 'newer', created_at: NOW - DAY_MS, text: '' }] });
  assert.deepEqual(repliesOf([], 'a', rules(), NOW, 50, sent).outbound.items.map(({ id }) => id), ['newer', 'older']);
});

test('标签快照：就是榜上的人，键为小写 handle', () => {
  const snap = badgeSnapshot([ev(1, 'a', 1), ev(2, 'a', 10), ev(3, 'b', 2), ev(4, 'c', 3), ev(5, 'c', 16)], rules({ windowDays: 15 }), NOW, [], false);
  assert.deepEqual(snap, { a: { rank: 1, count: 2, color: 'gray', last: NOW - DAY_MS } });
  // 「我回别人」读过之后带上我回他几次；一次没回是 0
  const mine = [{ id: 'o1', created_at: NOW - DAY_MS, conversation_id: 'x1', reply_to_id: 'x1', root_user_id: 'a' }, { id: 'o2', created_at: NOW - 20 * DAY_MS, conversation_id: 'x2', reply_to_id: 'x2', root_user_id: 'a' }];
  const evs = [ev(1, 'a', 1), ev(2, 'a', 10)];
  assert.equal(badgeSnapshot(evs, rules({ windowDays: 15 }), NOW, mine).a.replied, 1);
  assert.equal(badgeSnapshot(evs, rules({ windowDays: 15 }), NOW, []).a.replied, 0);
});

test('口径：别人回我与我回别人对称，榜单只算直接回复主帖的第一层；二/多级不计入榜单', () => {
  const e = (id, conv, target, root_mine) => ({ ...ev(id, 'a', 1), conversation_id: conv, target_post_id: target, root_mine });
  const events = [
    e(1, 'p', 'p', true), // 直接评论我的主帖 p（一级）-> 计入
    e(2, 'p', 'my-comment', null), // 我帖子下的深层追评（二/三级）-> 不计入榜单
    e(3, 'q', 'x', false), // 别人的帖子（包括他自己的）下回我 -> 不计入
    e(4, 'r', 'x', null), // 看不出根帖是谁的深层回复 -> 不计入
    e(5, 's', 'my-thread', null), // 我自己串推下的深层回复 -> 不计入榜单
    e(6, 'p2', 'p2', true), // 另一条直接评论我的主帖 p2（一级）-> 计入
  ];
  const own = [{ id: 'o', own: true, conversation_id: 's', reply_to_id: 's', root_user_id: '1', created_at: NOW - DAY_MS }];
  assert.deepEqual(underMyPosts(events, own).map((x) => x.id), ['1', '6']);
  assert.deepEqual(ranking(events, rules(), NOW, own).rows.map((r) => [r.count, r.replied]), [[2, 0]], '只计一级直接回复，own 不算我回 N');
});

test('通知列表 M 与榜单解耦：仍覆盖我帖子下的全层级（含二、三级）', () => {
  const e = (id, conversation_id, target_post_id, root_mine) => ({ ...ev(id, 'a', 1), conversation_id, target_post_id, root_mine });
  const events = [
    e(1, 'mine', 'mine', true), // 直接评论我的主帖（一级）
    e(2, 'mine', 'c1', null), // 同一对话里的深层回复（二/三级）
    e(3, 'theirs', 'c2', false), // 我在别人帖子下评论，对方回我
    e(4, 'unknown', 'c3', null), // 无旁证的孤立深层回复
  ];
  const places = replyPlaces(events, [], ['1', '2', '3', '4', '999'], { 999: 'mine' });
  assert.deepEqual(places, { 1: 'me', 2: 'me', 3: null, 4: null, 999: 'me' });
});

test('周期全库搜索池（allRows）：包含上榜者、未达门槛者及仅我回过对方的成员，未上榜项 rank 为 null', () => {
  const events = [
    ev(1, 'a', 1), ev(2, 'a', 2), // a 回复 2 次 -> 上榜第 1
    ev(3, 'b', 1), // b 只回复 1 次 -> 未上榜但进入 allRows
    ev(4, 'c', 20), // c 在 7 天窗口外 -> 不进入 7 天 allRows
  ];
  const out = [
    { id: 'o1', created_at: NOW - DAY_MS, reply_to_id: 'p1', conversation_id: 'p1', root_user_id: 'd', root_handle: 'david' },
    { id: 'o2', created_at: NOW - 2 * DAY_MS, reply_to_id: 'p2', conversation_id: 'p2', root_user_id: 'd', root_handle: 'david' },
  ];
  const r = ranking(events, rules({ windowDays: 7, minCount: 2, topN: 10 }), NOW, out, true);
  assert.deepEqual(r.rows.map((x) => [x.actor_id, x.rank]), [['a', 1]]);
  assert.deepEqual(
    r.allRows.map((x) => [x.actor_id, x.rank, x.count, x.replied]),
    [['a', 1, 2, 0], ['b', null, 1, 0], ['d', null, 0, 2]],
    'allRows 包含 7 天窗口内所有互动成员，未上榜项 rank 为 null，窗口外不混入',
  );
});

test('AI 账号排除榜单：开启 showAiTag 与 aiExcludeBoard 时从榜单与快照排除，但全库搜索保留', () => {
  const events = [ev(1, 'bot', 1), ev(2, 'bot', 2), ev(3, 'bot', 3), ev(4, 'friend', 1), ev(5, 'friend', 2)];
  const excluded = new Set(['bot']);
  const on = ranking(events, rules({ showAiTag: true, aiExcludeBoard: true }), NOW, [], false, excluded);
  assert.deepEqual(on.rows.map((r) => r.actor_id), ['friend']);
  assert.deepEqual([on.people, on.replies], [1, 2]);
  assert.equal(on.allRows.find((r) => r.actor_id === 'bot')?.rank, null, '全库搜索保留被排除成员且 rank 为 null');
  assert.deepEqual(Object.keys(badgeSnapshot(events, rules({ showAiTag: true, aiExcludeBoard: true }), NOW, [], false, excluded)), ['friend']);

  assert.deepEqual(ranking(events, rules({ showAiTag: true, aiExcludeBoard: false }), NOW, [], false, excluded).rows.map((r) => r.actor_id), ['bot', 'friend']);
  assert.deepEqual(ranking(events, rules({ showAiTag: false, aiExcludeBoard: true }), NOW, [], false, excluded).rows.map((r) => r.actor_id), ['bot', 'friend']);
});

test('蓝 V 状态聚合：按全库最新已知布尔值收敛，跨短时间窗不丢蓝 V 身份', () => {
  const events = [
    { ...ev(1, 'blue', 20), blue_verified: true }, // 20 天前记录过蓝 V
    { ...ev(2, 'blue', 2) }, // 7 天内旧版记录缺字段，切 7 天窗仍保留已知 true
    { ...ev(3, 'blue', 1) },
    { ...ev(4, 'drop', 3), blue_verified: true },
    { ...ev(5, 'drop', 1), blue_verified: false }, // 最新一条明确掉蓝 V，更新为 false
    { ...ev(6, 'old', 2) },
    { ...ev(7, 'old', 1) },
  ];
  const r = ranking(events, rules({ windowDays: 7, minCount: 2 }), NOW);
  const byId = Object.fromEntries(r.rows.map((x) => [x.actor_id, x.blue_verified]));
  assert.equal(byId.blue, true);
  assert.equal(byId.drop, false);
  assert.equal(byId.old, null);
});

test('userMeta 融合：userMeta 最新蓝 V 与关系状态覆盖旧事件值，缺省字段回退事件已知值', () => {
  const events = [
    { ...ev(1, 'u1', 2), blue_verified: true },
    { ...ev(2, 'u1', 1), blue_verified: true },
    { ...ev(3, 'u2', 2) },
    { ...ev(4, 'u2', 1) },
    { ...ev(5, 'u3', 2), blue_verified: true },
    { ...ev(6, 'u3', 1) },
  ];
  const userMeta = {
    u1: { blue: false, rel: 'mutual' }, // 最新校准掉蓝 V 且为互关
    u2: { blue: true, rel: 'fan' }, // 全站浏览补齐蓝 V 与粉丝
    u3: { rel: 'following' }, // 仅更新关系，蓝 V 回退事件已知 true
  };
  const r = ranking(events, rules({ windowDays: 7, minCount: 2 }), NOW, [], false, null, { userMeta });
  const byId = Object.fromEntries(r.rows.map((x) => [x.actor_id, { blue: x.blue_verified, rel: x.rel }]));
  assert.deepEqual(byId.u1, { blue: false, rel: 'mutual' });
  assert.deepEqual(byId.u2, { blue: true, rel: 'fan' });
  assert.deepEqual(byId.u3, { blue: true, rel: 'following' });
});

test('新记录缺少作者资料时，不得覆盖旧记录已知的 handle/name/avatar', () => {
  const events = [
    { ...ev(1, 'u1', 3), actor_handle: 'alice', actor_name: 'Alice', actor_avatar: 'https://pbs.twimg.com/a.jpg' },
    { ...ev(2, 'u1', 1), actor_handle: '', actor_name: '', actor_avatar: '' },
  ];
  const r = ranking(events, rules({ windowDays: 7, minCount: 2 }), NOW);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].handle, 'alice');
  assert.equal(r.rows[0].name, 'Alice');
  assert.equal(r.rows[0].avatar, 'https://pbs.twimg.com/a.jpg');
});

test('榜单筛选（蓝 V / 互关 / 粉丝）：ranking 与 badgeSnapshot 口径一致，仅筛选不改数据', () => {
  const events = [
    ev(1, 'u_bm', 1), ev(2, 'u_bm', 2), ev(3, 'u_bm', 3), // 3 次：蓝 V + 互关
    ev(4, 'u_bf', 1), ev(5, 'u_bf', 2), // 2 次：蓝 V + 单向粉丝
    ev(6, 'u_m', 1), ev(7, 'u_m', 2), ev(8, 'u_m', 3), ev(9, 'u_m', 4), // 4 次：非蓝 V + 互关
    ev(10, 'u_none', 1), ev(11, 'u_none', 2), // 2 次：蓝 V + 无关注关系
  ];
  const userMeta = {
    u_bm: { blue: true, rel: 'mutual' },
    u_bf: { blue: true, rel: 'fan' },
    u_m: { blue: false, rel: 'mutual' },
    u_none: { blue: true, rel: 'none' },
  };

  // 只看蓝 V
  const rBlue = rules({ windowDays: 7, minCount: 2, filterBlue: true });
  const bBlue = ranking(events, rBlue, NOW, [], false, null, { userMeta });
  assert.deepEqual(bBlue.rows.map((x) => [x.actor_id, x.rank]), [['u_bm', 1], ['u_bf', 2], ['u_none', 3]]);
  assert.deepEqual([bBlue.people, bBlue.replies], [3, 7]);
  assert.equal(bBlue.allRows.find((x) => x.actor_id === 'u_m')?.rank, null);
  const sBlue = badgeSnapshot(events, rBlue, NOW, [], false, null, { userMeta });
  assert.deepEqual(Object.entries(sBlue).map(([k, v]) => [k, v.rank]), [['u_bm', 1], ['u_bf', 2], ['u_none', 3]]);

  // 互关 + 粉丝（组内并集）且 蓝 V（交集）
  const rCombo = rules({ windowDays: 7, minCount: 2, filterBlue: true, filterMutual: true, filterFan: true });
  const bCombo = ranking(events, rCombo, NOW, [], false, null, { userMeta });
  assert.deepEqual(bCombo.rows.map((x) => [x.actor_id, x.rank]), [['u_bm', 1], ['u_bf', 2]]);
  assert.deepEqual([bCombo.people, bCombo.replies], [2, 5]);
  const sCombo = badgeSnapshot(events, rCombo, NOW, [], false, null, { userMeta });
  assert.deepEqual(Object.entries(sCombo).map(([k, v]) => [k, v.rank]), [['u_bm', 1], ['u_bf', 2]]);

  // 仅单向粉丝
  const rFan = rules({ windowDays: 7, minCount: 2, filterFan: true });
  const sFan = badgeSnapshot(events, rFan, NOW, [], false, null, { userMeta });
  assert.deepEqual(Object.entries(sFan).map(([k, v]) => [k, v.rank]), [['u_bf', 1]]);

  // 关闭全部筛选后完整恢复
  const rAll = rules({ windowDays: 7, minCount: 2 });
  assert.deepEqual(ranking(events, rAll, NOW, [], false, null, { userMeta }).rows.map((x) => x.actor_id), ['u_m', 'u_bm', 'u_bf', 'u_none']);
});
