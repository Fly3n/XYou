import test from 'node:test';
import assert from 'node:assert/strict';
import { putEvents, getEvents, getSettings, OUT } from '../src/db.js';
import { createBgEnv } from './helpers/bg-env.mjs';

const env = await createBgEnv();
const { DAY, store, send, pageSend, listeners, boardRows, setSettings } = env;

test.after(() => env.restore());

test('快照补齐、双向明细、全量导出、清空数据与 90 天自动清理', async () => {
  await setSettings({ windowDays: 15 });
  const now = Date.now();
  await putEvents('me', [
    { id: '101', actor_id: '2', actor_handle: 'fan', actor_name: 'Fan', actor_avatar: '', created_at: now - 1 * DAY, target_post_id: '50', conversation_id: '50', root_mine: true, text: '第一条' },
    { id: '102', actor_id: '2', actor_handle: 'fan', actor_name: 'Fan', actor_avatar: '', created_at: now - 2 * DAY, target_post_id: '51', conversation_id: '51', root_mine: true, text: '第二条' },
    { id: '103', actor_id: '3', actor_handle: 'other', actor_name: 'Other', actor_avatar: '', created_at: now - 3 * DAY, target_post_id: '61', conversation_id: '60', root_mine: false, text: '他帖下' },
  ]);
  await putEvents('me', [
    { id: '201', created_at: now - 0.5 * DAY, reply_to_id: '70', to_user_id: '2', root_user_id: '2', root_handle: 'fan', conversation_id: '70', text: '我回Fan' },
  ], OUT);

  await pageSend({ type: 'xir:hello', handle: 'Me', userId: '1' });
  assert.ok(store['snap:me'].users.fan);
  // 模拟真实 Chromium storage.local (base::Value::Dict) 将所有对象键按字母序重排后读回，refreshSnapshot 不应误判变更重复写盘
  const sortKeysDeep = (v) => (
    !v || typeof v !== 'object' ? v
      : Array.isArray(v) ? v.map(sortKeysDeep)
        : Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeysDeep(v[k])]))
  );
  store['snap:me'] = sortKeysDeep(store['snap:me']);
  const snapAtBefore = store['snap:me'].at;
  env.advanceNow(5_000);
  await pageSend({ type: 'xir:hello', handle: 'Me', userId: '1' });
  assert.equal(store['snap:me'].at, snapAtBefore, '键序重排但内容未变时不应重写 snap:*');
  delete store['snap:me'].users.fan.color;
  await pageSend({ type: 'xir:hello', handle: 'Me', userId: '1' });
  assert.equal(store['snap:me'].users.fan.color, 'gray');

  const detail = await send({ type: 'getReplies', account: 'me', actorId: '2' });
  assert.equal(detail.total, 2);
  assert.equal(detail.outbound.total, (await boardRows()).find((row) => row.actor_id === '2').replied);
  assert.equal((await send({ type: 'getReplies', account: 'me', actorId: '3' })).total, 0, '别人帖子下的不算');

  const st = await send({ type: 'getAccountState', account: 'me' });
  assert.deepEqual([st.db.in.count, st.db.out.count], [3, 1]);

  // 90 天过期数据滚动清理（通过 tick 闹钟触发：同步清理过期 userMeta 与过期排期历史摘要）
  await putEvents('me', [
    { id: 'old-1', actor_id: '2', actor_handle: 'fan', actor_name: 'Fan', created_at: now - 95 * DAY, target_post_id: '1', conversation_id: '1', root_mine: true, text: '过期' },
  ]);
  store['userMeta:me'] = {
    '2': { blue: true, rel: 'mutual', at: now - 10 * DAY },
    '99': { blue: true, rel: 'fan', at: now - 95 * DAY },
  };
  store['scheduled:me'] = {
    items: [],
    recentSent: [{ id: 's-old', executeAt: now - 3 * DAY, text: '3 天前已发排期摘要' }],
    syncedAt: now - 95 * DAY,
  };
  await listeners.alarm({ name: 'tick' });
  assert.equal((await getEvents('me')).some((e) => e.id === 'old-1'), false, '超过 90 天记录自动清理');
  assert.equal(store['userMeta:me']['99'], undefined, '超过 90 天的 userMeta 缓存同步清理');
  assert.ok(store['userMeta:me']['2'], '90 天内的 userMeta 保留');
  assert.equal(store['scheduled:me'], undefined, '过期排期历史摘要自动清理');
  assert.ok(store['cursor:me'].prunedAt);

  // 并发修改互不干扰的设置项应串行落盘，不互相覆盖
  await Promise.all([
    send({ type: 'setSettings', account: 'me', patch: { showRel: false } }),
    send({ type: 'setSettings', account: 'me', patch: { showPlace: false } }),
  ]);
  const concurrentSettings = await getSettings('me');
  assert.deepEqual([concurrentSettings.showRel, concurrentSettings.showPlace], [false, false], '并发 setSettings 不丢失任一开关');
  const badPatch = await send({ type: 'setSettings', account: 'me', patch: null });
  assert.match(badPatch.error, /无效/);
  const missingAccount = await send({ type: 'setSettings', patch: { showRel: true } });
  assert.match(missingAccount.error, /尚未开启/);
  assert.equal(store['settings:undefined'], undefined, '缺失 account 的账号级 RPC 不应污染存储');

  // 清空数据（含 domWarning）
  store['domWarning:me'] = { at: Date.now() };
  assert.deepEqual(await send({ type: 'clearData', account: 'me' }), { ok: true });
  assert.equal((await getEvents('me')).length, 0);
  assert.equal((await getEvents('me', OUT)).length, 0);
  assert.equal(store['domWarning:me'], undefined, '清空数据时同步清理 domWarning');
});

