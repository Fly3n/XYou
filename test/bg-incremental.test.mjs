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

test('userMeta 增量校准：全站浏览仅收录互动库内成员，明确新值覆盖旧值且空值不覆盖已知事实', async () => {
  // 当前互动库中仅有 actor_id='2'（上一用例入库），'9999' 为路人
  const r1 = await pageSend({
    type: 'xir:userMeta',
    items: [
      { id: '2', blue: true, rel: 'fan' },
      { id: '9999', blue: true, rel: 'mutual' }, // 路人应被过滤
    ],
  });
  assert.equal(r1.updated, 1);
  assert.equal(store['userMeta:me']['2'].blue, true);
  assert.equal(store['userMeta:me']['2'].rel, 'fan');
  assert.equal(store['userMeta:me']['9999'], undefined, '路人不应写入 userMeta');

  // 仅更新关系为 mutual（不含 blue）：保留已知 blue=true，更新 rel=mutual
  const r2 = await pageSend({
    type: 'xir:userMeta',
    items: [{ id: '2', rel: 'mutual' }],
  });
  assert.equal(r2.updated, 1);
  assert.equal(store['userMeta:me']['2'].blue, true);
  assert.equal(store['userMeta:me']['2'].rel, 'mutual');

  // 掉蓝 V + 取关：明确 false / none 覆盖旧值
  const r3 = await pageSend({
    type: 'xir:userMeta',
    items: [{ id: '2', blue: false, rel: 'none' }],
  });
  assert.equal(r3.updated, 1);
  assert.equal(store['userMeta:me']['2'].blue, false);
  assert.equal(store['userMeta:me']['2'].rel, 'none');

  // 无变化不重复写库
  const r4 = await pageSend({
    type: 'xir:userMeta',
    items: [{ id: '2', blue: false, rel: 'none' }],
  });
  assert.equal(r4.updated, 0);

  // getBoard 返回融合后的 rel 和 blue_verified
  const b = await send({ type: 'getBoard', account: 'me' });
  const row = b.allRows.find((x) => x.actor_id === '2');
  assert.equal(row.blue_verified, false);
  assert.equal(row.rel, 'none');
});

test('新版 x-web 通知旁听：api.x.com + timelineType Priority + snake_case 信封与新字段入库', async () => {
  const now = Date.now();
  const priorityUrl = 'https://api.x.com/graphql/H1/NotificationsTimeline?variables=' + encodeURIComponent(JSON.stringify({ timelineType: 'Priority', count: 40 }));
  const xwebBody = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  __typename: 'TimelineAddEntries',
                  entries: [
                    {
                      entry_id: 'notif-follow',
                      content: {
                        __typename: 'TimelineTimelineItem',
                        client_event_info: { element: 'users_followed_you' },
                        itemContent: { __typename: 'TimelineNotification', icon: 'person_icon' },
                      },
                    },
                    {
                      entry_id: 'notif-reply-7501',
                      content: {
                        __typename: 'TimelineTimelineItem',
                        itemContent: {
                          __typename: 'TimelineTweet',
                          tweet_results: {
                            result: {
                              __typename: 'Tweet',
                              rest_id: '7501',
                              core: {
                                user_results: {
                                  result: {
                                    __typename: 'User',
                                    rest_id: '55',
                                    core: { screen_name: 'XWebFan', name: '新版粉丝' },
                                    avatar: { image_url: 'https://pbs.twimg.com/55.jpg' },
                                    relationship_perspectives: { following: false, followed_by: true },
                                    verification: { is_blue_verified: true },
                                  },
                                },
                              },
                              details: { created_at_ms: now - 15_000, full_text: '@Me 新前端通知测试' },
                              legacy: { conversation_id_str: '850' },
                              reply_to_results: { rest_id: '850' },
                              reply_to_user_results: { rest_id: '1', result: { rest_id: '1', core: { screen_name: 'Me' } } },
                            },
                          },
                        },
                      },
                    },
                  ],
                }],
              },
            },
          },
        },
      },
    },
  };

  await send({ type: 'setSettings', account: 'me', patch: { tapInEnabled: true } });
  const r = await pageSend({ type: 'xir:inbound:tap', url: priorityUrl, status: 200, text: JSON.stringify(xwebBody) });
  assert.equal(r.ok, true);
  assert.equal(r.added, 1);
  assert.equal(r.timeline, 'Priority');
  assert.equal(store['userMeta:me']['55'].blue, true);
  assert.equal(store['userMeta:me']['55'].rel, 'fan');
});
