import test from 'node:test';
import assert from 'node:assert/strict';
import { readDiagnostics } from '../src/diagnostics.js';
import { createBgEnv } from './helpers/bg-env.mjs';

const env = await createBgEnv();
const { store, sessionStore, alarms, server, sessions, tabUrls, staleTabs, loadingTabs, hiddenTabs, reloadCalls, listeners, feed, send, pageSend, fire, until } = env;

test.after(() => env.restore());

test('多账号启用、定时更新、排期与切号隔离', { timeout: 10_000 }, async () => {
  sessions.set(9, { userId: '9', handle: 'New' });
  env.setActiveTab(9);
  assert.deepEqual((await send({ type: 'getState' })).active, { userId: '9', handle: 'New', account: null });
  assert.deepEqual(await pageSend({ type: 'xir:hello' }, 9), { account: null });
  const scheduled = (id) => ({ data: { scheduled_tweet_list: [{ id, execute_at: Date.now() + 60_000 }] } });
  const native = (id) => ({ type: 'xir:scheduled:tap', text: JSON.stringify(scheduled(id)) });
  await pageSend(native('disabled'), 9);
  assert.match((await send({ type: 'startBackfill', account: 'uid-9' })).error, /尚未开启/);
  assert.equal(store['scheduled:uid-9'], undefined);

  assert.match((await send({ type: 'setAccountEnabled', enabled: true, userId: '8' })).error, /重试/);
  assert.deepEqual(await send({ type: 'setAccountEnabled', enabled: true, userId: '9' }), { ok: true, account: 'uid-9' });
  assert.deepEqual(await pageSend({ type: 'xir:hello' }, 9), { account: 'uid-9' });
  // 新账号发帖排期默认关闭，开启后再参与排期旁听
  assert.deepEqual(await pageSend(native('default-off'), 9), { skipped: 'schedule_disabled' });
  await send({ type: 'setSettings', account: 'me', patch: { showSchedule: true } });
  await send({ type: 'setSettings', account: 'uid-9', patch: { showSchedule: true } });
  await pageSend(native('first'), 1);
  await pageSend(native('second'), 9);
  assert.equal(store['scheduled:me'].items[0].id, 'first');
  assert.equal(store['scheduled:uid-9'].items[0].id, 'second');
  await pageSend(native('wrong-identity'), 9, '1');
  assert.equal(store['scheduled:me'].items[0].id, 'first');
  assert.equal(store['scheduled:uid-9'].items[0].id, 'second');

  const newest = feed[0].id_str;
  for (const account of ['me', 'uid-9']) {
    store[`cursor:${account}`] = { syncedId: newest, nextIncAt: 0, lastManualAt: 0 };
  }
  // 启动时不安排任何后台定时抓取闹钟，并清理旧版遗留的非手动闹钟
  await chrome.alarms.create('inc:me', { when: Date.now() + 1_000 });
  await chrome.alarms.create('out:uid-9', { when: Date.now() + 1_000 });
  await listeners.startup();
  assert.equal(alarms['inc:me'], undefined, '启动后清理旧版非手动入站闹钟');
  assert.equal(alarms['inc:uid-9'], undefined, '启动后不安排后台定时入站闹钟');
  assert.equal(alarms['out:uid-9'], undefined, '启动后清理旧版非手动出站闹钟');
  const originalSend = chrome.tabs.sendMessage;
  const requested = [];
  let releaseFirst;
  const firstFetchHeld = new Promise((resolve) => { releaseFirst = resolve; });
  let held = false;
  let fail429Once = false;
  chrome.tabs.sendMessage = async (id, msg) => {
    if (msg.type !== 'xir:fetch') return originalSend(id, msg);
    requested.push([id, msg.userId, msg.kind]);
    if (fail429Once && msg.userId === '9') {
      fail429Once = false;
      return { ok: false, status: 429, userId: msg.userId, rateResetAt: null };
    }
    if (!held) {
      held = true;
      await firstFetchHeld;
    }
    return originalSend(id, msg);
  };
  try {
    await pageSend({ type: 'xir:tpl', kind: 'mentions', url: 'https://x.com/i/api/graphql/Q9/NotificationsTimeline?variables=%7B%22timeline_type%22%3A%22Mentions%22%7D' }, 9);
    const firstManual = send({ type: 'updateNowWithReceipt', account: 'me' });
    await until(() => requested.length === 1, '第一份手动请求开始');
    const secondManual = await send({ type: 'updateNowWithReceipt', account: 'uid-9' });
    assert.match(secondManual.error, /已有读取任务正在运行/, '同时手动更新时只有一份占用全局读取锁');
    assert.equal(requested.length, 1);
    releaseFirst();
    assert.equal((await firstManual).ok, true);
    assert.equal((await send({ type: 'updateNowWithReceipt', account: 'uid-9' })).ok, true);
    assert.deepEqual([...new Set(requested.map(([id, uid]) => `${id}:${uid}`))].sort(), ['1:1', '9:9']);
    assert.ok(store['cursor:me'].inLastReadAt);
    assert.ok(store['cursor:uid-9'].inLastReadAt);

    // 排期纯旁听增量维护（零主动请求）：新建追加、删除移除、自然到点后全量校准保留 24 小时已发参考
    const beforeSchedOps = requested.length;
    const tCreate = Date.now() + 2 * 3_600_000;
    const createRes = await pageSend({
      type: 'xir:postEvent',
      op: 'CreateScheduledTweet',
      at: Date.now(),
      req: JSON.stringify({ variables: { execute_at: Math.floor(tCreate / 1000), post_tweet_request: { status: '新增测试排期' } } }),
      res: JSON.stringify({ data: { tweet: { rest_id: 'sched-new' } } }),
    }, 9);
    assert.equal(createRes.ok, true);
    assert.ok(store['scheduled:uid-9'].items.some((x) => x.id === 'sched-new' && x.text === '新增测试排期'));
    assert.equal(requested.length, beforeSchedOps, '排期新建零主动请求');

    const delRes = await pageSend({
      type: 'xir:postEvent',
      op: 'DeleteScheduledTweet',
      at: Date.now(),
      req: JSON.stringify({ variables: { scheduled_tweet_id: 'sched-new' } }),
      res: JSON.stringify({ data: { scheduledtweet_delete: 'Done' } }),
    }, 9);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.removed, 1);
    assert.equal(store['scheduled:uid-9'].items.some((x) => x.id === 'sched-new'), false);

    // 旧排期 'second' 到点后，即便点开「已排期帖子」全量校准返回不含它的新列表，也会归档进 recentSent 保留 24 小时
    env.advanceNow(10 * 60_000);
    await pageSend(native('third'), 9);
    assert.deepEqual(store['scheduled:uid-9'].items.map((x) => x.id), ['third']);
    assert.deepEqual(store['scheduled:uid-9'].recentSent.map((x) => x.id), ['second'], '到点发出的排期在全量校准后保留为近期已发参考');
    assert.equal(requested.length, beforeSchedOps, '排期全程零主动请求');

    // 关闭发帖排期总开关（showSchedule: false）：后台彻底停用排期旁听与日志写入，开启后恢复
    await send({ type: 'setSettings', account: 'uid-9', patch: { showSchedule: false } });
    assert.equal(store['snap:uid-9'].show.schedule, false, '快照同步下发排期关闭状态');
    const schedLogsBefore = (await readDiagnostics()).filter((e) => e.account === 'uid-9' && e.source === 'scheduled').length;
    assert.deepEqual(await pageSend(native('ignored-when-off'), 9), { skipped: 'schedule_disabled' });
    assert.deepEqual(await pageSend({
      type: 'xir:postEvent',
      op: 'CreateScheduledTweet',
      at: Date.now(),
      req: JSON.stringify({ variables: { execute_at: Math.floor((Date.now() + 3 * 3_600_000) / 1000), post_tweet_request: { status: '关闭期间不记' } } }),
      res: JSON.stringify({ data: { tweet: { rest_id: 'sched-off' } } }),
    }, 9), { skipped: 'schedule_disabled' });
    assert.deepEqual(await pageSend({
      type: 'xir:postEvent',
      op: 'DeleteScheduledTweet',
      at: Date.now(),
      req: JSON.stringify({ variables: { scheduled_tweet_id: 'third' } }),
      res: JSON.stringify({ data: { scheduledtweet_delete: 'Done' } }),
    }, 9), { skipped: 'schedule_disabled' });
    assert.deepEqual(store['scheduled:uid-9'].items.map((x) => x.id), ['third'], '关闭排期后缓存不被改写');
    const schedLogsAfter = (await readDiagnostics()).filter((e) => e.account === 'uid-9' && e.source === 'scheduled').length;
    assert.equal(schedLogsAfter, schedLogsBefore, '关闭排期后不再记录排期诊断日志');
    await send({ type: 'setSettings', account: 'uid-9', patch: { showSchedule: true } });
    assert.equal((await pageSend(native('resumed-after-on'), 9)).ok, true);
    assert.deepEqual(store['scheduled:uid-9'].items.map((x) => x.id), ['resumed-after-on'], '重新开启排期后恢复旁听更新');

    // 任一入口 429 后整个账号统一进入退避，回填、手动更新和出站都不能绕过去继续请求
    store['cursor:uid-9'].lastManualAt = 0;
    fail429Once = true;
    await send({ type: 'updateNowWithReceipt', account: 'uid-9' });
    assert.ok(store['cursor:uid-9'].rateUntil > Date.now(), '同一个账号的主动读取一起暂停');
    assert.equal(store['cursor:uid-9'].rate429Count, 1, '账号级连续 429 计数从一处累加');

    const blockedBefore = requested.length;
    assert.match((await send({ type: 'syncOutNow', account: 'uid-9' })).error, /退避/);
    assert.match((await send({ type: 'startBackfill', account: 'uid-9' })).error, /退避/);
    store['cursor:uid-9'].lastManualAt = 0;
    assert.match((await send({ type: 'updateNowWithReceipt', account: 'uid-9' })).error, /退避/);
    assert.equal(requested.length, blockedBefore, '退避期内所有主动读取都不发请求');

    // 退避只属于当前账号，不能把另一个正常账号一起封住
    const meCalls = requested.filter(([, uid]) => uid === '1').length;
    Object.assign(store['cursor:me'], { nextIncAt: 0, lastManualAt: 0, lastAttemptAt: 0, rateUntil: 0, rate429Count: 0 });
    assert.equal((await send({ type: 'updateNowWithReceipt', account: 'me' })).ok, true);
    assert.ok(requested.filter(([, uid]) => uid === '1').length > meCalls, '另一个账号照常手动更新');

    await send({ type: 'setAccountEnabled', enabled: false, account: 'uid-9' });
    assert.equal(alarms['inc:uid-9'], undefined);
    const before = requested.length;
    assert.match((await send({ type: 'updateNowWithReceipt', account: 'uid-9' })).error, /尚未开启/);
    assert.equal(requested.length, before);
    assert.ok(store['cursor:uid-9'].inLastReadAt, '关闭账号保留已读进度');
    const logs = (await readDiagnostics()).filter((r) => r.account === 'me');
    assert.equal(logs.some((r) => r.tabId === 9), false);

    // dismissAlert：普通告警可关闭，硬熔断告警拒绝误关
    store['alert:me'] = { at: Date.now(), message: '临时提示' };
    assert.deepEqual(await send({ type: 'dismissAlert', account: 'me' }), { ok: true });
    assert.equal(store['alert:me'], undefined);
    store['alert:me'] = { at: Date.now(), message: '硬熔断告警' };
    store['cursor:me'].circuitBroken = { at: Date.now(), code: 326, reason: 'locked' };
    assert.match((await send({ type: 'dismissAlert', account: 'me' })).error, /熔断/);
    assert.ok(store['alert:me'], '硬熔断告警不能通过关闭按钮绕过');
    delete store['cursor:me'].circuitBroken;
    delete store['alert:me'];
  } finally {
    chrome.tabs.sendMessage = originalSend;
  }
});