test('JSON 备份导出与安全合并恢复：校验格式、账号归属、去重保事实、设置还原与扩展标签页放行', async () => {
  await send({ type: 'clearData', account: 'me' });
  const base = Date.now();
  await putEvents('me', [
    { id: 'in-1', actor_id: '2', actor_handle: 'alice', actor_name: 'Alice', actor_avatar: 'https://img/a', created_at: base - 1000, target_post_id: '10', conversation_id: '10', root_mine: true, text: '已有正文' },
  ]);
  await putEvents('me', [
    { id: 'out-1', created_at: base - 500, reply_to_id: '20', to_user_id: '2', root_user_id: '2', root_handle: 'alice', conversation_id: '20', text: '我回Alice' },
    { id: 'out-own', created_at: base - 400, reply_to_id: '10', to_user_id: '1', root_user_id: '1', root_handle: 'me', conversation_id: '10', own: true, text: '自回复旁证' },
  ], OUT);
  await send({ type: 'setSettings', account: 'me', patch: { minCount: 3, topN: 150 } });

  const backup = await send({ type: 'exportBackup', account: 'me' });
  assert.equal(backup.format, 'xyou-backup');
  assert.equal(backup.version, 1);
  assert.ok(backup.exportedAtISO && backup._readme?.description && backup._readme?.fields?.inbound, 'JSON 备份自带清晰文字说明，方便 AI 读取');
  assert.equal(backup.account.userId, '1');
  assert.equal(backup.account.handle, 'Me');
  assert.equal(backup.settings.minCount, 3);
  assert.equal(backup.inbound.length, 1);
  assert.equal(backup.out.length, 2, '备份保留 own 旁证以完整还原对话归属');
  assert.equal('account' in backup.inbound[0], false, '导出时剥离内部 account 键');

  const badFmt = await send({ type: 'importBackup', account: 'me', backup: { format: 'other', version: 1, inbound: [], out: [] } });
  assert.match(badFmt.error, /格式不正确/);

  const wrongAcc = await send({ type: 'importBackup', account: 'me', backup: { ...backup, account: { userId: '999', handle: 'other' } } });
  assert.match(wrongAcc.error, /@other/);

  await send({ type: 'clearData', account: 'me' });
  await send({ type: 'setSettings', account: 'me', patch: { minCount: 2, topN: 100 } });
  const restored = await send({ type: 'importBackup', account: 'me', backup });
  assert.equal(restored.ok, true);
  assert.equal(restored.inAdded, 1);
  assert.equal(restored.outAdded, 1, '恢复提示条数与导出/数据详情口径一致，不含 own 旁证');
  assert.equal(restored.outTotal, 1);
  assert.equal((await getEvents('me', OUT)).length, 2, 'own 旁证仍 100% 完整恢复进底层 OUT 表');
  assert.equal(restored.settingsRestored, true);
  assert.equal((await getSettings('me')).minCount, 3);

  // 缺 userId 的备份默认拦下要求二次确认；确认后再静默跳过坏条、恢复合法条目并原样保留 blue_verified
  const missingUidBackup = {
    format: 'xyou-backup',
    version: 1,
    inbound: [
      { bad: true },
      { id: 'in-partial', actor_id: '5', actor_handle: 'carol', actor_name: 'Carol', actor_avatar: 'https://evil.example/tracker.png', blue_verified: true, created_at: base - 100, target_post_id: '12', conversation_id: '12', root_mine: true, text: '可恢复' },
    ],
    out: [{ broken: 1 }],
  };
  const needConfirm = await send({ type: 'importBackup', account: 'me', backup: missingUidBackup });
  assert.equal(needConfirm.needsConfirm, true, '缺账号 ID 的备份必须二次确认，不静默混入');
  assert.equal(needConfirm.reason, 'missing_account_id');

  const partial = await send({ type: 'importBackup', account: 'me', backup: missingUidBackup, allowMissingAccountId: true });
  assert.equal(partial.ok, true);
  assert.equal(partial.inAdded, 1, '二次确认后跳过坏条，合法条目正常恢复');
  assert.equal(partial.outAdded, 0);
  const restoredCarol = (await getEvents('me')).find((e) => e.id === 'in-partial');
  assert.equal(restoredCarol?.blue_verified, true, '恢复备份原样保留蓝 V 字段');
  assert.equal(restoredCarol?.actor_avatar, '', '非 twimg.com 域名的头像链接被白名单拦截');

  const merged = await send({
    type: 'importBackup',
    account: 'me',
    backup: {
      ...backup,
      inbound: [
        { ...backup.inbound[0], text: '', root_mine: null },
        { id: 'in-2', actor_id: '3', actor_handle: 'bob', actor_name: 'Bob', created_at: base - 200, target_post_id: '11', conversation_id: '11', root_mine: true, text: '新回复' },
      ],
      out: backup.out,
      settings: { minCount: 999, topN: 9999 },
    },
  });
  assert.equal(merged.ok, true);
  assert.equal(merged.inAdded, 1);
  assert.equal(merged.outAdded, 0);
  const row1 = (await getEvents('me')).find((r) => r.id === 'in-1');
  assert.equal(row1.text, '已有正文');
  assert.equal(row1.root_mine, true);
  assert.equal((await getSettings('me')).topN, 500);
  assert.ok(store['snap:me']);

  const extTabState = await send(
    { type: 'getState' },
    { id: chrome.runtime.id, tab: { id: 99 }, url: chrome.runtime.getURL('src/ui/popup.html?mode=tab&tab=settings') },
  );
  assert.ok(extTabState.accounts?.me, '扩展自身标签页应允许调用弹窗 RPC');
  const webTabState = await send(
    { type: 'getState' },
    { id: chrome.runtime.id, tab: { id: 1 }, url: 'https://x.com/home' },
  );
  assert.match(webTabState.error, /请从插件弹窗操作/, '普通网页内容脚本仍禁止调用弹窗 RPC');
});

