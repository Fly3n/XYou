import test from 'node:test';
import assert from 'node:assert/strict';
import { getEvents } from '../src/db.js';
import { readDiagnostics } from '../src/diagnostics.js';
import { createBgEnv } from './helpers/bg-env.mjs';

const env = await createBgEnv();
const { store, send, pageSend } = env;

test.after(() => env.restore());

const gqlNotifReply = (id, uid, handle, name, createdAt, conv, replyTo, text) => ({
  entryId: `tweet-${id}`,
  content: {
    entryType: 'TimelineTimelineItem',
    itemContent: {
      itemType: 'TimelineTweet',
      tweet_results: {
        result: {
          __typename: 'Tweet',
          rest_id: id,
          core: { user_results: { result: { rest_id: uid, core: { screen_name: handle, name }, avatar: { image_url: '' } } } },
          legacy: {
            id_str: id,
            user_id_str: uid,
            created_at: new Date(createdAt).toUTCString(),
            full_text: text,
            in_reply_to_status_id_str: replyTo,
            in_reply_to_user_id_str: '1',
            in_reply_to_screen_name: 'Me',
            conversation_id_str: conv,
          },
        },
      },
    },
  },
});

test('通知页与提及页零请求旁听收集：开关控制、All 过滤非帖子通知、Mentions 去重并写日志', async () => {
  const now = Date.now();
  const allUrl = 'https://x.com/i/api/graphql/Q1/NotificationsTimeline?variables=%7B%22timeline_type%22%3A%22All%22%7D';
  const mentionsUrl = 'https://x.com/i/api/graphql/Q1/NotificationsTimeline?variables=%7B%22timeline_type%22%3A%22Mentions%22%7D';

  const allBody = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  entries: [
                    { entryId: 'notif-like-1', content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineNotification', notification_icon: 'heart_icon' } } },
                    gqlNotifReply('7001', '2', 'fan', 'Fan', now - 60_000, '800', '800', '赞同！'),
                  ],
                }],
              },
            },
          },
        },
      },
    },
  };

  // 关闭 tapInEnabled 时静默跳过
  await send({ type: 'setSettings', account: 'me', patch: { tapInEnabled: false } });
  assert.deepEqual(await pageSend({ type: 'xir:inbound:tap', url: allUrl, status: 200, text: JSON.stringify(allBody) }), { skipped: 'tap_disabled' });
  assert.equal((await getEvents('me')).length, 0);

  // 开启 tapInEnabled 与 debugLog：All 页跳过点赞通知、收录直接回复并更新 inLastTapAt、快照与调试日志
  await send({ type: 'setSettings', account: 'me', patch: { tapInEnabled: true, debugLog: true } });
  const r1 = await pageSend({ type: 'xir:inbound:tap', url: allUrl, status: 200, text: JSON.stringify(allBody) });
  assert.equal(r1.ok, true);
  assert.equal(r1.added, 1);
  assert.equal(r1.timeline, 'All');
  assert.ok(store['cursor:me'].inLastTapAt);
  assert.deepEqual(store['cursor:me'].inLastTapCounts, { read: 1, added: 1, timeline: 'All' });

  // 重复旁听同一条自动去重
  const r2 = await pageSend({ type: 'xir:inbound:tap', url: mentionsUrl, status: 200, text: JSON.stringify({
    data: { viewer_v2: { user_results: { result: { notification_timeline: { timeline: { instructions: [{ entries: [
      gqlNotifReply('7001', '2', 'fan', 'Fan', now - 60_000, '800', '800', '赞同！'),
      gqlNotifReply('7002', '2', 'fan', 'Fan', now - 30_000, '801', '801', '再来一条'),
    ] }] } } } } } },
  }) });
  assert.equal(r2.ok, true);
  assert.equal(r2.added, 1, '7001 去重不重复入库，仅新增 7002');
  assert.equal(r2.timeline, 'Mentions');
  assert.equal((await getEvents('me')).length, 2);

  // 异常 JSON 记录诊断日志且不崩
  const bad = await pageSend({ type: 'xir:inbound:tap', url: allUrl, status: 200, text: '{bad' });
  assert.equal(bad.ok, false);
  // 结构解析失败（ParseError）写入账号可见告警，下次正常旁听自动清除
  const badStruct = await pageSend({ type: 'xir:inbound:tap', url: mentionsUrl, status: 200, text: JSON.stringify({ data: {} }) });
  assert.equal(badStruct.ok, false);
  assert.equal(store['alert:me']?.code, 'inbound_tap_failed', '真实结构解析故障向用户弹出可见告警');
  const recovered = await pageSend({ type: 'xir:inbound:tap', url: mentionsUrl, status: 200, text: JSON.stringify({
    data: { viewer_v2: { user_results: { result: { notification_timeline: { timeline: { instructions: [{ entries: [
      gqlNotifReply('7002', '2', 'fan', 'Fan', now - 30_000, '801', '801', '再来一条'),
    ] }] } } } } } },
  }) });
  assert.equal(recovered.ok, true);
  assert.equal(store['alert:me'], undefined, '旁听恢复正常后自动清除告警');

  const logs = await readDiagnostics();
  assert.ok(logs.some((e) => e.event === 'inbound_tap' && e.timeline === 'All'));
  assert.ok(logs.some((e) => e.event === 'inbound_tap_failed' && e.category === 'invalid_json'));
});
