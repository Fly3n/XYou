// 页面旁听内存里的关注关系与帖子归属（src/content/rel.js）
// 运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/content/rel.js';
import { replyPlaces } from '../src/rank.js';

test('关系：从 X 的返回里挑出每个人和我的关注关系，新旧两种结构都认', () => {
  const { extract, relOf } = globalThis.XIRRel;
  const body = {
    data: {
      a: { __typename: 'User', rest_id: '2', core: { screen_name: 'Mutual' }, relationship_perspectives: { following: true, followed_by: true }, legacy: {} },
      b: [{ rest_id: '3', legacy: { screen_name: 'Fan', followed_by: true } }],
      c: { rest_id: '4', core: { screen_name: 'Idol' }, relationship_perspectives: { following: true } },
      d: { rest_id: '5', core: { screen_name: 'Stranger' }, relationship_perspectives: { following: false, followed_by: false } },
      e: { rest_id: '6', core: { screen_name: 'Unknown' }, legacy: {} }, // 没有任何关系字段：不知道，不记
    },
    globalObjects: { users: { 7: { id_str: '7', screen_name: 'Rest', following: false, followed_by: true } } },
  };
  const got = Object.fromEntries(extract(body).users.map((u) => [u.handle, relOf(u)]));
  assert.deepEqual(got, { mutual: 'mutual', fan: 'fan', idol: 'following', stranger: 'none', rest: 'fan' });
});

test('帖子归属：页面数据能定的直接定，定不了的靠本机两张表', () => {
  const { extract, placeOf } = globalThis.XIRRel;
  const tw = (id, uid, conv, rtoStatus, rtoUser) => ({ rest_id: id, legacy: { user_id_str: uid, conversation_id_str: conv, in_reply_to_status_id_str: rtoStatus, in_reply_to_user_id_str: rtoUser } });
  const body = { x: [tw('10', '1', '10'), tw('11', '2', '10', '10', '1'), tw('20', '2', '20'), tw('22', '2', '20', '21', '1'), tw('30', '3', '30'), tw('32', '2', '30', '31', '1'), tw('42', '2', '40', '41', '1'), tw('50', '2', '50', '49', '9')] };
  const tweets = new Map(extract(body).tweets.map((t) => [t.id, t]));
  assert.equal(tweets.size, 8);
  assert.deepEqual(['11', '22', '32', '42', '50', '99'].map((id) => placeOf(id, '1', tweets)), ['me', 'him', 'other', null, null, null]);

  // 本机数据：入站事件 + 我回别人
  const inb = (id, actor, conv, rootMine) => ({ id, actor_id: actor, conversation_id: conv, root_mine: rootMine, created_at: 1 });
  const events = [inb('a', '2', 'c1', true), inb('b', '2', 'c2', false), inb('c', '2', 'c3', false), inb('d', '2', 'c4', false)];
  const out = [{ id: 'o1', conversation_id: 'c2', root_user_id: '2' }, { id: 'o2', conversation_id: 'c3', root_user_id: '8' }];
  assert.deepEqual(replyPlaces(events, out, ['a', 'b', 'c', 'd', 'zz']), { a: 'me', b: 'him', c: 'other', d: null, zz: null });
});

test('帖子归属：我帖子下的二、三级评论（回复别人而非直接回我）也能通过同对话旁证识别为 me', () => {
  const { extract, placeOf } = globalThis.XIRRel;
  const tw = (id, uid, conv, rtoStatus, rtoUser) => ({ rest_id: id, legacy: { user_id_str: uid, conversation_id_str: conv, in_reply_to_status_id_str: rtoStatus, in_reply_to_user_id_str: rtoUser } });

  // 场景 A：页面里没有根帖，但有一级评论（回我的根帖 100）和二级评论（作者 3 回作者 2）
  const body = {
    x: [
      tw('101', '2', '100', '100', '1'), // 一级评论：直接回我
      tw('102', '3', '100', '101', '2'), // 二级评论：在我帖子下回一级评论者
      tw('103', '4', '100', '102', '3'), // 三级评论：在我帖子下继续回别人
      tw('200', '2', '200'), // 别人根帖
      tw('201', '3', '200', '200', '2'), // 别人帖子下的一级评论
      tw('202', '4', '200', '201', '3'), // 别人帖子下的二级评论：不标 M
      tw('302', '4', '300', '301', '3'), // 无根帖也无一级评论：不标 M
    ],
  };
  const tweets = new Map(extract(body).tweets.map((t) => [t.id, t]));
  const convOwners = new Map([['100', '1'], ['200', '2']]);
  // 同时验证带 convOwners（O(1) 路径）和不带 convOwners（兼容路径）
  for (const owners of [convOwners, undefined]) {
    assert.equal(placeOf('101', '1', tweets, owners), 'me');
    assert.equal(placeOf('102', '1', tweets, owners), 'me');
    assert.equal(placeOf('103', '1', tweets, owners), 'me');
    assert.equal(placeOf('201', '1', tweets, owners), null);
    assert.equal(placeOf('202', '1', tweets, owners), null);
    assert.equal(placeOf('302', '1', tweets, owners), null);
  }

  // 场景 B：页面里只有二级评论（未进入站表），后台通过 convById 查本机 myConversations（入站一级评论或出站 own 记录）
  const inb = (id, actor, conv, rootMine) => ({ id, actor_id: actor, conversation_id: conv, root_mine: rootMine, created_at: 1 });
  const events = [inb('101', '2', '100', true)];
  const out = [{ id: 'o1', conversation_id: '400', root_user_id: '1', own: true }, { id: 'o2', conversation_id: '200', root_user_id: '2' }];
  assert.deepEqual(
    replyPlaces(events, out, ['102', '402', '202', '302'], { 102: '100', 402: '400', 202: '200', 302: '300' }),
    { 102: 'me', 402: 'me', 202: null, 302: null },
  );
});

