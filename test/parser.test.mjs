// X 返回解析与账号异常识别（src/x/parser.js）；输入按「预期的接口形态」手写，验证分类与边界，真实形态见 docs/x-endpoints.md
// 运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { ranking, outboundCounts, countsFromMe, badgeSnapshot, DAY_MS } from '../src/rank.js';
import { parseCreatedReply, parseMentions, parseNotificationsTap, parseMyReplies, parseMyLatestPost, parseScheduledTweets, parseScheduledCreate, parseScheduledDelete, notificationsTapMeta, repliesTapTargetUserId, repliesTapTargetScreenName, repliesTapHasCursor, ParseError } from '../src/x/parser.js';
import { NOW, ev, rules } from './helpers/fixtures.mjs';

// ---- 旧版提及接口（REST globalObjects）样本 ----
const user = (id, screen_name) => ({ id_str: id, screen_name, name: screen_name, profile_image_url_https: `https://pbs.twimg.com/${id}.jpg` });
const tweet = (id, uid, extra = {}) => ({ id_str: id, user_id_str: uid, created_at: 'Thu Nov 12 08:00:00 +0000 2026', ...extra });
const entry = (id) => ({ entryId: `tweet-${id}`, content: { item: { content: { tweet: { id, displayType: 'Tweet' } } } } });
const body = (tweets, entryIds, cursor = 'CURSOR') => ({
  globalObjects: {
    users: { 1: user('1', 'Me'), 2: user('2', 'Fan'), 3: user('3', 'Other') },
    tweets: Object.fromEntries(tweets.map((t) => [t.id_str, t])),
  },
  timeline: {
    instructions: [{ addEntries: { entries: [
      ...entryIds.map(entry),
      { entryId: 'cursor-top', content: { operation: { cursor: { value: 'TOP', cursorType: 'Top' } } } },
      ...(cursor ? [{ entryId: 'cursor-bottom', content: { operation: { cursor: { value: cursor, cursorType: 'Bottom' } } } }] : []),
    ] } }],
  },
});
const me = { handle: 'me', userId: '1' };

test('解析：只收直接回复我的，引用和提及不计', () => {
  const myOld = tweet('100', '1', { created_at: 'Thu Jan 01 00:00:00 +0000 2026' });
  const b = body(
    [
      myOld,
      tweet('200', '2', { full_text: '@Me @Other 说得对', in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '100', conversation_id_str: '100' }), // 评论我的帖子
      tweet('150', '3', {}), // 别人的帖子
      tweet('206', '3', { in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '160', conversation_id_str: '150' }), // 我在别人帖下评论，对方回我
      tweet('207', '2', { in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '170', conversation_id_str: '90' }), // 深层回复，根帖 90 不在这一页里
      tweet('201', '2', { is_quote_status: true, quoted_status_id_str: '100' }), // 引用我
      tweet('202', '2', { in_reply_to_user_id_str: '3', in_reply_to_screen_name: 'Other', in_reply_to_status_id_str: '150' }), // 在别人帖下提到我
      tweet('203', '3', {}), // 普通提及
      tweet('204', '1', { in_reply_to_user_id_str: '1', in_reply_to_status_id_str: '100' }), // 我自己接自己的帖
      tweet('205', '3', { is_quote_status: true, quoted_status_id_str: '202' }), // 引用的是别人的帖
    ],
    ['200', '201', '202', '203', '204', '205', '206', '207'],
  );
  const r = parseMentions(b, me);
  assert.deepEqual(r.events.map((e) => [e.id, e.actor_handle, e.root_mine]), [['200', 'Fan', true], ['206', 'Other', false], ['207', 'Fan', null]]);
  assert.deepEqual(r.events.map((e) => e.text), ['说得对', '', ''], '摘要去掉开头的 @，拿不到内容就是空串');
  assert.equal(r.bottomCursor, 'CURSOR');
  assert.equal(r.newestId, '207');
  assert.equal(r.newestTs, Date.parse('Thu Nov 12 08:00:00 +0000 2026'));
  // 被引用的旧帖 100 不在时间线条目里，不能把「本页最早时间」拉回到 1 月
  assert.equal(r.oldestId, '200');
  assert.equal(new Date(r.oldestTs).getUTCMonth(), 10);
});

// 新接口 NotificationsTimeline 的返回（按 2026-11-19 小号实测的结构）
const nt = (id, uid, screen, extra = {}) => ({
  entryId: `notification-${id}`,
  content: {
    entryType: 'TimelineTimelineItem',
    clientEventInfo: { element: 'user_replied_to_your_tweet' },
    itemContent: { itemType: 'TimelineTweet', tweet_results: { result: { __typename: 'Tweet', core: { user_results: { result: { rest_id: uid, core: { screen_name: screen, name: screen }, avatar: { image_url: `https://pbs.twimg.com/${uid}.jpg` } } } }, legacy: { id_str: id, user_id_str: uid, created_at: 'Thu Nov 12 08:00:00 +0000 2026', ...extra } } } },
  },
});
const notif = (entries, bottom = 'B') => ({
  data: { viewer_v2: { user_results: { result: { notification_timeline: { timeline: { instructions: [
    { type: 'TimelineClearCache' },
    { type: 'TimelineAddEntries', entries: [{ entryId: 'cursor-top', content: { cursorType: 'Top', value: 'T' } }, ...entries, ...(bottom ? [{ entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value: bottom } }] : [])] },
  ] } } } } } },
});

test('解析新接口的提及：和旧接口一样分类', () => {
  const r = parseMentions(
    notif([
      nt('500', '2', 'Fan', { full_text: '@Me 好', in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '100', conversation_id_str: '100' }),
      nt('501', '2', 'Fan', { in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '170', conversation_id_str: '90' }),
      nt('502', '3', 'Other', {}), // 普通提及
    ]),
    me,
  );
  assert.deepEqual(r.events.map((e) => [e.id, e.actor_handle, e.root_mine, e.text, e.actor_avatar]), [
    ['500', 'Fan', true, '好', 'https://pbs.twimg.com/2.jpg'],
    ['501', 'Fan', null, '', 'https://pbs.twimg.com/2.jpg'],
  ]);
  assert.deepEqual([r.entryIds.length, r.newestId, r.oldestId, r.bottomCursor], [3, '502', '500', 'B']);
  assert.deepEqual(parseMentions(notif([], null), me).events, [], '空列表不算错');
  assert.throws(() => parseMentions({ errors: [{ message: 'boom' }] }, me), /boom/);
});

