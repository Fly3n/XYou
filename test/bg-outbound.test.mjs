import test from 'node:test';
import assert from 'node:assert/strict';
import { getEvents, OUT } from '../src/db.js';
import { readDiagnostics } from '../src/diagnostics.js';
import { createBgEnv } from './helpers/bg-env.mjs';

const env = await createBgEnv();
const { store, send, pageSend } = env;

test.after(() => env.restore());

const createReplyBody = (id, createdAt, replyTo, conv, toUid, text) => ({
  data: {
    create_tweet: {
      tweet_results: {
        result: {
          rest_id: id,
          core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
          legacy: {
            id_str: id,
            user_id_str: '1',
            created_at: new Date(createdAt).toUTCString(),
            full_text: text,
            in_reply_to_status_id_str: replyTo,
            in_reply_to_user_id_str: toUid,
            conversation_id_str: conv,
          },
        },
      },
    },
  },
});

const repliesTimelineBody = (items) => ({
  data: {
    user: {
      result: {
        timeline_v2: {
          timeline: {
            instructions: [{
              entries: items.map(({ id, createdAt, replyTo, conv, rootUid }) => ({
                entryId: `profile-conversation-${id}`,
                content: {
                  items: [{
                    item: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: id,
                            core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                            legacy: {
                              id_str: id,
                              user_id_str: '1',
                              created_at: new Date(createdAt).toUTCString(),
                              full_text: '我回复了',
                              in_reply_to_status_id_str: replyTo,
                              in_reply_to_user_id_str: rootUid,
                              conversation_id_str: conv,
                            },
                          },
                        },
                      },
                    },
                  }],
                },
              })),
            }],
          },
        },
      },
    },
  },
});

test('浏览器发评论旁听（CreateTweet）：受 tapOutEnabled 控制、去重且主帖不影响回复开关', async () => {
  const now = Date.now();
  const body = createReplyBody('8001', now - 10_000, '500', '500', '2', '直接回复');

  await send({ type: 'setSettings', account: 'me', patch: { tapOutEnabled: false } });
  assert.deepEqual(await pageSend({ type: 'xir:outbound:tap', text: JSON.stringify(body) }), { skipped: 'tap_disabled' });
  assert.equal((await getEvents('me', OUT)).length, 0);

  await send({ type: 'setSettings', account: 'me', patch: { tapOutEnabled: true } });
  const r1 = await pageSend({ type: 'xir:outbound:tap', text: JSON.stringify(body) });
  assert.equal(r1.ok, true);
  assert.equal(r1.added, 1);
  assert.deepEqual(store['cursor:me'].outLastTapCounts, { read: 1, added: 1, source: 'create_tweet' });

  // 重复旁听自动去重
  const r2 = await pageSend({ type: 'xir:outbound:tap', text: JSON.stringify(body) });
  assert.equal(r2.ok, true);
  assert.equal(r2.added, 0);
});

test('本人主页「回复」栏旁听收集：只收本人主页、静默跳过他人主页并记录诊断日志', async () => {
  const now = Date.now();
  const myUrl = 'https://x.com/i/api/graphql/Q2/UserRepliesTimeline?variables=%7B%22userId%22%3A%221%22%7D';
  const otherUrl = 'https://x.com/i/api/graphql/Q2/UserRepliesTimeline?variables=%7B%22userId%22%3A%22999%22%7D';
  const body = repliesTimelineBody([
    { id: '8002', createdAt: now - 5_000, replyTo: '501', conv: '501', rootUid: '2' },
    { id: '8003', createdAt: now - 4_000, replyTo: '502', conv: '502', rootUid: '1' }, // own
  ]);

  // 浏览他人主页回复栏静默跳过
  assert.deepEqual(await pageSend({ type: 'xir:replies:tap', url: otherUrl, status: 200, text: JSON.stringify(body) }), { skipped: 'other_user' });

  // 浏览本人主页回复栏正常入库
  const res = await pageSend({ type: 'xir:replies:tap', url: myUrl, status: 200, text: JSON.stringify(body) });
  assert.equal(res.ok, true);
  assert.equal(res.added, 2);
  assert.deepEqual(store['cursor:me'].outLastTapCounts, { read: 2, added: 2, source: 'replies_timeline' });
  const logs = await readDiagnostics();
  assert.ok(logs.some((e) => e.event === 'outbound_replies_tap' && e.added === 2));
});