test('扩展重载不静默自动刷新 X 页面，但 getState 如实上报 stalePage 与 visibleOnline', { timeout: 10_000 }, async () => {
  env.setActiveTab(1);
  staleTabs.add(1);
  const before = reloadCalls.length;
  await listeners.startup();
  const stateStale = await send({ type: 'getState' });
  assert.equal(reloadCalls.length, before, '扩展启动或打开弹窗绝不静默自动刷新用户 X 页面');
  assert.equal(stateStale.stalePage, true, '前台 X 页面挂着旧脚本时通过 stalePage 提示用户手动刷新');
  assert.equal(alarms.staleTabs, undefined, '不再创建自动刷页闹钟');

  staleTabs.delete(1);
  const stateFresh = await send({ type: 'getState' });
  assert.equal(stateFresh.stalePage, false, '页面连接当前版本后 stalePage 为 false');
  assert.deepEqual(stateFresh.visibleOnline, ['me'], '前台可见的已启用账号计入 visibleOnline');

  // 所有 X 页面均在后台时：online 仍为 ['me']，但 visibleOnline 为空（弹窗据此防误点手动补读）
  hiddenTabs.add(1);
  hiddenTabs.add(4);
  try {
    const stateHidden = await send({ type: 'getState' });
    assert.deepEqual(stateHidden.online, ['me']);
    assert.deepEqual(stateHidden.visibleOnline, []);
  } finally {
    hiddenTabs.delete(1);
    hiddenTabs.delete(4);
  }
});