test('解析新接口：条目结构变了就报错，不冒充空列表', () => {
  const modular = {
    entryId: 'notification-module',
    content: {
      entryType: 'TimelineTimelineModule',
      items: [{ item: { itemContent: nt('503', '2', 'Fan', { in_reply_to_user_id_str: '1', in_reply_to_status_id_str: '100', conversation_id_str: '100' }).content.itemContent } }],
    },
  };
  assert.deepEqual(parseMentions(notif([modular]), me).events.map((e) => e.id), ['503'], '模块里包着的帖子也要解析');
  const unavailable = (type) => ({
    entryId: `notification-${type}`,
    content: {
      entryType: 'TimelineTimelineItem',
      itemContent: { itemType: 'TimelineTweet', tweet_results: { result: { __typename: type } } },
    },
  });
  assert.deepEqual(
    parseMentions(notif([
      nt('505', '2', 'Fan', { in_reply_to_user_id_str: '1', in_reply_to_status_id_str: '100', conversation_id_str: '100' }),
      unavailable('TweetUnavailable'),
      unavailable('TweetTombstone'),
    ]), me).events.map((e) => e.id),
    ['505'],
    '正常的不可用条目只跳过自己，不能拖垮同页其它回复',
  );
  assert.throws(
    () => parseMentions(notif([{ entryId: 'future-1', content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineFuture' } } }]), me),
    /无法识别或缺少内容/,
  );
  assert.throws(
    () => parseMentions(notif([{ entryId: 'future-2', content: { entryType: 'TimelineFutureModule', items: [] } }]), me),
    /无法识别或缺少内容/,
  );
  assert.throws(
    () => parseMentions(notif([{ entryId: 'missing-content', content: null }]), me),
    /无法识别或缺少内容/,
  );
  assert.throws(
    () => parseMentions(notif([
      nt('506', '2', 'Fan', { in_reply_to_user_id_str: '1', in_reply_to_status_id_str: '100', conversation_id_str: '100' }),
      { entryId: 'missing-content-2', content: null },
    ]), me),
    /无法识别或缺少内容/,
    '同页有正常帖子时，异常条目也不能被静默丢掉',
  );
});

test('解析：只有手填 handle、没有用户 ID 时靠 screen_name 匹配', () => {
  const b = body([tweet('300', '2', { in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'ME', in_reply_to_status_id_str: '100', conversation_id_str: '100' })], ['300']);
  assert.equal(parseMentions(b, { handle: 'me', userId: null }).events.length, 1);
});

test('解析：数字 ID 优先；缺 handle 也能入库和算榜', () => {
  const b = body([tweet('301', '2', { in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '100', conversation_id_str: '100' })], ['301']);
  b.globalObjects.users[2] = { ...user('2', 'Me'), screen_name: undefined, name: undefined };
  const parsed = parseMentions(b, me);
  assert.equal(parsed.events.length, 1, '数字 ID 不等于我时，不能拿同名的 handle 兜底');
  assert.deepEqual([parsed.events[0].actor_handle, parsed.events[0].actor_name], ['', '']);
  const row = ranking(parsed.events, rules({ minCount: 1 }), NOW).rows[0];
  assert.deepEqual([row.handle, row.name], ['2', '2']);
  assert.doesNotThrow(() => badgeSnapshot(parsed.events, rules({ minCount: 1 }), NOW));
});

test('解析：作者资料整块缺失时保留数字 ID，不静默丢回复', () => {
  const b = body([tweet('302', '2', { in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', in_reply_to_status_id_str: '100', conversation_id_str: '100' })], ['302']);
  delete b.globalObjects.users[2];
  const parsed = parseMentions(b, me);
  assert.deepEqual([parsed.events.length, parsed.events[0].actor_id, parsed.events[0].actor_handle], [1, '2', '']);
  assert.deepEqual(ranking(parsed.events, rules({ minCount: 1 }), NOW).rows.map((r) => [r.handle, r.name]), [['2', '2']]);
});

test('解析：帖子有编号但作者数字 ID 缺失时整页报错，不悄悄漏一条', () => {
  const missing = tweet('303', '2', { in_reply_to_user_id_str: '1', in_reply_to_status_id_str: '100', conversation_id_str: '100' });
  delete missing.user_id_str;
  assert.throws(() => parseMentions(body([missing], ['303']), me), /作者的数字用户 ID/);

  const gqlMissing = nt('504', '2', 'Fan', {});
  delete gqlMissing.content.itemContent.tweet_results.result.legacy.user_id_str;
  delete gqlMissing.content.itemContent.tweet_results.result.core.user_results.result.rest_id;
  assert.throws(() => parseMentions(notif([gqlMissing]), me), /作者数字 ID/);

  const myMissing = gt('906', '1', re('100', '2', '100'));
  delete myMissing.legacy.user_id_str;
  delete myMissing.core.user_results.result.rest_id;
  assert.throws(() => parseMyReplies(gql([single(myMissing)]), me), /作者数字 ID/);
});

test('解析：结构不对就报错，不返回空结果', () => {
  assert.throws(() => parseMentions({ data: {} }, me), ParseError);
  assert.throws(() => parseMentions({ foo: 1 }, me), ParseError);
  assert.throws(() => parseMentions(body([], ['999']), me), ParseError);
  assert.equal(parseMentions(body([], [], null), me).bottomCursor, null); // 空列表是合法的「到底了」
  // 实测到的空账号返回：globalObjects 是 {}，时间线里只有一个 Top 游标
  const empty = { globalObjects: {}, timeline: { id: 'x', instructions: [{ clearCache: {} }, { addEntries: { entries: [{ entryId: 'cursor-top-1', content: { operation: { cursor: { value: 'T', cursorType: 'Top' } } } }] } }] } };
  assert.deepEqual(parseMentions(empty, me), { events: [], userMeta: [], entryIds: [], newestId: null, newestTs: null, oldestId: null, oldestTs: null, bottomCursor: null });
});

test('我回：只算我直接评论他的帖子（第一级），记在帖子主人名下', () => {
  const o = (id, daysAgo, conv, root, replyTo = conv) => ({ id, created_at: NOW - daysAgo * DAY_MS, conversation_id: conv, reply_to_id: replyTo, root_user_id: root, to_user_id: 'x' });
  const out = [
    o('1', 1, 'c1', 'a'), // 直接评论 a 的帖子
    o('2', 2, 'c1', 'a', 'cmt'), // 在 a 的帖子下回评论：不算
    o('3', 3, 'c2', null, 'cmt'), // 根帖不明的深层回复：不算
    o('6', 2, 'c5', 'a'), // 又一次直接评论 a
    o('4', 10, 'c3', 'a'), // 窗口外
    o('5', 1, 'c4', 'b'),
    { ...o('7', 1, 'c6', 'b'), reply_to_id: undefined }, // 旧版本存的，没有 reply_to_id：判断不了，不算
  ];
  assert.deepEqual([...outboundCounts(out, 7, NOW)], [['a', 2], ['b', 1]]);
  assert.equal(countsFromMe(out[1]), false);
  const events = [ev(1, 'a', 1), ev(2, 'a', 2), ev(3, 'b', 1), ev(4, 'b', 2)];
  assert.deepEqual(ranking(events, rules(), NOW, out).rows.map((r) => [r.actor_id, r.replied]), [['a', 2], ['b', 1]]);
  assert.deepEqual(ranking(events, rules(), NOW).rows.map((r) => r.replied), [0, 0], '没有出站数据时是 0');
});

// GraphQL 时间线的假返回：形态与 parseMyReplies 的假设一致
// ---- 我在别人帖子下的回复 ----
const gt = (id, uid, extra = {}) => ({
  __typename: 'Tweet',
  rest_id: id,
  core: { user_results: { result: { rest_id: uid, core: { screen_name: uid === '1' ? 'Me' : `u${uid}` } } } },
  legacy: { id_str: id, user_id_str: uid, conversation_id_str: id, created_at: 'Thu Nov 12 08:00:00 +0000 2026', full_text: `t${id}`, ...extra },
});
const item = (t) => ({ itemContent: { tweet_results: { result: t } } });
const single = (t) => ({ entryId: `tweet-${t.rest_id}`, content: { entryType: 'TimelineTimelineItem', ...item(t) } });
const thread = (...ts) => ({ entryId: `profile-conversation-${ts[0].rest_id}`, content: { entryType: 'TimelineTimelineModule', items: ts.map((t) => ({ item: item(t) })) } });
const re = (to, uid, conv) => ({ in_reply_to_status_id_str: to, in_reply_to_user_id_str: uid, in_reply_to_screen_name: `u${uid}`, conversation_id_str: conv });
const gql = (entries, pinned) => ({
  data: { user: { result: { timeline: { timeline: { instructions: [
    ...(pinned ? [{ type: 'TimelinePinEntry', entry: single(pinned) }] : []),
    { type: 'TimelineAddEntries', entries: [...entries, { entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', value: 'NEXT', cursorType: 'Bottom' } }] },
  ] } } } } },
});

test('解析我的回复：只留别人帖子下的，置顶、原创、转发、我自己帖子下的不算', () => {
  const old = { created_at: 'Thu Oct 01 08:00:00 +0000 2026' };
  const body = gql(
    [
      thread(gt('100', '2'), gt('900', '1', { ...re('100', '2', '100'), full_text: '@u2 好文' })), // 直接评论 2 的帖子
      thread(gt('200', '3'), gt('201', '4', re('200', '3', '200')), gt('901', '1', re('201', '4', '200'))), // 在 3 的帖子下回 4：算 3 的
      thread(gt('902', '1', re('301', '5', '300'))), // 根帖没带出来：root 未知
      thread(gt('400', '1', old), gt('401', '2', re('400', '1', '400')), gt('903', '1', re('401', '2', '400'))), // 我自己帖子下回 2：不要
      single(gt('904', '1')), // 原创
      single(gt('905', '1', { retweeted_status_result: { result: gt('50', '1', { ...old, ...re('49', '2', '49') }) } })), // 转发自己的旧回复：原帖不看
    ],
    gt('10', '1', old),
  );
  const r = parseMyReplies(body, me);
  assert.deepEqual(r.events.map((e) => [e.id, e.root_user_id, e.to_user_id, e.text, !!e.own]), [
    ['900', '2', '2', '好文', false],
    ['901', '3', '4', 't901', false],
    ['902', null, '5', 't902', false],
    ['903', '1', '2', 't903', true], // 我自己帖子下的：留着认对话，标 own，不计数
  ]);
  assert.equal(countsFromMe(r.events[3]), false);
  assert.deepEqual(r.events.map((e) => e.root_handle), ['u2', 'u3', null, 'Me'], '根帖主人的 @ID 只给导出用');
  assert.deepEqual([r.newestId, r.oldestId, r.bottomCursor], ['905', '900', 'NEXT'], '范围只看每个条目里我发的最后一条');
  assert.equal(r.newestTs, Date.parse('Thu Nov 12 08:00:00 +0000 2026'));
  assert.equal(new Date(r.oldestTs).getUTCMonth(), 10, '置顶帖和被回复的旧帖不拉低时间范围');
});

test('解析我的回复：结构不对或 X 报错就抛错', () => {
  assert.throws(() => parseMyReplies({ data: {} }, me), ParseError);
  assert.throws(() => parseMyReplies({ errors: [{ message: 'features cannot be null' }] }, me), /features cannot be null/);
  assert.throws(() => parseMyReplies(gql([{ entryId: 'tweet-1', content: { something: 'new' } }]), me), ParseError);
  assert.throws(() => parseMyReplies(gql([{ entryId: 'tweet-null', content: null }]), me), /解析不出帖子内容/);
  assert.throws(
    () => parseMyReplies(gql([
      single(gt('907', '1', re('100', '2', '100'))),
      { entryId: 'tweet-null-2', content: null },
    ]), me),
    /解析不出帖子内容/,
    '同页有正常回复时，异常条目也不能被静默丢掉',
  );
  const unavailable = (type) => ({
    entryId: `tweet-${type}`,
    content: { entryType: 'TimelineTimelineItem', itemContent: { tweet_results: { result: { __typename: type } } } },
  });
  const mixed = parseMyReplies(gql([
    single(gt('908', '1', re('100', '2', '100'))),
    unavailable('TweetUnavailable'),
    unavailable('TweetTombstone'),
  ]), me);
  assert.deepEqual(mixed.events.map((e) => e.id), ['908'], '不可用回复只跳过自己');
  assert.throws(
    () => parseMyReplies(gql([unavailable('TweetUnavailable')]), me),
    /只有不可用的帖子/,
    '整页都无法判断范围时不能冒充空列表',
  );
  assert.deepEqual(parseMyReplies({ data: { x: { instructions: [] } } }, me).events, [], '空列表不算错');
});

test('解析：账号没有 handle 时只用用户 ID 也能工作', () => {
  const noHandle = { userId: '1', handle: null };
  const mentions = body(
    [tweet('300', '2', { in_reply_to_user_id_str: '1', in_reply_to_status_id_str: '100', conversation_id_str: '100' })],
    ['300'],
  );
  assert.equal(parseMentions(mentions, noHandle).events.length, 1);
  const replies = gql([thread(gt('100', '2'), gt('900', '1', re('100', '2', '100')))]);
  assert.equal(parseMyReplies(replies, noHandle).events.length, 1);
});

test('解析已排期列表：兼容秒和毫秒时间戳，按时间升序，结构不对抛错', () => {
  const t1 = 1_795_000_000; // 秒
  const t2 = 1_795_003_600_000; // 毫秒
  const body = {
    data: {
      viewer: {
        scheduled_tweet_list: [
          { rest_id: 's2', scheduling_info: { execute_at: t2 }, tweet_create_request: { status: '第二条  排期帖子' } },
          { rest_id: 's1', scheduling_info: { execute_at: t1 }, tweet_create_request: { status: '第一条排期' } },
        ],
      },
    },
  };
  assert.deepEqual(parseScheduledTweets(body), [
    { id: 's1', executeAt: t1 * 1000, text: '第一条排期' },
    { id: 's2', executeAt: t2, text: '第二条 排期帖子' },
  ]);
  assert.deepEqual(parseScheduledTweets({ data: { viewer: { scheduled_tweet_list: [] } } }), [], '空排期列表不算错');
  assert.throws(() => parseScheduledTweets({ errors: [{ message: 'denied' }] }), /denied/);
  assert.throws(() => parseScheduledTweets({ data: {} }), ParseError);
  assert.throws(() => parseScheduledTweets({ data: { viewer: { scheduled_tweet_list: [{ rest_id: 'bad' }] } } }), ParseError);
});

test('解析排期增删旁听：提取 ID/执行时间/正文，并输出不含正文的脱敏字段骨架', () => {
  const sec = 1_795_100_000;
  const created = parseScheduledCreate(
    JSON.stringify({ variables: { execute_at: sec, post_tweet_request: { status: '隐私正文内容  测试' } } }),
    JSON.stringify({ data: { tweet: { rest_id: 's-99' } } }),
  );
  assert.deepEqual(created.item, { id: 's-99', executeAt: sec * 1000, text: '隐私正文内容 测试' });
  assert.equal(created.reason, null);
  assert.ok(created.diag.reqKeys.includes('variables.execute_at'));
  assert.ok(created.diag.resKeys.includes('data.tweet.rest_id'));
  assert.equal(JSON.stringify(created.diag).includes('隐私正文'), false, '脱敏骨架不得泄露正文');

  const createErr = parseScheduledCreate('{}', JSON.stringify({ errors: [{ message: 'denied' }] }));
  assert.equal(createErr.item, null);
  assert.equal(createErr.reason, 'api_error');

  // X GraphQL 失败时常返回 { data: { create_scheduled_tweet: null }, errors: [...] }，绝不能从 req 误判成功
  const createNullDataErr = parseScheduledCreate(
    JSON.stringify({ variables: { execute_at: sec, post_tweet_request: { status: '失败的排期' } } }),
    JSON.stringify({ data: { create_scheduled_tweet: null }, errors: [{ message: 'invalid time' }] }),
  );
  assert.equal(createNullDataErr.item, null);
  assert.equal(createNullDataErr.reason, 'api_error');

  const delNullDataErr = parseScheduledDelete(
    JSON.stringify({ variables: { scheduled_tweet_id: 's-99' } }),
    JSON.stringify({ data: { scheduledtweet_delete: null }, errors: [{ message: 'not found' }] }),
  );
  assert.equal(delNullDataErr.id, null);
  assert.equal(delNullDataErr.reason, 'api_error');

  const deleted = parseScheduledDelete(
    JSON.stringify({ variables: { scheduled_tweet_id: 's-99' } }),
    JSON.stringify({ data: { scheduledtweet_delete: 'Done' } }),
  );
  assert.equal(deleted.id, 's-99');
  assert.equal(deleted.reason, null);

  const delMissing = parseScheduledDelete('{}', '{}');
  assert.equal(delMissing.id, null);
  assert.equal(delMissing.reason, 'missing_id');
});

test('parseCreatedReply：实时旁听 CreateTweet 回复解析（直评/深层/自回复/异常结构）', () => {
  const meRef = { userId: '1', handle: 'Me' };
  const makeCreate = ({ id = '9100', uid = '1', handle = 'Me', replyTo, toUid, toHandle, conv, text = '@u2 说得对', createdAt = 'Thu Nov 12 08:00:00 +0000 2026', visibility = false } = {}) => {
    const inner = {
      rest_id: id,
      core: { user_results: { result: { rest_id: uid, core: { screen_name: handle } } } },
      legacy: {
        id_str: id, user_id_str: uid, created_at: createdAt, full_text: text,
        ...(replyTo ? { in_reply_to_status_id_str: replyTo, in_reply_to_user_id_str: toUid, in_reply_to_screen_name: toHandle } : {}),
        ...(conv ? { conversation_id_str: conv } : {}),
      },
    };
    return {
      data: {
        create_tweet: {
          tweet_results: {
            result: visibility ? { __typename: 'TweetWithVisibilityResults', tweet: inner } : inner,
          },
        },
      },
    };
  };

  // 1. 直接评论他人根帖：记入 root_user_id，计入我回 N
  const direct = parseCreatedReply(makeCreate({ replyTo: '100', toUid: '2', toHandle: 'Fan', conv: '100', visibility: true }), meRef);
  assert.equal(direct.ok, true);
  assert.equal(direct.event.root_user_id, '2');
  assert.equal(direct.event.root_handle, 'Fan');
  assert.equal(direct.event.text, '说得对');
  assert.equal(countsFromMe(direct.event), true);

  // 2. 二级回复（replyTo !== conv）：保留记录但 root_user_id 为 null，不计入我回 N
  const deep = parseCreatedReply(makeCreate({ id: '9101', replyTo: '201', toUid: '4', toHandle: 'Other', conv: '200' }), meRef);
  assert.equal(deep.ok, true);
  assert.equal(deep.event.root_user_id, null);
  assert.equal(countsFromMe(deep.event), false);

  // 3. 在自己帖子下回复别人：标 own: true，不计入我回 N
  const ownThread = parseCreatedReply(makeCreate({ id: '9102', replyTo: '300', toUid: '1', toHandle: 'Me', conv: '300' }), meRef);
  assert.equal(ownThread.ok, true);
  assert.equal(ownThread.event.own, true);
  assert.equal(countsFromMe(ownThread.event), false);

  // 4. 原创帖 & 他人帖 & X 接口错：安全忽略
  assert.deepEqual(parseCreatedReply(makeCreate(), meRef), { ok: true, event: null, reason: 'not_reply' });
  assert.deepEqual(parseCreatedReply(makeCreate({ uid: '9', handle: 'Else', replyTo: '100', toUid: '2', toHandle: 'Fan', conv: '100' }), meRef), { ok: true, event: null, reason: 'not_me' });
  assert.deepEqual(parseCreatedReply({ errors: [{ message: 'rate limit' }] }, meRef), { ok: true, event: null, reason: 'api_error' });

  // 5. 长文 CreateNoteTweet（notetweet_create / create_note_tweet）：主帖归 not_reply，长文回复优先取 note_tweet 正文
  const makeNoteCreate = (rootKey, { replyTo, toUid, toHandle, conv, noteText } = {}) => {
    const base = makeCreate({ id: '9105', replyTo, toUid, toHandle, conv, text: '@u2 截断正文…' });
    const result = base.data.create_tweet.tweet_results.result;
    if (noteText) result.note_tweet = { note_tweet_results: { result: { text: noteText } } };
    return { data: { [rootKey]: { tweet_results: { result } } } };
  };
  assert.deepEqual(parseCreatedReply(makeNoteCreate('notetweet_create', { noteText: '很长的原创长文内容' }), meRef), { ok: true, event: null, reason: 'not_reply' });
  assert.deepEqual(parseCreatedReply(makeNoteCreate('create_note_tweet', { noteText: '很长的原创长文内容' }), meRef), { ok: true, event: null, reason: 'not_reply' });
  const noteReply = parseCreatedReply(makeNoteCreate('notetweet_create', { replyTo: '100', toUid: '2', toHandle: 'Fan', conv: '100', noteText: '@Fan 这是一条完整的长文回复' }), meRef);
  assert.equal(noteReply.ok, true);
  assert.equal(noteReply.event.root_user_id, '2');
  assert.equal(noteReply.event.text, '这是一条完整的长文回复');

  // 6. 结构缺失：明确返回 ok: false 以便写入日志
  assert.deepEqual(parseCreatedReply({ data: {} }, meRef), { ok: false, reason: 'missing_tweet_result' });
  assert.deepEqual(parseCreatedReply(makeCreate({ replyTo: '100', toUid: '2', toHandle: 'Fan', conv: null }), meRef), { ok: false, reason: 'missing_conversation_id' });
  assert.deepEqual(parseCreatedReply(makeCreate({ replyTo: '100', toUid: '2', toHandle: 'Fan', conv: '100', createdAt: 'bad-date' }), meRef), { ok: false, reason: 'missing_created_at' });
});

test('parseMyLatestPost：提取本人主页最新主帖时间（跳过置顶/转推/回复/他人）', () => {
  const meRef = { userId: '1', handle: 'Me' };
  const mkTweet = ({ id, uid = '1', handle = 'Me', at, extra = {} }) => ({
    entryId: `tweet-${id}`,
    content: {
      itemContent: {
        tweet_results: {
          result: {
            __typename: 'Tweet',
            rest_id: id,
            core: { user_results: { result: { rest_id: uid, core: { screen_name: handle } } } },
            legacy: { id_str: id, user_id_str: uid, created_at: new Date(at).toUTCString(), full_text: 'post', ...extra },
          },
        },
      },
    },
  });
  const tOld = Date.parse('2026-12-06T08:00:00Z');
  const tNew = Date.parse('2026-12-06T12:30:00Z');
  const tReply = Date.parse('2026-12-06T12:50:00Z');
  const tRt = Date.parse('2026-12-06T12:55:00Z');
  const tPinned = Date.parse('2026-12-06T12:59:00Z');
  const payload = {
    data: {
      user: {
        result: {
          timeline_v2: {
            timeline: {
              instructions: [
                { type: 'TimelinePinEntry', entries: [mkTweet({ id: '1', at: tPinned })] },
                {
                  type: 'TimelineAddEntries',
                  entries: [
                    mkTweet({ id: '2', at: tOld }),
                    mkTweet({ id: '3', at: tNew }),
                    mkTweet({ id: '4', at: tReply, extra: { in_reply_to_status_id_str: '99' } }),
                    mkTweet({ id: '5', at: tRt, extra: { retweeted_status_result: { result: { rest_id: '88' } } } }),
                    mkTweet({ id: '6', uid: '2', handle: 'Other', at: tRt }),
                  ],
                },
              ],
            },
          },
        },
      },
    },
  };
  assert.deepEqual(parseMyLatestPost(payload, meRef), { newestTs: tNew, count: 2 });
  assert.throws(() => parseMyLatestPost({ data: {} }, meRef), ParseError);
});

test('parseNotificationsTap 与回复栏 URL 解析：All 跳过非帖子通知并留去敏类型，Mentions 维持严格校验', () => {
  const meRef = { userId: '1', handle: 'Me' };
  const mixedPayload = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  entries: [
                    {
                      content: {
                        entryType: 'TimelineTimelineItem',
                        clientEventInfo: { element: 'users_liked_your_tweet' },
                        itemContent: {
                          itemType: 'TimelineNotification',
                          notification_icon: 'heart_icon',
                          template: { target_objects: [{ tweet_results: { result: { rest_id: '50' } } }] },
                        },
                      },
                    },
                    {
                      content: {
                        entryType: 'TimelineTimelineItem',
                        itemContent: {
                          itemType: 'TimelineTweet',
                          tweet_results: {
                            result: {
                              rest_id: '9201',
                              core: { user_results: { result: { rest_id: '2', core: { screen_name: 'Fan', name: '粉丝' } } } },
                              legacy: {
                                id_str: '9201', user_id_str: '2', created_at: 'Thu Nov 12 08:00:00 +0000 2026',
                                full_text: '@Me 很赞', in_reply_to_status_id_str: '50',
                                in_reply_to_user_id_str: '1', in_reply_to_screen_name: 'Me', conversation_id_str: '50',
                              },
                            },
                          },
                        },
                      },
                    },
                    { content: { cursorType: 'Bottom', value: 'CUR_NEXT' } },
                  ],
                }],
              },
            },
          },
        },
      },
    },
  };

  // All 页：抽出回复，跳过点赞通知并保留去敏类型，不抛错
  const all = parseNotificationsTap(mixedPayload, meRef, { timeline: 'All' });
  assert.equal(all.events.length, 1);
  assert.equal(all.events[0].id, '9201');
  assert.equal(all.events[0].root_mine, true);
  assert.equal(all.nonTweetEntries, 1);
  assert.deepEqual(all.nonTweetKinds, ['TimelineNotification:heart_icon:users_liked_your_tweet']);
  assert.equal(all.bottomCursor, 'CUR_NEXT');

  // Mentions 页：保持严格校验，遇到非帖子条目明确抛错
  assert.throws(() => parseNotificationsTap(mixedPayload, meRef, { timeline: 'Mentions' }), ParseError);

  // UserRepliesTimeline URL 目标用户与游标解析
  const ownUrl = 'https://x.com/i/api/graphql/QID/UserRepliesTimeline?variables=%7B%22userId%22%3A%221%22%2C%22count%22%3A20%2C%22cursor%22%3A%22C1%22%7D';
  const noCurUrl = 'https://x.com/i/api/graphql/QID/UserTweetsAndReplies?variables=%7B%22userId%22%3A%22999%22%7D';
  assert.equal(repliesTapTargetUserId(ownUrl), '1');
  assert.equal(repliesTapHasCursor(ownUrl), true);
  assert.equal(repliesTapTargetUserId(noCurUrl), '999');
  assert.equal(repliesTapHasCursor(noCurUrl), false);
  assert.equal(repliesTapTargetUserId('not-a-url'), null);
});

test('parseNotificationsTap：增量提取用户蓝 V 状态 is_blue_verified，缺省时不写脏值', () => {
  const mkEntry = (id, uid, handle, blue) => ({
    entryId: `tweet-${id}`,
    content: {
      entryType: 'TimelineTimelineItem',
      itemContent: {
        itemType: 'TimelineTweet',
        tweet_results: {
          result: {
            rest_id: id,
            core: {
              user_results: {
                result: {
                  rest_id: uid,
                  ...(blue === undefined ? {} : { is_blue_verified: blue }),
                  core: { screen_name: handle, name: handle },
                },
              },
            },
            legacy: {
              id_str: id,
              user_id_str: uid,
              in_reply_to_user_id_str: '1',
              in_reply_to_status_id_str: '100',
              conversation_id_str: '100',
              created_at: 'Mon Nov 17 08:00:00 +0000 2026',
              full_text: '@me hi',
            },
          },
        },
      },
    },
  });
  const payload = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  entries: [
                    mkEntry('9301', '21', 'blueuser', true),
                    mkEntry('9302', '22', 'normaluser', false),
                    mkEntry('9303', '23', 'legacyuser', undefined),
                  ],
                }],
              },
            },
          },
        },
      },
    },
  };
  const got = parseNotificationsTap(payload, { userId: '1', handle: 'me' }, { timeline: 'All' });
  const byId = Object.fromEntries(got.events.map((e) => [e.id, e]));
  assert.equal(byId['9301'].blue_verified, true);
  assert.equal(byId['9302'].blue_verified, false);
  assert.equal('blue_verified' in byId['9303'], false, '未返回 is_blue_verified 时不写入字段');
  const metaById = Object.fromEntries(got.userMeta.map((m) => [m.id, m]));
  assert.equal(metaById['21'].blue, true);
  assert.equal(metaById['22'].blue, false);
  assert.equal(metaById['23'], undefined);
});

