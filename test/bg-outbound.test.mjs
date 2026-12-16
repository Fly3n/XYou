import test from 'node:test';
import assert from 'node:assert/strict';
import { getEvents, putEvents, OUT } from '../src/db.js';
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

test('长文发帖旁听（CreateNoteTweet）：主帖刷新 lastPostAt，不受 tapOutEnabled 限制，且长文回复正常入库', async () => {
  const now = Date.now();
  const notePostBody = {
    data: {
      notetweet_create: {
        tweet_results: {
          result: {
            rest_id: '8010',
            core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
            legacy: {
              id_str: '8010',
              user_id_str: '1',
              created_at: new Date(now - 5_000).toUTCString(),
              full_text: '长文截断…',
              conversation_id_str: '8010',
            },
            note_tweet: { note_tweet_results: { result: { text: '完整长文正文' } } },
          },
        },
      },
    },
  };

  delete store['lastPostAt:me'];
  await send({ type: 'setSettings', account: 'me', patch: { showSchedule: true, tapOutEnabled: false } });
  await pageSend({ type: 'xir:outbound:tap', text: JSON.stringify(notePostBody) });
  assert.ok(Number.isFinite(store['lastPostAt:me']) && store['lastPostAt:me'] > 0, '长文主帖应写入 lastPostAt');

  // 已有更新的 lastPostAt 时，主帖旁听保持只进不退
  const newerTs = Date.now() + 60_000;
  store['lastPostAt:me'] = newerTs;
  await pageSend({ type: 'xir:outbound:tap', text: JSON.stringify(notePostBody) });
  assert.equal(store['lastPostAt:me'], newerTs, '已有更新的 lastPostAt 时不应倒退');

  const noteReplyBody = {
    data: {
      notetweet_create: {
        tweet_results: {
          result: {
            rest_id: '8011',
            core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
            legacy: {
              id_str: '8011',
              user_id_str: '1',
              created_at: new Date(now - 3_000).toUTCString(),
              full_text: '@u2 截断…',
              in_reply_to_status_id_str: '505',
              in_reply_to_user_id_str: '2',
              in_reply_to_screen_name: 'u2',
              conversation_id_str: '505',
            },
            note_tweet: { note_tweet_results: { result: { text: '@u2 这是完整的长文评论' } } },
          },
        },
      },
    },
  };
  await send({ type: 'setSettings', account: 'me', patch: { tapOutEnabled: true } });
  const r = await pageSend({ type: 'xir:outbound:tap', text: JSON.stringify(noteReplyBody) });
  assert.equal(r.ok, true);
  assert.equal(r.added, 1);
  const saved = (await getEvents('me', OUT)).find((e) => e.id === '8011');
  assert.equal(saved?.text, '这是完整的长文评论');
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

  // 开启调试日志后浏览本人主页回复栏正常入库并写日志
  await send({ type: 'setSettings', account: 'me', patch: { debugLog: true } });
  const res = await pageSend({ type: 'xir:replies:tap', url: myUrl, status: 200, text: JSON.stringify(body) });
  assert.equal(res.ok, true);
  assert.equal(res.added, 2);
  assert.deepEqual(store['cursor:me'].outLastTapCounts, { read: 2, added: 2, source: 'replies_timeline' });
  const logs = await readDiagnostics();
  assert.ok(logs.some((e) => e.event === 'outbound_replies_tap' && e.added === 2));
});

test('本人主页「帖子」栏旁听（UserTweets）：只收本人主页、受 showSchedule 控制且 lastPostAt 只进不退', async () => {
  const now = Date.now();
  const tOld = now - 4 * 3_600_000;
  const tNew = now - 30 * 60_000;
  const myUrl = 'https://x.com/i/api/graphql/Q3/UserTweets?variables=%7B%22userId%22%3A%221%22%7D';
  const otherUrl = 'https://x.com/i/api/graphql/Q3/UserTweets?variables=%7B%22userId%22%3A%22999%22%7D';
  const postsBody = (tsList) => ({
    data: {
      user: {
        result: {
          timeline_v2: {
            timeline: {
              instructions: [{
                type: 'TimelineAddEntries',
                entries: tsList.map((at, idx) => ({
                  entryId: `tweet-${9000 + idx}`,
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: String(9000 + idx),
                          core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                          legacy: {
                            id_str: String(9000 + idx),
                            user_id_str: '1',
                            created_at: new Date(at).toUTCString(),
                            full_text: '主帖',
                          },
                        },
                      },
                    },
                  },
                })),
              }],
            },
          },
        },
      },
    },
  });

  // 关闭排期开关时跳过
  await send({ type: 'setSettings', account: 'me', patch: { showSchedule: false } });
  assert.deepEqual(
    await pageSend({ type: 'xir:posts:tap', url: myUrl, status: 200, text: JSON.stringify(postsBody([tNew])) }),
    { skipped: 'schedule_disabled' },
  );

  // 开启排期开关，浏览他人主页跳过
  await send({ type: 'setSettings', account: 'me', patch: { showSchedule: true } });
  assert.deepEqual(
    await pageSend({ type: 'xir:posts:tap', url: otherUrl, status: 200, text: JSON.stringify(postsBody([tNew])) }),
    { skipped: 'other_user' },
  );

  // 本人主页发现更新的主帖时推进 lastPostAt
  store['lastPostAt:me'] = tOld;
  const r1 = await pageSend({ type: 'xir:posts:tap', url: myUrl, status: 200, text: JSON.stringify(postsBody([tOld, tNew])) });
  assert.equal(r1.ok, true);
  assert.equal(r1.updated, true);
  assert.equal(store['lastPostAt:me'], Math.floor(tNew / 1000) * 1000);

  // 向下翻到更旧的一页时，只进不退，绝不回滚 lastPostAt
  const r2 = await pageSend({ type: 'xir:posts:tap', url: myUrl, status: 200, text: JSON.stringify(postsBody([tOld])) });
  assert.equal(r2.ok, true);
  assert.equal(r2.updated, false);
  assert.equal(store['lastPostAt:me'], Math.floor(tNew / 1000) * 1000);
});

