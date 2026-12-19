import test from 'node:test';
import assert from 'node:assert/strict';
import { readDiagnostics } from '../src/diagnostics.js';
import { createBgEnv } from './helpers/bg-env.mjs';

const env = await createBgEnv();
const { store, alarms, sessions, staleTabs, loadingTabs, reloadCalls, badgeState, listeners, send, pageSend } = env;

test.after(() => env.restore());

test('多账号启用、排期旁听与切号隔离（全程零主动请求）', async () => {
  sessions.set(9, { userId: '9', handle: 'New' });
  env.setActiveTab(9);
  assert.deepEqual((await send({ type: 'getState' })).active, { userId: '9', handle: 'New', account: null });
  assert.deepEqual(await pageSend({ type: 'xir:hello' }, 9), { account: null });
  const scheduled = (id) => ({ data: { scheduled_tweet_list: [{ id, execute_at: Date.now() + 60_000 }] } });
  const native = (id) => ({ type: 'xir:scheduled:tap', text: JSON.stringify(scheduled(id)) });
  await pageSend(native('disabled'), 9);
  assert.match((await send({ type: 'clearData', account: 'uid-9' })).error, /尚未开启/);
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
  // 错误 activation 或非 X 来源均被拦截，不会跨账号污染
  await send({ ...native('wrong-activation'), userId: '1', activation: 999999 }, { tab: { id: 9, url: 'https://x.com/home' }, frameId: 0 });
  await send({ ...native('wrong-origin'), userId: '1', activation: store.accounts.me.activation }, { tab: { id: 9, url: 'https://evil.example/home' }, frameId: 0 });
  assert.equal(store['scheduled:me'].items[0].id, 'first');
  assert.equal(store['scheduled:uid-9'].items[0].id, 'second');

  // 标签页发帖/排期后立即关闭（无法响应反向 xir:ping）：合法凭证的旁听事件仍应稳稳入库，不静默丢包
  const closedTabRes = await send(
    { ...native('closed-tab'), userId: '9', activation: store.accounts['uid-9'].activation },
    { tab: { id: 999, url: 'https://x.com/home' }, frameId: 0 },
  );
  assert.equal(closedTabRes.ok, true);
  assert.equal(store['scheduled:uid-9'].items[0].id, 'closed-tab');
  // 还原 scheduled:uid-9 为 'second' 供后续断言衔接
  await pageSend(native('second'), 9);

  // 启动时只安排 tick 本地维护闹钟，不安排任何抓取闹钟
  await listeners.startup();
  assert.ok(alarms.tick, '保留 30 分钟本地维护 tick 闹钟');

  // 排期纯旁听增量维护（零主动请求）：新建追加、删除移除、自然到点后全量校准保留 24 小时已发参考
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

  // 修改已有排期时间（scheduleTweetUpdateMutation）：必须用新 executeAt 覆盖旧时间，并保留已有非空正文
  const tUpdated = tCreate + 3_600_000;
  const updateRes = await pageSend({
    type: 'xir:postEvent',
    op: 'scheduleTweetUpdateMutation',
    at: Date.now(),
    req: JSON.stringify({ variables: { scheduled_tweet_id: 'sched-new', execute_at: Math.floor(tUpdated / 1000) } }),
    res: JSON.stringify({ data: { scheduledtweet_put: 'Done' } }),
  }, 9);
  assert.equal(updateRes.ok, true);
  const updatedItem = store['scheduled:uid-9'].items.find((x) => x.id === 'sched-new');
  assert.ok(updatedItem, '修改排期后条目仍存在');
  assert.equal(updatedItem.executeAt, Math.floor(tUpdated / 1000) * 1000, '修改排期后本地 executeAt 必须更新为新时间');
  assert.equal(updatedItem.text, '新增测试排期', '修改排期载荷未带正文时保留原正文');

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

  env.advanceNow(10 * 60_000);
  await pageSend(native('third'), 9);
  assert.deepEqual(store['scheduled:uid-9'].items.map((x) => x.id), ['third']);
  assert.deepEqual(store['scheduled:uid-9'].recentSent.map((x) => x.id), ['second'], '到点发出的排期在全量校准后保留为近期已发参考');

  // 关闭发帖排期总开关（showSchedule: false）：后台彻底停用排期旁听与日志写入
  await send({ type: 'setSettings', account: 'uid-9', patch: { showSchedule: false } });
  assert.equal(store['snap:uid-9'].show.schedule, false, '快照同步下发排期关闭状态');
  const schedLogsBefore = (await readDiagnostics()).filter((e) => e.account === 'uid-9' && e.source === 'scheduled').length;
  assert.deepEqual(await pageSend(native('ignored-when-off'), 9), { skipped: 'schedule_disabled' });
  const schedLogsAfter = (await readDiagnostics()).filter((e) => e.account === 'uid-9' && e.source === 'scheduled').length;
  assert.equal(schedLogsAfter, schedLogsBefore, '关闭排期开关后不再写入排期诊断日志');

  // 关闭账号后立即停止接收消息
  assert.deepEqual(await send({ type: 'setAccountEnabled', enabled: false, account: 'uid-9' }), { ok: true, account: 'uid-9' });
  assert.deepEqual(await pageSend({ type: 'xir:hello' }, 9), { account: null });
  sessions.delete(9);
  env.setActiveTab(1);
});