test('parseNotificationsTap：同时提取作者关注关系 rel（mutual/fan/following/none）与蓝 V 到 userMeta', () => {
  const mkEntry = (id, uid, handle, relPersp, blue) => ({
    entryId: `tweet-${id}`,
    content: {
      entryType: 'TimelineTimelineItem',
      itemContent: {
        itemType: 'TimelineTweet',
        tweet_results: {
          result: {
            rest_id: id,
            core: {
              user_results: {
                result: {
                  rest_id: uid,
                  ...(blue === undefined ? {} : { is_blue_verified: blue }),
                  ...(relPersp ? { relationship_perspectives: relPersp } : {}),
                  core: { screen_name: handle, name: handle },
                },
              },
            },
            legacy: {
              id_str: id,
              user_id_str: uid,
              in_reply_to_user_id_str: '1',
              in_reply_to_status_id_str: '100',
              conversation_id_str: '100',
              created_at: 'Mon Nov 17 08:00:00 +0000 2026',
              full_text: '@me hi',
            },
          },
        },
      },
    },
  });
  const payload = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  entries: [
                    mkEntry('9401', '31', 'm1', { following: true, followed_by: true }, true),
                    mkEntry('9402', '32', 'f1', { following: false, followed_by: true }, false),
                    mkEntry('9403', '33', 'g1', { following: true, followed_by: false }),
                    mkEntry('9404', '34', 'n1', { following: false, followed_by: false }),
                    mkEntry('9405', '35', 'u1', { following: null, followed_by: null }),
                  ],
                }],
              },
            },
          },
        },
      },
    },
  };
  const got = parseNotificationsTap(payload, { userId: '1', handle: 'me' }, { timeline: 'All' });
  const metaById = Object.fromEntries(got.userMeta.map((m) => [m.id, m]));
  assert.deepEqual(metaById['31'], { id: '31', blue: true, rel: 'mutual' });
  assert.deepEqual(metaById['32'], { id: '32', blue: false, rel: 'fan' });
  assert.deepEqual(metaById['33'], { id: '33', rel: 'following' });
  assert.deepEqual(metaById['34'], { id: '34', rel: 'none' });
  assert.equal(metaById['35'], undefined, 'following/followed_by 为 null 时不得产出 rel=none');
});