test('首次旁听本人回复栏即便 0 条外回，也应将榜单与快照中的「我回」从 — 转为 0', async () => {
  await send({ type: 'clearData', account: 'me' });
  const now = Date.now();
  await putEvents('me', [
    { id: '9101', actor_id: '20', actor_handle: 'alice', actor_name: 'Alice', actor_avatar: '', created_at: now - 20_000, target_post_id: '700', conversation_id: '700', root_mine: true, text: 'hi 1' },
    { id: '9102', actor_id: '20', actor_handle: 'alice', actor_name: 'Alice', actor_avatar: '', created_at: now - 10_000, target_post_id: '701', conversation_id: '701', root_mine: true, text: 'hi 2' },
  ]);
  await send({ type: 'setSettings', account: 'me', patch: { tapOutEnabled: true } });

  // 未旁听过出站前：榜单 replied 为 null，快照不写 replied
  const before = await send({ type: 'getBoard', account: 'me' });
  assert.equal(before.rows[0].replied, null);
  assert.equal(store['snap:me'].users.alice.replied, undefined);

  // 旁听本人回复栏（0 条回复）：记录 outLastTapAt 并立即刷新快照，replied 变为 0
  const myUrl = 'https://x.com/i/api/graphql/Q2/UserRepliesTimeline?variables=%7B%22userId%22%3A%221%22%7D';
  const emptyBody = repliesTimelineBody([]);
  const tapRes = await pageSend({ type: 'xir:replies:tap', url: myUrl, status: 200, text: JSON.stringify(emptyBody) });
  assert.equal(tapRes.ok, true);
  assert.equal(tapRes.added, 0);

  const after = await send({ type: 'getBoard', account: 'me' });
  assert.equal(after.rows[0].replied, 0);
  assert.equal(store['snap:me'].users.alice.replied, 0);
});

test('新版 x-web：UserRepliesTimeline / UserOriginalsTimeline 通过 screenName 校验归属并解析新字段', async () => {
  const now = Date.now();
  const tReply = now - 25_000;
  const tPost = now - 10_000;

  const myRepliesUrl = 'https://api.x.com/graphql/H2/UserRepliesTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'ME', count: 20 }));
  const otherRepliesUrl = 'https://api.x.com/graphql/H2/UserRepliesTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'someone_else', count: 20 }));
  const missingTargetUrl = 'https://api.x.com/graphql/H2/UserRepliesTimeline?variables=%7B%7D';

  const xwebRepliesBody = {
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_replies_timeline: {
            timeline: {
              instructions: [{
                __typename: 'TimelineAddEntries',
                entries: [{
                  entry_id: 'profile-conversation-8801',
                  content: {
                    __typename: 'TimelineTimelineModule',
                    items: [{
                      entry_id: 'item-8801',
                      item: {
                        itemContent: {
                          __typename: 'TimelineTweet',
                          tweet_results: {
                            result: {
                              __typename: 'Tweet',
                              rest_id: '8801',
                              core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                              details: { created_at_ms: tReply, full_text: '@fan 新前端回复栏' },
                              legacy: { conversation_id_str: '600' },
                              reply_to_results: { rest_id: '600' },
                              reply_to_user_results: { rest_id: '2', result: { rest_id: '2', core: { screen_name: 'fan' } } },
                            },
                          },
                        },
                      },
                    }],
                  },
                }],
              }],
            },
          },
        },
      },
    },
  };

  await send({ type: 'setSettings', account: 'me', patch: { tapOutEnabled: true, showSchedule: true } });
  assert.deepEqual(await pageSend({ type: 'xir:replies:tap', url: otherRepliesUrl, status: 200, text: JSON.stringify(xwebRepliesBody) }), { skipped: 'other_user' });
  assert.deepEqual(await pageSend({ type: 'xir:replies:tap', url: missingTargetUrl, status: 200, text: JSON.stringify(xwebRepliesBody) }), { ok: false, skipped: true });
  const rRep = await pageSend({ type: 'xir:replies:tap', url: myRepliesUrl, status: 200, text: JSON.stringify(xwebRepliesBody) });
  assert.equal(rRep.ok, true);
  assert.equal(rRep.added, 1);

  const myOrigUrl = 'https://api.x.com/graphql/H3/UserOriginalsTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'me', count: 20 }));
  const otherOrigUrl = 'https://api.x.com/graphql/H3/UserOriginalsTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'other', count: 20 }));
  const xwebOrigBody = {
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_originals_timeline: {
            timeline: {
              instructions: [{
                __typename: 'TimelineAddEntries',
                entries: [{
                  entry_id: 'tweet-8901',
                  content: {
                    itemContent: {
                      __typename: 'TimelineTweet',
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '8901',
                          core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                          details: { created_at_ms: tPost, full_text: '新前端原创主帖' },
                          legacy: { conversation_id_str: '8901' },
                        },
                      },
                    },
                  },
                }],
              }],
            },
          },
        },
      },
    },
  };

  store['lastPostAt:me'] = tPost - 3_600_000;
  assert.deepEqual(await pageSend({ type: 'xir:posts:tap', url: otherOrigUrl, status: 200, text: JSON.stringify(xwebOrigBody) }), { skipped: 'other_user' });
  const rOrig = await pageSend({ type: 'xir:posts:tap', url: myOrigUrl, status: 200, text: JSON.stringify(xwebOrigBody) });
  assert.equal(rOrig.ok, true);
  assert.equal(rOrig.updated, true);
  assert.equal(store['lastPostAt:me'], tPost);
});