test('调试日志开关（默认关闭零写入、开启记录 72 小时全链路、关闭保留旧日志且支持导出与清空）', async () => {
  const { pageSend } = env;
  await send({ type: 'clearDebugLogs', account: 'me' });
  await send({ type: 'setSettings', account: 'me', patch: { debugLog: false, showSchedule: true } });

  // 默认关闭时：发原创主帖业务照常更新 lastPostAt，但不写任何调试日志
  const postBody = JSON.stringify({
    data: {
      create_tweet: {
        tweet_results: {
          result: {
            rest_id: '9001',
            core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
            legacy: { id_str: '9001', user_id_str: '1', full_text: '主帖', created_at: new Date().toUTCString(), conversation_id_str: '9001' },
          },
        },
      },
    },
  });
  await pageSend({ type: 'xir:outbound:tap', text: postBody });
  assert.ok(store['lastPostAt:me'] > 0, '关闭调试日志不影响业务记录 lastPostAt');
  const exportedOff = await send({ type: 'exportDebugLogs', account: 'me' });
  assert.equal(exportedOff.format, 'xyou-debug-logs');
  assert.equal(exportedOff.retentionHours, 72);
  assert.equal(exportedOff.count, 0, '关闭调试日志时不写入任何调试日志');

  // 开启调试日志：全链路记录（含 setSettings 与原创主帖 outbound_post_tap）
  await send({ type: 'setSettings', account: 'me', patch: { debugLog: true } });
  await pageSend({ type: 'xir:outbound:tap', text: postBody });
  const exportedOn = await send({ type: 'exportDebugLogs', account: 'me' });
  assert.ok(exportedOn.count >= 2);
  assert.ok(exportedOn.logs.some((e) => e.event === 'outbound_post_tap' && e.updatedLastPostAt === true));
  assert.ok(exportedOn.lastPostAt > 0);

  // 关闭调试日志开关不清空已有日志，方便关闭后仍可导出
  await send({ type: 'setSettings', account: 'me', patch: { debugLog: false } });
  const exportedAfterOff = await send({ type: 'exportDebugLogs', account: 'me' });
  assert.equal(exportedAfterOff.count, exportedOn.count, '关闭开关不清空已有日志');

  // 手动清空日志后归零
  assert.deepEqual(await send({ type: 'clearDebugLogs', account: 'me' }), { ok: true });
  const exportedCleared = await send({ type: 'exportDebugLogs', account: 'me' });
  assert.equal(exportedCleared.count, 0);
});