test('新版 x-web：NotificationsTimeline（timelineType + snake_case 信封 + details/reply_to_* + verification）', () => {
  const meRef = { userId: '1', handle: 'Me' };
  const tReply = Date.parse('2026-12-16T08:00:00Z');
  const urlPriority = 'https://api.x.com/graphql/H1/NotificationsTimeline?variables=' + encodeURIComponent(JSON.stringify({ timelineType: 'Priority', count: 40, cursor: 'C0' }));
  const urlMentions = 'https://api.x.com/graphql/H1/NotificationsTimeline?variables=' + encodeURIComponent(JSON.stringify({ timelineType: 'Mentions', count: 40 }));
  assert.deepEqual(notificationsTapMeta(urlPriority), { timeline: 'Priority', hasCursor: true });
  assert.deepEqual(notificationsTapMeta(urlMentions), { timeline: 'Mentions', hasCursor: false });

  const payload = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  __typename: 'TimelineAddEntries',
                  entries: [
                    { entry_id: 'cursor-top', content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Top', value: 'T1' } },
                    {
                      entry_id: 'notif-follow-1',
                      content: {
                        __typename: 'TimelineTimelineItem',
                        client_event_info: { element: 'users_followed_you' },
                        itemContent: {
                          __typename: 'TimelineNotification',
                          icon: 'person_icon',
                          template: { __typename: 'TimelineNotificationAggregateUserActions' },
                        },
                      },
                    },
                    {
                      entry_id: 'notif-reply-1',
                      content: {
                        __typename: 'TimelineTimelineItem',
                        client_event_info: { element: 'user_replied_to_your_tweet' },
                        itemContent: {
                          __typename: 'TimelineTweet',
                          tweet_results: {
                            result: {
                              __typename: 'Tweet',
                              rest_id: '9501',
                              core: {
                                user_results: {
                                  result: {
                                    __typename: 'User',
                                    rest_id: '42',
                                    core: { name: '新前端粉丝', screen_name: 'NewFan' },
                                    avatar: { image_url: 'https://pbs.twimg.com/42.jpg' },
                                    relationship_perspectives: { following: true, followed_by: true, blocking: false, muting: false },
                                    verification: { is_blue_verified: true },
                                  },
                                },
                              },
                              details: {
                                created_at_ms: tReply,
                                full_text: '@Me 新前端回复测试',
                                display_text_range: [4, 11],
                              },
                              legacy: { conversation_id_str: '800', lang: 'zh' },
                              reply_to_results: { __typename: 'TweetResults', rest_id: '800' },
                              reply_to_user_results: { rest_id: '1', result: { __typename: 'User', rest_id: '1', core: { screen_name: 'Me' } } },
                            },
                          },
                        },
                      },
                    },
                    { entry_id: 'cursor-bottom', content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: 'B_XWEB' } },
                  ],
                }],
              },
            },
          },
        },
      },
    },
  };

  const got = parseNotificationsTap(payload, meRef, { timeline: 'Priority' });
  assert.equal(got.events.length, 1);
  assert.deepEqual(got.events[0], {
    id: '9501',
    actor_id: '42',
    actor_handle: 'NewFan',
    actor_name: '新前端粉丝',
    actor_avatar: 'https://pbs.twimg.com/42.jpg',
    blue_verified: true,
    created_at: tReply,
    target_post_id: '800',
    conversation_id: '800',
    root_mine: true,
    text: '新前端回复测试',
  });
  assert.deepEqual(got.userMeta, [{ id: '42', blue: true, rel: 'mutual' }]);
  assert.equal(got.nonTweetEntries, 1);
  assert.deepEqual(got.nonTweetKinds, ['TimelineNotification:person_icon:users_followed_you']);
  assert.equal(got.bottomCursor, 'B_XWEB');
  assert.throws(() => parseNotificationsTap(payload, meRef, { timeline: 'Mentions' }), ParseError);
});