test('扩展重载不静默自动刷新 X 页面，挂图标角标且浏览器重启不误挂 ↻ 角标', async () => {
  reloadCalls.length = 0;
  staleTabs.add(1);
  env.setActiveTab(1);
  await listeners.installed();
  assert.deepEqual(reloadCalls, [], '安装/重载绝不静默调用 chrome.tabs.reload');
  assert.equal(badgeState.text, '↻', '扩展重载后存在旧 X 标签页时工具栏图标挂 ↻ 角标');
  assert.equal((await send({ type: 'getState' })).stalePage, true, '前台旧版 X 页通过 stalePage 提示用户手动刷新');

  // 浏览器彻底关闭重启（onStartup）：不存在旧版残留脚本，直接清空角标不误挂 ↻
  await listeners.startup();
  assert.equal(badgeState.text, '', '浏览器重启后不误挂 ↻ 角标');

  // 重新触发安装重载恢复角标，验证加载中页面不误报以及手动立即刷新
  await listeners.installed();
  assert.equal(badgeState.text, '↻');

  loadingTabs.add(1);
  assert.equal((await send({ type: 'getState' })).stalePage, false, '非 complete 状态（加载中/未加载）页面不误报旧脚本');
  loadingTabs.delete(1);

  // 用户主动点弹窗「立即刷新」只刷新当前前台 X 页，不波及后台草稿页，并按剩余旧页同步角标
  assert.deepEqual(await send({ type: 'reloadActiveXTab' }), { ok: true, reloadedTabId: 1 });
  assert.deepEqual(reloadCalls, [1], '用户主动点击立即刷新后只刷新当前 X 标签页');
  assert.equal(badgeState.text, '', '所有旧页刷新后清除工具栏图标角标');
  assert.equal((await send({ type: 'getState' })).stalePage, false);

  // 用户通过页面右下角提示条或 Cmd+R 手动刷新旧页：新脚本重连发 xir:hello 后仍能自动清除 ↻ 角标
  staleTabs.add(1);
  await listeners.installed();
  assert.equal(badgeState.text, '↻');
  staleTabs.delete(1);
  await pageSend({ type: 'xir:hello' }, 1);
  assert.equal(badgeState.text, '', '手动刷新旧页重连 xir:hello 后自动清除 ↻ 角标');

  // 前台页已是新版、后台页仍是旧版：reloadActiveXTab 绝不偷偷刷新后台草稿页
  reloadCalls.length = 0;
  sessions.set(2, { userId: '9', handle: 'alt' });
  staleTabs.add(2);
  env.setActiveTab(1);
  const bgStaleState = await send({ type: 'getState' });
  assert.equal(bgStaleState.stalePage, true);
  assert.equal(bgStaleState.activeStale, false, '前台已是新版时 activeStale 必须为 false');
  const bgReloadRes = await send({ type: 'reloadActiveXTab' });
  assert.ok(bgReloadRes.error, '前台已是新版时应拒绝代替用户刷新后台页');
  assert.deepEqual(reloadCalls, [], '绝不刷新后台旧标签页');
  staleTabs.delete(2);
  sessions.delete(2);
});