test('关系提取：following/followed_by 为 null 时不得当成 none 覆盖已知关系', () => {
  const { extract } = globalThis.XIRRel;
  const { users, userMeta } = extract({
    data: {
      u1: { rest_id: '100', core: { screen_name: 'Alice' }, relationship_perspectives: { following: null, followed_by: null } },
      u2: { rest_id: '101', core: { screen_name: 'Bob' }, relationship_perspectives: { following: true, followed_by: null } },
    },
  });
  assert.equal(users.some((u) => u.id === '100'), false, '全 null 关系不应产出 users');
  assert.equal(userMeta.some((u) => u.id === '100'), false, '全 null 关系不应产出 userMeta.rel');
  assert.deepEqual(
    users.find((u) => u.id === '101'),
    { id: '101', handle: 'bob', following: true, followedBy: false },
  );
});

test('新版 x-web：无 user.legacy 与精简 tweet.legacy 下提取关系、粉丝数、蓝 V、归属、指标与完整原文', () => {
  const { extract, placeOf } = globalThis.XIRRel;
  const ts = Date.parse('2026-12-16T08:30:00Z');
  const body = {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [{
            __typename: 'TimelineAddEntries',
            entries: [{
              entry_id: 'tweet-5001',
              content: {
                __typename: 'TimelineTimelineItem',
                client_event_info: { element: 'tweet' },
                itemContent: {
                  __typename: 'TimelineTweet',
                  tweet_results: {
                    result: {
                      __typename: 'Tweet',
                      rest_id: '5001',
                      views: { count: '4567' },
                      counts: { bookmark_count: 3, favorite_count: 88, quote_count: 4, reply_count: 12, retweet_count: 9 },
                      details: {
                        created_at_ms: ts,
                        full_text: '@Me 看这篇文章 https://t.co/abc123 和引帖 https://t.co/q123',
                        display_text_range: [4, 48],
                      },
                      legacy: {
                        conversation_id_str: '4000',
                        lang: 'zh',
                        quoted_status_permalink: { url: 'https://t.co/q123', expanded: 'https://x.com/other/status/3000' },
                      },
                      url_entities: [{ url: 'https://t.co/abc123', expanded_url: 'https://example.com/post', display_url: 'example.com/post', indices: [10, 33] }],
                      media_entities2: [
                        { __typename: 'ApiMediaEntity', id_str: 'm1', type: 'photo', media_url_https: 'https://pbs.twimg.com/media/m1.jpg', expanded_url: 'https://x.com/a/status/5001/photo/1' },
                        {
                          __typename: 'ApiMediaEntity',
                          id_str: 'm2',
                          type: 'video',
                          media_url_https: 'https://pbs.twimg.com/thumb.jpg',
                          video_info: {
                            variants: [
                              { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/low.mp4' },
                              { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/high.mp4' },
                            ],
                          },
                        },
                      ],
                      reply_to_results: { __typename: 'TweetResults', rest_id: '4000' },
                      reply_to_user_results: { rest_id: '1', result: { __typename: 'User', rest_id: '1', core: { screen_name: 'Me' } } },
                      core: {
                        user_results: {
                          result: {
                            __typename: 'User',
                            rest_id: '200',
                            core: { name: '新用户', screen_name: 'XWebAuthor' },
                            avatar: { image_url: 'https://pbs.twimg.com/200.jpg' },
                            relationship_perspectives: { following: true, followed_by: true, blocking: false, muting: false },
                            relationship_counts: { followers: 12345, following: 300 },
                            verification: { is_blue_verified: true },
                          },
                        },
                      },
                      quoted_tweet_results: {
                        __typename: 'TweetResults',
                        rest_id: '3000',
                        result: {
                          __typename: 'Tweet',
                          rest_id: '3000',
                          details: { created_at_ms: ts - 60_000, full_text: '被引用的原帖' },
                          legacy: { conversation_id_str: '3000' },
                          core: {
                            user_results: {
                              result: {
                                __typename: 'User',
                                rest_id: '201',
                                core: { name: '仅 is_following', screen_name: 'OnlyFlag' },
                                is_following: true,
                                relationship_counts: { followers: 88 },
                                verification: { is_blue_verified: false },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            }],
          }],
        },
      },
    },
  };

  const got = extract(body);
  const author = got.profiles.find((p) => p.id === '200');
  assert.equal(author?.handle, 'xwebauthor');
  assert.equal(author?.followers, 12345);
  assert.deepEqual(got.userMeta.find((m) => m.id === '200'), { id: '200', blue: true, rel: 'mutual' });
  assert.deepEqual(got.userMeta.find((m) => m.id === '201'), { id: '201', blue: false });
  assert.equal(got.users.some((u) => u.id === '201'), false, '仅 is_following 不得伪造 followedBy: false 进入 users');

  const twMap = new Map(got.tweets.map((t) => [t.id, t]));
  const tw = twMap.get('5001');
  assert.ok(tw);
  assert.equal(tw.uid, '200');
  assert.equal(tw.conv, '4000');
  assert.equal(tw.rtoStatus, '4000');
  assert.equal(tw.rtoUser, '1');
  assert.equal(tw.views, 4567);
  assert.equal(tw.createdAt, ts);
  assert.equal(tw.followers, 12345);
  assert.deepEqual(tw.counts, { favorite_count: 88, retweet_count: 9, reply_count: 12, quote_count: 4 });
  assert.equal(
    tw.text,
    '看这篇文章 https://example.com/post 和引帖 https://x.com/other/status/3000\nhttps://pbs.twimg.com/media/m1.jpg\nhttps://video.twimg.com/high.mp4',
  );
  assert.equal(placeOf('5001', '1', twMap), 'me');
  assert.equal(twMap.get('3000')?.text, '被引用的原帖');
});

test('回归：is_following 单独出现不得覆盖已知 mutual/fan；空转推对象与部分载荷指标不污染已有事实', () => {
  const { extract } = globalThis.XIRRel;
  // P1-1: is_following: true / false 不得产出 users 或 userMeta.rel
  const resFlag = extract({
    data: {
      u1: { rest_id: '301', core: { screen_name: 'KnownMutual' }, is_following: true },
      u2: { rest_id: '302', core: { screen_name: 'KnownFan' }, is_following: false, verification: { is_blue_verified: true } },
    },
  });
  assert.deepEqual(resFlag.users, []);
  assert.deepEqual(resFlag.userMeta, [{ id: '302', blue: true }]);

  // P2-1 / P2-2 / P2-4: 空 retweeted_status_result / retweeted_tweet_results 不误判为转推；
  // legacy.retweeted_status_result.result 正确识别为转推；null/'' 指标不强转 0；o.conversation_id_str 与 reply_to_results.result.rest_id 生效
  const resTweets = extract({
    data: {
      t1: {
        rest_id: '6001',
        conversation_id_str: '5999',
        details: { created_at_ms: 1_700_000_000_000, full_text: '原帖不是转推' },
        counts: { favorite_count: 10, retweet_count: null, reply_count: '', quote_count: undefined },
        retweeted_status_result: {},
        retweeted_tweet_results: {},
        reply_to_results: { result: { rest_id: '5999' } },
        core: { user_results: { result: { rest_id: '401', core: { screen_name: 'Author1' }, relationship_counts: { followers: '' } } } },
      },
      t2: {
        rest_id: '6002',
        legacy: {
          id_str: '6002',
          user_id_str: '402',
          conversation_id_str: '6002',
          retweeted_status_result: { result: { rest_id: '5000' } },
        },
      },
    },
  });
  const t1 = resTweets.tweets.find((t) => t.id === '6001');
  assert.ok(t1);
  assert.equal(t1.isRetweet, false);
  assert.equal(t1.conv, '5999');
  assert.equal(t1.rtoStatus, '5999');
  assert.equal(t1.followers, null);
  assert.deepEqual(t1.counts, { favorite_count: 10, retweet_count: null, reply_count: null, quote_count: null });

  const t2 = resTweets.tweets.find((t) => t.id === '6002');
  assert.ok(t2);
  assert.equal(t2.isRetweet, true);
});