test('新版 x-web：UserRepliesTimeline / UserOriginalsTimeline / CreateTweet / viewer_v2 scheduled_tweet_list', () => {
  const meRef = { userId: '1', handle: 'Me' };
  const t1 = Date.parse('2026-12-16T06:00:00Z');
  const t2 = Date.parse('2026-12-16T09:00:00Z');
  const tPinned = Date.parse('2026-12-16T10:00:00Z');

  // screenName URL 提取
  const repliesUrl = 'https://api.x.com/graphql/H2/UserRepliesTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'Me', count: 20, cursor: 'C2' }));
  const origUrl = 'https://api.x.com/graphql/H3/UserOriginalsTimeline?variables=' + encodeURIComponent(JSON.stringify({ screenName: 'Other_User', count: 20 }));
  assert.equal(repliesTapTargetUserId(repliesUrl), null);
  assert.equal(repliesTapTargetScreenName(repliesUrl), 'Me');
  assert.equal(repliesTapHasCursor(repliesUrl), true);
  assert.equal(repliesTapTargetScreenName(origUrl), 'Other_User');
  assert.equal(repliesTapHasCursor(origUrl), false);
  assert.equal(repliesTapTargetScreenName('https://api.x.com/graphql/H3/UserOriginalsTimeline?variables=%7B%7D'), null);

  const xwebTweet = (id, uid, handle, ts, extra = {}) => ({
    __typename: 'Tweet',
    rest_id: id,
    core: { user_results: { result: { __typename: 'User', rest_id: uid, core: { screen_name: handle, name: handle } } } },
    details: { created_at_ms: ts, full_text: extra.text || `text-${id}` },
    legacy: { conversation_id_str: extra.conv || id },
    ...(extra.replyTo ? { reply_to_results: { __typename: 'TweetResults', rest_id: extra.replyTo } } : {}),
    ...(extra.replyToUid ? { reply_to_user_results: { rest_id: extra.replyToUid, result: { __typename: 'User', rest_id: extra.replyToUid, core: { screen_name: extra.replyToHandle || `u${extra.replyToUid}` } } } } : {}),
    ...(extra.quoted ? { quoted_tweet_results: { __typename: 'TweetResults', rest_id: extra.quoted.rest_id, result: extra.quoted } } : {}),
  });

  // 1. UserRepliesTimeline（profile_user_replies_timeline + __typename TimelinePinEntry + entry_id + cursor_type + quoted_tweet_results 忽略）
  const repliesPayload = {
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_replies_timeline: {
            timeline: {
              instructions: [
                {
                  __typename: 'TimelinePinEntry',
                  entry: { entry_id: 'tweet-pin', content: { __typename: 'TimelineTimelineItem', itemContent: { __typename: 'TimelineTweet', tweet_results: { result: xwebTweet('10', '1', 'Me', tPinned) } } } },
                },
                {
                  __typename: 'TimelineAddEntries',
                  entries: [
                    {
                      entry_id: 'profile-conversation-9601',
                      content: {
                        __typename: 'TimelineTimelineModule',
                        items: [
                          { entry_id: 'item-1', item: { __typename: 'TimelineTweetItem', itemContent: { __typename: 'TimelineTweet', tweet_results: { result: xwebTweet('700', '2', 'Fan', t1) } } } },
                          {
                            entry_id: 'item-2',
                            item: {
                              __typename: 'TimelineTweetItem',
                              itemContent: {
                                __typename: 'TimelineTweet',
                                tweet_results: {
                                  result: xwebTweet('9601', '1', 'Me', t2, {
                                    conv: '700',
                                    replyTo: '700',
                                    replyToUid: '2',
                                    replyToHandle: 'Fan',
                                    text: '@Fan 同意',
                                    quoted: xwebTweet('999', '1', 'Me', tPinned, { conv: '998', replyTo: '998', replyToUid: '9' }),
                                  }),
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                    { entry_id: 'cursor-bottom-xweb', content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: 'NEXT_R' } },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  };
  const rOut = parseMyReplies(repliesPayload, meRef);
  assert.equal(rOut.events.length, 1, 'quoted_tweet_results 内的帖子不得混入回复列表');
  assert.deepEqual(
    [rOut.events[0].id, rOut.events[0].root_user_id, rOut.events[0].root_handle, rOut.events[0].text, rOut.events[0].created_at],
    ['9601', '2', 'Fan', '同意', t2],
  );
  assert.equal(rOut.bottomCursor, 'NEXT_R');

  // 2. UserOriginalsTimeline（profile_user_originals_timeline + 跳过置顶与非帖子模块与引用内嵌）
  const originalsPayload = {
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_originals_timeline: {
            timeline: {
              instructions: [
                {
                  __typename: 'TimelinePinEntry',
                  entry: { entry_id: 'pin-1', content: { itemContent: { tweet_results: { result: xwebTweet('10', '1', 'Me', tPinned) } } } },
                },
                {
                  __typename: 'TimelineAddEntries',
                  entries: [
                    { entry_id: 'who-to-follow-1', content: { __typename: 'TimelineTimelineModule', items: [] } },
                    { entry_id: 'tweet-9701', content: { itemContent: { tweet_results: { result: xwebTweet('9701', '1', 'Me', t1) } } } },
                    { entry_id: 'tweet-9702', content: { itemContent: { tweet_results: { result: xwebTweet('9702', '1', 'Me', t2, { quoted: xwebTweet('9799', '1', 'Me', tPinned) }) } } } },
                    { entry_id: 'cursor-bottom-orig', content: { cursor_type: 'Bottom', value: 'NEXT_O' } },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  };
  assert.deepEqual(parseMyLatestPost(originalsPayload, meRef), { newestTs: t2, count: 2 });

  // 3. parseCreatedReply 支持新版 x-web 字段与 create_tweet_note_tweet
  const createdXweb = parseCreatedReply({
    data: {
      create_tweet_note_tweet: {
        tweet_results: {
          result: xwebTweet('9801', '1', 'Me', t2, { conv: '700', replyTo: '700', replyToUid: '2', replyToHandle: 'Fan', text: '@Fan 新前端实时回复' }),
        },
      },
    },
  }, meRef);
  assert.equal(createdXweb.ok, true);
  assert.equal(createdXweb.event.id, '9801');
  assert.equal(createdXweb.event.root_user_id, '2');
  assert.equal(createdXweb.event.root_handle, 'Fan');
  assert.equal(createdXweb.event.created_at, t2);
  assert.equal(createdXweb.event.text, '新前端实时回复');

  // 4. parseScheduledTweets 支持 data.viewer_v2.scheduled_tweet_list
  const sched = parseScheduledTweets({
    data: {
      viewer_v2: {
        scheduled_tweet_list: [
          { rest_id: 'sv2-1', scheduling_info: { execute_at: 1_800_000_000 }, tweet_create_request: { status: '新版排期帖' } },
        ],
      },
    },
  });
  assert.deepEqual(sched, [{ id: 'sv2-1', executeAt: 1_800_000_000_000, text: '新版排期帖' }]);
});

test('回归：is_following 不得伪造 rel；空转推对象不误判；reply_to_results.result.rest_id 生效且内嵌父帖不混入', () => {
  const meRef = { userId: '1', handle: 'Me' };
  const t1 = Date.parse('2026-12-16T06:00:00Z');
  const t2 = Date.parse('2026-12-16T09:00:00Z');

  // P1-1: NotificationsTimeline 中仅返回 is_following: true/false 且无 relationship_perspectives 时，不产出 rel
  const notifPayload = {
    data: {
      viewer_v2: {
        user_results: {
          result: {
            notification_timeline: {
              timeline: {
                instructions: [{
                  entries: [{
                    entry_id: 'notif-1',
                    content: {
                      itemContent: {
                        __typename: 'TimelineTweet',
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '9901',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '77',
                                  core: { screen_name: 'FlagOnly', name: 'FlagOnly' },
                                  is_following: true,
                                  verification: { is_blue_verified: true },
                                },
                              },
                            },
                            details: { created_at_ms: t2, full_text: '@Me hello' },
                            legacy: { conversation_id_str: '800' },
                            reply_to_results: { result: { rest_id: '800' } },
                            reply_to_user_results: { rest_id: '1' },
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
    },
  };
  const notifRes = parseNotificationsTap(notifPayload, meRef, { timeline: 'All' });
  assert.equal(notifRes.events.length, 1);
  assert.equal(notifRes.events[0].target_post_id, '800');
  assert.deepEqual(notifRes.userMeta, [{ id: '77', blue: true }]);

  // P2-1: 空 {} 的 retweeted_status_result / retweeted_tweet_results 不误判为转推
  const origPayload = {
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_originals_timeline: {
            timeline: {
              instructions: [{
                __typename: 'TimelineAddEntries',
                entries: [{
                  entry_id: 'tweet-9910',
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '9910',
                          core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                          details: { created_at_ms: t2, full_text: '主帖' },
                          legacy: { conversation_id_str: '9910', retweeted_status_result: {} },
                          retweeted_status_result: {},
                          retweeted_tweet_results: {},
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
  assert.deepEqual(parseMyLatestPost(origPayload, meRef), { newestTs: t2, count: 1 });

  // P2-4: reply_to_results 内嵌被回复的本人帖子不混入 parseMyReplies，且支持 reply_to_results.result.rest_id
  const repliesPayload = {
    data: {
      user_result_by_screen_name: {
        result: {
          profile_user_replies_timeline: {
            timeline: {
              instructions: [{
                __typename: 'TimelineAddEntries',
                entries: [{
                  entry_id: 'tweet-9920',
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '9920',
                          core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                          details: { created_at_ms: t2, full_text: '@Fan 回复正文' },
                          legacy: { conversation_id_str: '700' },
                          reply_to_results: {
                            result: {
                              __typename: 'Tweet',
                              rest_id: '700',
                              core: { user_results: { result: { rest_id: '1', core: { screen_name: 'Me' } } } },
                              details: { created_at_ms: t1, full_text: '被内嵌的父帖' },
                              legacy: { conversation_id_str: '700', in_reply_to_status_id_str: '699' },
                            },
                          },
                          reply_to_user_results: { rest_id: '2', result: { rest_id: '2', core: { screen_name: 'Fan' } } },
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
  const repRes = parseMyReplies(repliesPayload, meRef);
  assert.equal(repRes.events.length, 1);
  assert.equal(repRes.events[0].id, '9920');
  assert.equal(repRes.events[0].reply_to_id, '700');
});

test('新版 x-web 排期增删改 mutation（scheduleTweetCreateMutation / Update / deleteScheduledTweetMutation）', () => {
  const execSec = 1797400140;
  const created = parseScheduledCreate(
    JSON.stringify({ variables: { execute_at: execSec, post_tweet_request: { status: '新排期正文' } } }),
    JSON.stringify({ data: { scheduledtweet_v2_insert: { rest_id: '2133065730510012417', id: 'U2NoZWR1bGVkVHdlZXQ6MQ==' } } }),
  );
  assert.equal(created.reason, null);
  assert.equal(created.item.id, '2133065730510012417');
  assert.equal(created.item.executeAt, execSec * 1000);
  assert.equal(created.item.text, '新排期正文');

  const updated = parseScheduledCreate(
    JSON.stringify({ variables: { scheduled_tweet_id: '2133065730510012417', execute_at: execSec + 1800, post_tweet_request: { status: '改时间后的正文' } } }),
    JSON.stringify({ data: { scheduledtweet_put: 'Done' } }),
  );
  assert.equal(updated.reason, null);
  assert.equal(updated.item.id, '2133065730510012417');
  assert.equal(updated.item.executeAt, (execSec + 1800) * 1000);
  assert.equal(updated.item.text, '改时间后的正文');

  const deleted = parseScheduledDelete(
    JSON.stringify({ variables: { scheduled_tweet_id: '2133065730510012417' } }),
    JSON.stringify({ data: { scheduledtweet_delete: 'Done' } }),
  );
  assert.equal(deleted.reason, null);
  assert.equal(deleted.id, '2133065730510012417');
});