test('P1-2 回归：me.handle 缺失或改名时通过 user_result_by_screen_name.result.rest_id 校验归属', async () => {
  const now = Date.now();
  const tReply = now - 20_000;
  const tPost = now - 5_000;
  const prevHandle = store.accounts.me.handle;
  try {
    store.accounts.me = { ...store.accounts.me, handle: null };
    await send({ type: 'setSettings', account: 'me', patch: { tapOutEnabled: true, showSchedule: true } });

    const repliesUrl = 'https://api.x.com/graphql/H2/UserRepliesTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'AnyName', count: 20 }));
    const origUrl = 'https://api.x.com/graphql/H3/UserOriginalsTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'AnyName', count: 20 }));

    const makeRepliesBody = (ownerRestId, id) => ({
      data: {
        user_result_by_screen_name: {
          result: {
            rest_id: ownerRestId,
            profile_user_replies_timeline: {
              timeline: {
                instructions: [{
                  __typename: 'TimelineAddEntries',
                  entries: [{
                    entry_id: `profile-conversation-${id}`,
                    content: {
                      itemContent: {
                        __typename: 'TimelineTweet',
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: id,
                            core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                            details: { created_at_ms: tReply, full_text: '@fan 兜底校验' },
                            legacy: { conversation_id_str: '610' },
                            reply_to_results: { rest_id: '610' },
                            reply_to_user_results: { rest_id: '2', result: { rest_id: '2', core: { screen_name: 'fan' } } },
                          },
                        },
                      },
                    },
                  }],
                }],
              },
            },
          },
        },
      },
    });

    const makeOrigBody = (ownerRestId, id) => ({
      data: {
        user_result_by_screen_name: {
          result: {
            rest_id: ownerRestId,
            profile_user_originals_timeline: {
              timeline: {
                instructions: [{
                  __typename: 'TimelineAddEntries',
                  entries: [{
                    entry_id: `tweet-${id}`,
                    content: {
                      itemContent: {
                        __typename: 'TimelineTweet',
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: id,
                            core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                            details: { created_at_ms: tPost, full_text: '主帖兜底校验' },
                            legacy: { conversation_id_str: id },
                          },
                        },
                      },
                    },
                  }],
                }],
              },
            },
          },
        },
      },
    });

    // me.handle === null 且 rest_id 不匹配 -> 静默跳过，reason 为 missing_handle
    assert.deepEqual(
      await pageSend({ type: 'xir:replies:tap', url: repliesUrl, status: 200, text: JSON.stringify(makeRepliesBody('999', '9850')) }),
      { skipped: 'missing_handle' },
    );
    assert.deepEqual(
      await pageSend({ type: 'xir:posts:tap', url: origUrl, status: 200, text: JSON.stringify(makeOrigBody('999', '9860')) }),
      { skipped: 'missing_handle' },
    );

    // me.handle === null 但 rest_id === me.userId ('1') -> 放行入库
    const rRep = await pageSend({ type: 'xir:replies:tap', url: repliesUrl, status: 200, text: JSON.stringify(makeRepliesBody('1', '9851')) });
    assert.equal(rRep.ok, true);
    assert.equal(rRep.added, 1);

    store['lastPostAt:me'] = tPost - 3_600_000;
    const rOrig = await pageSend({ type: 'xir:posts:tap', url: origUrl, status: 200, text: JSON.stringify(makeOrigBody('1', '9861')) });
    assert.equal(rOrig.ok, true);
    assert.equal(rOrig.updated, true);
    assert.equal(store['lastPostAt:me'], tPost);
  } finally {
    store.accounts.me = { ...store.accounts.me, handle: prevHandle };
  }
});