test('榜单筛选持久化并联动页面小药丸快照，userMeta 补齐后自动刷新快照', async () => {
  await send({ type: 'clearData', account: 'me' });
  await setSettings({ windowDays: 15, minCount: 2, filterBlue: false, filterMutual: false, filterFan: false });
  const now = Date.now();
  await putEvents('me', [
    { id: '901', actor_id: '201', actor_handle: 'alice', actor_name: 'Alice', actor_avatar: '', created_at: now - 1 * DAY, target_post_id: '50', conversation_id: '50', root_mine: true, text: 'a1' },
    { id: '902', actor_id: '201', actor_handle: 'alice', actor_name: 'Alice', actor_avatar: '', created_at: now - 2 * DAY, target_post_id: '51', conversation_id: '51', root_mine: true, text: 'a2' },
    { id: '903', actor_id: '202', actor_handle: 'bob', actor_name: 'Bob', actor_avatar: '', created_at: now - 1 * DAY, target_post_id: '52', conversation_id: '52', root_mine: true, text: 'b1' },
    { id: '904', actor_id: '202', actor_handle: 'bob', actor_name: 'Bob', actor_avatar: '', created_at: now - 2 * DAY, target_post_id: '53', conversation_id: '53', root_mine: true, text: 'b2' },
    { id: '905', actor_id: '202', actor_handle: 'bob', actor_name: 'Bob', actor_avatar: '', created_at: now - 3 * DAY, target_post_id: '54', conversation_id: '54', root_mine: true, text: 'b3' },
  ]);

  // 仅先补齐 alice 为蓝 V + 互关
  await pageSend({ type: 'xir:userMeta', userId: '1', items: [{ id: '201', blue: true, rel: 'mutual' }] });

  // 开启「蓝 V + 互关」筛选（持久化到 settings）
  assert.deepEqual(await send({ type: 'setSettings', account: 'me', patch: { filterBlue: true, filterMutual: true } }), { ok: true });

  // 模拟弹窗关闭重开：重新读取账号状态，筛选状态保持选中
  const state = await send({ type: 'getAccountState', account: 'me' });
  assert.equal(state.settings.filterBlue, true);
  assert.equal(state.settings.filterMutual, true);
  assert.equal(state.settings.filterFan, false);

  // 榜单列表与页面快照同步只包含 alice（且排第 1）
  const board1 = await send({ type: 'getBoard', account: 'me' });
  assert.deepEqual(board1.rows.map((r) => [r.handle, r.rank]), [['alice', 1]]);
  assert.deepEqual(Object.keys(store['snap:me'].users), ['alice']);
  assert.equal(store['snap:me'].users.alice.rank, 1);

  // 后续刷 X 页面补齐 bob 也为蓝 V + 互关：快照应自动刷新，bob 升至第 1、alice 降至第 2
  const metaRes = await pageSend({ type: 'xir:userMeta', userId: '1', items: [{ id: '202', blue: true, rel: 'mutual' }] });
  assert.equal(metaRes.updated, 1);
  assert.deepEqual(Object.entries(store['snap:me'].users).map(([k, v]) => [k, v.rank]), [['bob', 1], ['alice', 2]]);

  // 关闭筛选后完整恢复，底层互动记录零修改
  await send({ type: 'setSettings', account: 'me', patch: { filterBlue: false, filterMutual: false } });
  const boardAll = await send({ type: 'getBoard', account: 'me' });
  assert.deepEqual(boardAll.rows.map((r) => r.handle), ['bob', 'alice']);
  assert.equal((await getEvents('me')).length, 5);
});
