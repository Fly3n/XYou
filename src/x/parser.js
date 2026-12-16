// 解析层：把旁听到的 X 接口原始 JSON 变成与 X 无关的结构。X 改返回结构时只改这个文件。
// parseMentions：别人对我的回复（提及列表）；parseMyReplies：我在别人帖子下的回复（文件后半）。
//
// 提及有两种来源，parseMentions 自己认：
// - GraphQL NotificationsTimeline（X 网页版现在用的，2026-11-19 小号实测结构）：data…notification_timeline.timeline.instructions，
//   条目 TimelineTimelineItem 里是 itemContent.tweet_results.result（legacy + core.user_results），游标在 TimelineTimelineCursor。
// - 旧版 REST mentions.json：globalObjects + timeline.instructions，在真实账号上用过。
// 字段对不上时抛 ParseError，由上层提示用户，不静默吞掉。

export class ParseError extends Error {}

const SNOWFLAKE_EPOCH = 1288834974657n;

/** 帖子发布时间（毫秒）。优先 details.created_at_ms 与 created_at，读不出时用雪花 ID 推算。 */
export function tweetTime(tweet) {
  if (typeof tweet.created_at_ms === 'number' && Number.isFinite(tweet.created_at_ms)) return tweet.created_at_ms;
  const t = Date.parse(tweet.created_at);
  if (!Number.isNaN(t)) return t;
  return Number((BigInt(tweet.id_str) >> 22n) + SNOWFLAKE_EPOCH);
}

export const idGt = (a, b) => BigInt(a) > BigInt(b);

/** 回复内容的摘要：去掉开头的 @某人，最多留 100 个字。只给弹窗「点开某人」时看，拿不到就是空串，不影响统计。 */
const snippet = (raw) => (typeof raw === 'string' ? [...raw.replace(/^(@\w+\s+)+/, '').trim()].slice(0, 100).join('') : '');

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const v of Array.isArray(node) ? node : Object.values(node)) walk(v, visit);
}

/** 旧版 REST：globalObjects 里是帖子和用户，时间线条目只引用帖子 ID。 */
function fromRest(body) {
  const go = body?.globalObjects;
  const instructions = body?.timeline?.instructions;
  // 实测：列表为空时 globalObjects 是 {}，没有 tweets / users 这两个键
  const tweets = go?.tweets || {};
  const users = go?.users || {};
  if (!go || typeof go !== 'object' || !Array.isArray(instructions)) {
    throw new ParseError('返回结构不是预期的 globalObjects + timeline.instructions');
  }

  // 只认时间线条目直接引用的帖子：globalObjects.tweets 里还混着被回复、被引用的旧帖，不能拿来判断时间范围
  const entryIds = [];
  let bottomCursor = null;
  walk(instructions, (n) => {
    if (n.tweet && typeof n.tweet.id === 'string') entryIds.push(n.tweet.id);
    if (n.cursor && n.cursor.cursorType === 'Bottom' && typeof n.cursor.value === 'string') bottomCursor = n.cursor.value;
  });
  // 返回里明明有帖子，时间线却一条都没引用到：说明条目结构变了，不能当成「列表为空」
  if (!entryIds.length && Object.keys(tweets).length) {
    throw new ParseError('返回里有帖子，但时间线条目里找不到对它们的引用');
  }
  return { tweets, users, entryIds, bottomCursor };
}

const SAFE_DIAG_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
const safeDiagToken = (v) => (typeof v === 'string' && SAFE_DIAG_TOKEN.test(v) ? v : null);

/**
 * 将 GraphQL 帖子对象（兼容旧版 legacy 全量字段与新版 x-web rest_id + details + reply_to_* 结构）
 * 归一成统一字段形态，供通知、我的回复、发帖旁听与主页主帖共用。
 */
function normalizeGraphqlTweet(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw.__typename === 'TweetWithVisibilityResults' ? raw.tweet : raw;
  if (!t || typeof t !== 'object') return null;
  const l = t.legacy && typeof t.legacy === 'object' ? t.legacy : null;
  const d = t.details && typeof t.details === 'object' ? t.details : null;
  const id = (typeof l?.id_str === 'string' && l.id_str) || (typeof t.rest_id === 'string' && t.rest_id) || null;
  if (!id || (!l && !d)) return null;
  const u = t.core?.user_results?.result || t.core?.user_result?.result || null;
  const userId = l?.user_id_str || u?.rest_id || null;
  const screen = u?.core?.screen_name ?? u?.legacy?.screen_name ?? null;
  const inReplyToStatusId = l?.in_reply_to_status_id_str || t.reply_to_results?.rest_id || t.reply_to_results?.result?.rest_id || t.reply_to_results?.result?.tweet?.rest_id || null;
  const inReplyToUserId = l?.in_reply_to_user_id_str || t.reply_to_user_results?.rest_id || t.reply_to_user_results?.result?.rest_id || null;
  const inReplyToScreenName = l?.in_reply_to_screen_name
    || t.reply_to_user_results?.result?.core?.screen_name
    || t.reply_to_user_results?.result?.legacy?.screen_name
    || null;
  const conv = l?.conversation_id_str || t.conversation_id_str || null;
  const createdAtMs = typeof d?.created_at_ms === 'number' && Number.isFinite(d.created_at_ms) ? d.created_at_ms : null;
  const fullText = d?.full_text ?? l?.full_text ?? l?.text;
  const isRetweet = Boolean(t.retweeted_status_result?.result || t.retweeted_tweet_results?.result || t.retweeted_tweet_results?.rest_id || l?.retweeted_status_result?.result || l?.retweeted_status_id_str);
  return {
    tweet: {
      ...(l || {}),
      id_str: id,
      user_id_str: userId,
      screen,
      ...(conv ? { conversation_id_str: conv } : {}),
      ...(inReplyToStatusId ? { in_reply_to_status_id_str: inReplyToStatusId } : {}),
      ...(inReplyToUserId ? { in_reply_to_user_id_str: inReplyToUserId } : {}),
      ...(inReplyToScreenName ? { in_reply_to_screen_name: inReplyToScreenName } : {}),
      ...(fullText !== undefined ? { full_text: fullText } : {}),
      ...(createdAtMs !== null ? { created_at_ms: createdAtMs } : {}),
      is_retweet: isRetweet,
    },
    user: u,
    raw: t,
  };
}

/** GraphQL：每个条目自带帖子和作者，这里换成和 REST 一样的形状（帖子表、用户表、条目里的帖子 ID）。 */
function fromGraphql(body, inspect, { allowNonTweet = false } = {}) {
  let instructions = null;
  walk(body?.data, (n) => {
    if (!instructions && Array.isArray(n.instructions)) instructions = n.instructions;
  });
  if (!instructions) {
    const err = body?.errors?.[0]?.message;
    throw new ParseError(err ? `X 返回错误：${String(err).slice(0, 200)}` : '返回里找不到通知时间线（instructions）');
  }
  const tweets = {};
  const users = {};
  const entryIds = [];
  let bottomCursor = null;
  let candidates = 0;
  let unknown = 0;
  let nonTweetEntries = 0;
  const nonTweetKinds = new Set();
  const recordNonTweet = (parts) => {
    nonTweetEntries++;
    if (nonTweetKinds.size >= 24) return;
    const label = parts.map(safeDiagToken).filter(Boolean).join(':') || 'unknown';
    nonTweetKinds.add(label.slice(0, 80));
  };
  for (const ins of instructions) {
    for (const entry of ins?.entries || []) {
      let knownContent = false;
      const entryElement = entry?.content?.clientEventInfo?.element ?? entry?.content?.client_event_info?.element;
      walk(entry?.content, (node) => {
        const cursorType = node.cursorType ?? node.cursor_type;
        if (cursorType) {
          if (cursorType === 'Bottom' && typeof node.value === 'string') bottomCursor = node.value;
          knownContent = true;
          return;
        }
        const item = node.itemContent;
        if (!item) return;
        knownContent = true;
        const itemType = item.itemType || item.__typename;
        const nodeElement = node.clientEventInfo?.element ?? node.client_event_info?.element ?? entryElement;
        if (itemType !== 'TimelineTweet' && !item.tweet_results?.result) {
          if (allowNonTweet) {
            recordNonTweet([itemType, item.notification_icon || item.icon, nodeElement]);
            return;
          }
          unknown++;
          return;
        }
        candidates++;
        let t = item.tweet_results?.result;
        if (t?.__typename === 'TweetWithVisibilityResults') t = t.tweet;
        if (t?.__typename === 'TweetUnavailable' || t?.__typename === 'TweetTombstone') {
          inspect?.(t?.rest_id, 'unavailable_post');
          return;
        }
        const norm = normalizeGraphqlTweet(t);
        if (!norm) {
          throw new ParseError('通知里有帖子条目，但缺少帖子编号或正文结构');
        }
        const { tweet: nt, user: u } = norm;
        const userId = nt.user_id_str;
        if (!userId) throw new ParseError('通知里的帖子缺少作者数字 ID，无法确认回复人');
        tweets[nt.id_str] = nt;
        entryIds.push(nt.id_str);
        if (u && !users[userId]) {
          const blue = typeof u.verification?.is_blue_verified === 'boolean'
            ? u.verification.is_blue_verified
            : typeof u.is_blue_verified === 'boolean'
              ? u.is_blue_verified
              : (typeof u.legacy?.is_blue_verified === 'boolean' ? u.legacy.is_blue_verified : null);
          const relSrc = [u.relationship_perspectives, u.legacy, u].find((s) => s && typeof s === 'object' && (typeof s.following === 'boolean' || typeof s.followed_by === 'boolean'));
          const rel = relSrc
            ? (relSrc.following === true && relSrc.followed_by === true ? 'mutual'
              : relSrc.followed_by === true ? 'fan'
              : relSrc.following === true ? 'following'
              : 'none')
            : null;
          users[userId] = {
            screen_name: u.core?.screen_name ?? u.legacy?.screen_name,
            name: u.core?.name ?? u.legacy?.name ?? '',
            profile_image_url_https: u.avatar?.image_url ?? u.legacy?.profile_image_url_https ?? '',
            blue_verified: blue,
            rel,
          };
        }
      });
      if (!knownContent) {
        if (allowNonTweet) recordNonTweet([entry?.content?.entryType || entry?.content?.__typename, entryElement]);
        else unknown++;
      }
    }
  }
  if (unknown) throw new ParseError('通知里有无法识别或缺少内容的条目，不能把这一页当成完整结果');
  if (!entryIds.length && candidates) {
    throw new ParseError('通知里有条目，但解析不出任何帖子内容');
  }
  return { tweets, users, entryIds, bottomCursor, nonTweetEntries, nonTweetKinds: [...nonTweetKinds] };
}

function buildMentionResult({ tweets, users, entryIds, bottomCursor }, me, inspect) {
  const myHandle = (me.handle || '').toLowerCase();
  const mine = (userId, screenName) => {
    if (me.userId && userId) return userId === me.userId;
    if (myHandle && screenName) return screenName.toLowerCase() === myHandle;
    return null;
  };
  const isMe = (userId, screenName) => mine(userId, screenName) === true;

  const events = [];
  const metaById = new Map();
  let newestId = null;
  let newestTs = null;
  let oldestId = null;
  let oldestTs = null;
  let missing = 0;

  for (const id of new Set(entryIds)) {
    const t = tweets[id];
    if (!t) {
      inspect?.(id, 'missing_post_payload');
      missing++;
      continue;
    }
    const ts = tweetTime(t);
    if (!newestId || idGt(id, newestId)) {
      newestId = id;
      newestTs = ts;
    }
    if (!oldestId || idGt(oldestId, id)) {
      oldestId = id;
      oldestTs = ts;
    }

    if (!t.user_id_str) throw new ParseError('回复里缺少作者的数字用户 ID，无法确认是谁回复的');
    // 作者资料缺失时仍保留数字用户 ID：名字和头像可以先空着，不能因此静默丢掉整条回复。
    const author = users[t.user_id_str] || { screen_name: '', name: '', profile_image_url_https: '' };
    if (isMe(t.user_id_str, author.screen_name)) {
      inspect?.(id, 'own_reply');
      continue;
    }

    // 只收「直接回复我某条帖子/评论」的。引用、普通提及、回复别人时顺带 @ 我的，都不计
    if (!t.in_reply_to_status_id_str || !isMe(t.in_reply_to_user_id_str, t.in_reply_to_screen_name)) {
      inspect?.(id, t.in_reply_to_status_id_str ? 'reply_target_not_me' : 'not_reply');
      continue;
    }

    // 这串对话是不是从我的帖子开始的：只有「我的帖子下」的回复才上榜，
    // 我去别人帖子下评论、对方回我的不算。conversation_id_str 是对话根帖的 ID。
    const conv = t.conversation_id_str;
    if (!conv) throw new ParseError('回复里没有 conversation_id_str，无法判断是不是我帖子下的回复');
    const root = tweets[conv];
    let rootMine = null; // null = 这一页里看不出来，留给统计层用已知的根帖归属补判
    if (conv === t.in_reply_to_status_id_str) rootMine = true; // 直接回的就是根帖，而被回的人是我
    else if (root) rootMine = mine(root.user_id_str, users[root.user_id_str]?.screen_name);

    const blueVerified = typeof author.blue_verified === 'boolean'
      ? author.blue_verified
      : (typeof author.ext_is_blue_verified === 'boolean' ? author.ext_is_blue_verified : null);
    const authorRel = typeof author.rel === 'string'
      ? author.rel
      : ((typeof author.following === 'boolean' || typeof author.followed_by === 'boolean')
        ? (author.following === true && author.followed_by === true ? 'mutual'
          : author.followed_by === true ? 'fan'
          : author.following === true ? 'following'
          : 'none')
        : null);
    if (blueVerified !== null || authorRel !== null) {
      const prev = metaById.get(t.user_id_str) || { id: t.user_id_str };
      if (blueVerified !== null) prev.blue = blueVerified;
      if (authorRel !== null) prev.rel = authorRel;
      metaById.set(t.user_id_str, prev);
    }
    inspect?.(id, rootMine === true ? 'accepted_own_root' : rootMine === false ? 'accepted_other_root' : 'accepted_unknown_root');
    events.push({
      id,
      actor_id: t.user_id_str,
      actor_handle: author.screen_name || '',
      actor_name: author.name || '',
      actor_avatar: author.profile_image_url_https || '',
      ...(blueVerified !== null ? { blue_verified: blueVerified } : {}),
      created_at: ts,
      target_post_id: t.in_reply_to_status_id_str,
      conversation_id: conv,
      root_mine: rootMine,
      text: snippet(t.full_text ?? t.text),
    });
  }

  if (missing) throw new ParseError('时间线条目引用的帖子在返回里缺失，不能把这一页当成完整结果');

  return { events, userMeta: [...metaById.values()], entryIds: [...new Set(entryIds)], newestId, newestTs, oldestId, oldestTs, bottomCursor };
}

/**
 * @param body 接口原始返回
 * @param me   { handle, userId } 当前账号
 * @returns {{
 *   events: Array,        // 别人对我的回复
 *   entryIds: string[],   // 本页时间线里的全部帖子 ID（含不计数的普通提及），用于判断翻到哪了
 *   newestId: string|null, newestTs: number|null, oldestId: string|null, oldestTs: number|null,
 *   bottomCursor: string|null
 * }}
 */
export function parseMentions(body, me, inspect) {
  const raw = body?.data || (Array.isArray(body?.errors) && !body?.globalObjects)
    ? fromGraphql(body, inspect)
    : fromRest(body);
  return buildMentionResult(raw, me, inspect);
}

/**
 * 解析浏览器旁听到的 NotificationsTimeline（含「全部」「提及」「已认证」页）。
 * Mentions 维持严格校验；All / Verified 允许跳过点赞、关注等非帖子通知并输出去敏类型清单供诊断核对。
 */
export function parseNotificationsTap(body, me, { timeline = null, inspect = null } = {}) {
  if (!body || typeof body !== 'object') throw new ParseError('通知旁听返回不是有效对象');
  const raw = fromGraphql(body, inspect, { allowNonTweet: timeline !== 'Mentions' });
  return {
    ...buildMentionResult(raw, me, inspect),
    nonTweetEntries: raw.nonTweetEntries,
    nonTweetKinds: raw.nonTweetKinds,
  };
}

/** 从旁听到的 NotificationsTimeline URL 提取时间线类型与是否带翻页 cursor（仅读 URL 参数，不发请求）。 */
export function notificationsTapMeta(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 30_000) return { timeline: 'unknown', hasCursor: null };
  try {
    const vars = JSON.parse(new URL(rawUrl).searchParams.get('variables') || '{}');
    const rawType = typeof vars?.timelineType === 'string'
      ? vars.timelineType
      : (typeof vars?.timeline_type === 'string' ? vars.timeline_type : '');
    const timeline = ['All', 'Mentions', 'Verified', 'Priority'].includes(rawType) ? rawType : (rawType ? rawType.slice(0, 32) : 'unknown');
    return { timeline, hasCursor: Boolean(vars?.cursor) };
  } catch {
    return { timeline: 'unknown', hasCursor: null };
  }
}

/** 从旁听到的 UserRepliesTimeline URL 提取目标用户数字 ID，读不到返回 null。 */
export function repliesTapTargetUserId(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 30_000) return null;
  try {
    const vars = JSON.parse(new URL(rawUrl).searchParams.get('variables') || '{}');
    const id = vars?.userId == null ? '' : String(vars.userId);
    return /^\d{1,24}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** 从旁听到的 UserRepliesTimeline / UserOriginalsTimeline URL 提取目标用户 screenName，读不到返回 null。 */
export function repliesTapTargetScreenName(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 30_000) return null;
  try {
    const vars = JSON.parse(new URL(rawUrl).searchParams.get('variables') || '{}');
    const name = typeof vars?.screenName === 'string'
      ? vars.screenName.trim()
      : (typeof vars?.screen_name === 'string' ? vars.screen_name.trim() : '');
    return /^[A-Za-z0-9_]{1,32}$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** 判断旁听到的 UserRepliesTimeline 请求是否带翻页 cursor（用于诊断日志）。 */
export function repliesTapHasCursor(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 30_000) return null;
  try {
    const vars = JSON.parse(new URL(rawUrl).searchParams.get('variables') || '{}');
    return Boolean(vars?.cursor);
  } catch {
    return null;
  }
}

// ---------- 我自己的回复列表（GraphQL：个人主页「回复」栏） ----------
// 【待实测】按 X 网页版 GraphQL 时间线的常见形态写：data 里某处有 instructions，条目里的帖子是
// { legacy: { id_str, user_id_str, in_reply_to_*, conversation_id_str, ... }, core: { user_results } }。
// 不依赖具体层级，按特征找；找不到就抛 ParseError。

const NESTED = new Set(['retweeted_status_result', 'retweeted_tweet_results', 'quoted_status_result', 'quoted_tweet_results', 'quotedRefResult', 'reply_to_results']); // 被转发、被引用、被回复内嵌的原帖不算这个条目里的帖子

function collectTweets(node, out, info) {
  if (!node || typeof node !== 'object') return;
  if (node.__typename === 'TweetUnavailable' || node.__typename === 'TweetTombstone') {
    if (info) info.unavailable++;
    return;
  }
  const l = node.legacy && typeof node.legacy === 'object' ? node.legacy : null;
  const d = node.details && typeof node.details === 'object' ? node.details : null;
  const id = (typeof l?.id_str === 'string' && l.id_str) || (typeof node.rest_id === 'string' && node.rest_id) || null;
  const tweetNode = node.__typename === 'Tweet' || node.__typename === 'TweetWithVisibilityResults' || !!l?.user_id_str || !!d;
  if (id && (l || d) && tweetNode) {
    const norm = normalizeGraphqlTweet(node);
    if (norm) {
      if (!norm.tweet.user_id_str) throw new ParseError('我的回复条目缺少作者数字 ID，不能把这一页当成完整结果');
      out.push(norm.tweet);
    }
  }
  for (const [k, v] of Object.entries(node)) if (!NESTED.has(k)) collectTweets(v, out, info);
}

const isAuthorOf = (me, userId, screenName) => {
  if (me?.userId && userId) return userId === me.userId;
  const myHandle = (me?.handle || '').toLowerCase();
  return !!myHandle && !!screenName && screenName.toLowerCase() === myHandle;
};

function buildOutboundEvent({ id, createdAt, replyToId, toUserId, rootUser, rootScreen, conversationId, rawText }, me) {
  const own = rootUser ? isAuthorOf(me, rootUser, rootScreen) : !me?.userId && isAuthorOf(me, null, rootScreen);
  return {
    ...(own ? { own: true } : {}),
    id,
    created_at: createdAt,
    reply_to_id: replyToId,
    to_user_id: toUserId || null,
    root_user_id: rootUser || null,
    root_handle: rootScreen || null,
    conversation_id: conversationId,
    text: snippet(rawText),
  };
}

/** 解析网页端 CreateTweet / CreateNoteTweet / createTweetNoteTweetMutation 响应；仅在我本人发出的回复时返回可入库记录，主帖返回 not_reply，结构不符则返回错误原因。 */
export function parseCreatedReply(body, me = {}) {
  if (!body || typeof body !== 'object') return { ok: false, reason: 'invalid_body' };
  const created = body?.data?.create_tweet || body?.data?.notetweet_create || body?.data?.create_note_tweet || body?.data?.create_tweet_note_tweet;
  if (Array.isArray(body.errors) && body.errors.length && !created) {
    return { ok: true, event: null, reason: 'api_error' };
  }
  const norm = normalizeGraphqlTweet(created?.tweet_results?.result);
  if (!norm) {
    return { ok: false, reason: 'missing_tweet_result' };
  }
  const { tweet: l, raw } = norm;
  const id = l.id_str;
  if (!isAuthorOf(me, l.user_id_str, l.screen)) return { ok: true, event: null, reason: 'not_me' };
  if (!l.in_reply_to_status_id_str) return { ok: true, event: null, reason: 'not_reply' };
  const conv = l.conversation_id_str;
  if (!conv) return { ok: false, reason: 'missing_conversation_id' };
  const parsedTs = typeof l.created_at_ms === 'number' && Number.isFinite(l.created_at_ms)
    ? l.created_at_ms
    : Date.parse(l.created_at);
  const createdAt = !Number.isNaN(parsedTs) ? parsedTs
    : /^\d{15,24}$/.test(id) ? Number((BigInt(id) >> 22n) + SNOWFLAKE_EPOCH) : NaN;
  if (!Number.isFinite(createdAt)) return { ok: false, reason: 'missing_created_at' };
  const direct = conv === l.in_reply_to_status_id_str;
  const noteText = raw?.note_tweet?.note_tweet_results?.result?.text;
  return {
    ok: true,
    event: buildOutboundEvent({
      id,
      createdAt,
      replyToId: l.in_reply_to_status_id_str,
      toUserId: l.in_reply_to_user_id_str,
      rootUser: direct ? l.in_reply_to_user_id_str : null,
      rootScreen: direct ? l.in_reply_to_screen_name : null,
      conversationId: conv,
      rawText: (typeof noteText === 'string' && noteText) ? noteText : (l.full_text ?? l.text),
    }, me),
  };
}

/**
 * @returns {{
 *   events: Array,   // 我在别人帖子下的回复：{ id, created_at, reply_to_id, to_user_id, root_user_id, root_handle, conversation_id, text }
 *   newestId, newestTs, oldestId, oldestTs,   // 本页里我自己发的帖子（每个条目取最后一条，不含置顶）的范围，用于判断翻到哪了
 *   bottomCursor
 * }}
 */
export function parseMyReplies(body, me) {
  let instructions = null;
  walk(body?.data, (n) => {
    if (!instructions && Array.isArray(n.instructions)) instructions = n.instructions;
  });
  if (!instructions) {
    const err = body?.errors?.[0]?.message;
    throw new ParseError(err ? `X 返回错误：${String(err).slice(0, 200)}` : '返回里找不到时间线（instructions）');
  }

  const byId = new Map(); // 本页出现过的所有帖子，用来查对话根帖是谁发的
  const mine = new Map(); // 我发的
  const mains = []; // 每个条目里我发的最后一条：条目按它的时间排，前面的是被回复的旧帖
  let bottomCursor = null;
  let parsedEntries = 0;
  let blankEntries = 0;
  let contentEntries = 0;
  let unavailableEntries = 0;

  for (const ins of instructions) {
    if ((ins?.type || ins?.__typename) === 'TimelinePinEntry') continue; // 置顶帖可能很旧，不参与判断时间范围
    for (const entry of ins?.entries || []) {
      let cursorEntry = false;
      walk(entry, (n) => { if (n?.cursorType || n?.cursor_type) cursorEntry = true; });
      const entryId = entry?.entryId || entry?.entry_id || '';
      if (/^cursor-/.test(entryId) || cursorEntry) continue;
      contentEntries++;
      const found = [];
      const info = { unavailable: 0 };
      collectTweets(entry, found, info);
      if (!found.length) {
        if (info.unavailable) {
          unavailableEntries++;
          continue;
        }
        blankEntries++;
        continue;
      }
      parsedEntries++;
      let last = null;
      for (const t of found) {
        byId.set(t.id_str, t);
        if (isAuthorOf(me, t.user_id_str, t.screen)) {
          mine.set(t.id_str, t);
          last = t;
        }
      }
      if (last) mains.push(last);
    }
  }
  walk(instructions, (n) => {
    if ((n.cursorType ?? n.cursor_type) === 'Bottom' && typeof n.value === 'string') bottomCursor = n.value;
  });
  if (blankEntries) throw new ParseError('时间线里有内容条目，但解析不出帖子内容');
  if (contentEntries && !parsedEntries && unavailableEntries) {
    throw new ParseError('时间线里只有不可用的帖子，无法判断读取范围');
  }

  let newestId = null;
  let newestTs = null;
  let oldestId = null;
  let oldestTs = null;
  for (const t of mains) {
    if (!newestId || idGt(t.id_str, newestId)) {
      newestId = t.id_str;
      newestTs = tweetTime(t);
    }
    if (!oldestId || idGt(oldestId, t.id_str)) {
      oldestId = t.id_str;
      oldestTs = tweetTime(t);
    }
  }

  const events = [];
  for (const t of mine.values()) {
    if (!t.in_reply_to_status_id_str) continue; // 原创帖、转发
    const conv = t.conversation_id_str;
    if (!conv) throw new ParseError('我的回复里没有 conversation_id_str，无法判断是在谁的帖子下');
    // 对话根帖是谁发的：直接回的就是根帖时看被回复的人；否则看这一页里有没有带出根帖
    const root = byId.get(conv);
    let rootUser = null;
    let rootScreen = null;
    if (conv === t.in_reply_to_status_id_str) [rootUser, rootScreen] = [t.in_reply_to_user_id_str || null, t.in_reply_to_screen_name];
    else if (root) [rootUser, rootScreen] = [root.user_id_str, root.screen];
    // 我自己帖子下的回复：不计数，只记下「这个对话是我的」，帮别人回我的那份认出深层回复是不是在我帖子下
    events.push(buildOutboundEvent({
      id: t.id_str,
      createdAt: tweetTime(t),
      replyToId: t.in_reply_to_status_id_str, // 回的是哪条帖子；等于 conversation_id 就是直接评论根帖
      toUserId: t.in_reply_to_user_id_str,
      rootUser,
      rootScreen,
      conversationId: conv,
      rawText: t.full_text ?? t.text,
    }, me));
  }

  return { events, newestId, newestTs, oldestId, oldestTs, bottomCursor };
}

/**
 * 解析本人个人主页「帖子」栏（UserTweets）响应，提取最新一条本人原创/引用主帖时间（毫秒）。
 * 自动跳过置顶（TimelinePinEntry）、纯转推、回复评论与他人帖子，供排期补漏校准 lastPostAt。
 * @returns {{ newestTs: number|null, count: number }}
 */
export function parseMyLatestPost(body, me) {
  let instructions = null;
  walk(body?.data, (n) => {
    if (!instructions && Array.isArray(n.instructions)) instructions = n.instructions;
  });
  if (!instructions) {
    const err = body?.errors?.[0]?.message;
    throw new ParseError(err ? `X 返回错误：${String(err).slice(0, 200)}` : '返回里找不到主页帖子时间线（instructions）');
  }
  let newestTs = null;
  let count = 0;
  for (const ins of instructions) {
    if ((ins?.type || ins?.__typename) === 'TimelinePinEntry') continue;
    for (const entry of ins?.entries || []) {
      let cursorEntry = false;
      walk(entry, (n) => { if (n?.cursorType || n?.cursor_type) cursorEntry = true; });
      const entryId = entry?.entryId || entry?.entry_id || '';
      if (/^cursor-/.test(entryId) || cursorEntry) continue;
      const found = [];
      collectTweets(entry, found, { unavailable: 0 });
      for (const t of found) {
        if (!isAuthorOf(me, t.user_id_str, t.screen)) continue;
        if (t.is_retweet || t.retweeted_status_result?.result || t.retweeted_status_id_str) continue;
        if (t.in_reply_to_status_id_str) continue;
        const ts = tweetTime(t);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        count++;
        if (newestTs === null || ts > newestTs) newestTs = ts;
      }
    }
  }
  return { newestTs, count };
}

// ---------- 已排期帖子列表（GraphQL：FetchScheduledTweets） ----------
// 【待实测】按 X 网页版 FetchScheduledTweets 常见结构解析：data.viewer.scheduled_tweet_list（或 data 下任意 scheduled_tweet_list 数组），
// 每项含 rest_id / id、scheduling_info.execute_at（秒或毫秒时间戳）、tweet_create_request.status。结构对不上就抛 ParseError。

const schedSnippet = (raw) => (typeof raw === 'string' ? [...raw.replace(/\s+/g, ' ').trim()].slice(0, 60).join('') : '');

/**
 * 解析已排期帖子列表。
 * @returns {Array<{ id: string, executeAt: number, text: string }>} 按执行时间升序
 */
export function parseScheduledTweets(body) {
  if (Array.isArray(body?.errors) && body.errors.length && !body?.data) {
    throw new ParseError(`X 返回错误：${String(body.errors[0]?.message || '未知错误').slice(0, 200)}`);
  }
  let list = null;
  walk(body?.data, (n) => {
    if (!list && Array.isArray(n.scheduled_tweet_list)) list = n.scheduled_tweet_list;
  });
  if (!list) {
    const err = body?.errors?.[0]?.message;
    throw new ParseError(err ? `X 返回错误：${String(err).slice(0, 200)}` : '返回里找不到已排期列表（scheduled_tweet_list）');
  }
  const items = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const rawTs = Number(raw.scheduling_info?.execute_at ?? raw.execute_at);
    if (!Number.isFinite(rawTs) || rawTs <= 0) continue;
    const executeAt = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    const id = String(raw.rest_id ?? raw.id ?? executeAt);
    const text = schedSnippet(raw.tweet_create_request?.status ?? raw.status ?? raw.text ?? '');
    items.push({ id, executeAt, text });
  }
  if (list.length && !items.length) {
    throw new ParseError('已排期列表不为空，但解析不出排期时间（execute_at）');
  }
  items.sort((a, b) => a.executeAt - b.executeAt);
  return items;
}

function safeJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** 提取脱敏字段骨架路径（仅保留键名，绝不输出任何正文或用户数据），用于旁听诊断核对。 */
function shapeKeys(obj, maxDepth = 3, maxKeys = 24) {
  if (!obj || typeof obj !== 'object') return [];
  const out = [];
  const visit = (node, prefix, depth) => {
    if (!node || typeof node !== 'object' || depth > maxDepth || out.length >= maxKeys) return;
    if (Array.isArray(node)) {
      if (node.length && node[0] && typeof node[0] === 'object') visit(node[0], `${prefix}[]`, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (out.length >= maxKeys) break;
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v) && depth < maxDepth) {
        visit(v, path, depth + 1);
      } else {
        out.push(path);
      }
    }
  };
  visit(obj, '', 0);
  return out;
}

const normalizeExecTs = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
};

/** 判断 GraphQL data 是否包含有效非空结果（排除 { create_scheduled_tweet: null } 等失败骨架）。 */
function hasValidDataPayload(data) {
  if (!data || typeof data !== 'object') return false;
  return Object.values(data).some((v) => v !== null && v !== undefined && v !== false);
}

/** 解析 CreateScheduledTweet / scheduleTweetCreateMutation / scheduleTweetUpdateMutation 旁听请求体与响应体，返回排期条目与脱敏结构诊断。 */
export function parseScheduledCreate(reqRaw, resRaw) {
  const req = safeJson(reqRaw);
  const res = safeJson(resRaw);
  const diag = { reqKeys: shapeKeys(req), resKeys: shapeKeys(res) };
  if (Array.isArray(res?.errors) && res.errors.length && !hasValidDataPayload(res?.data)) {
    return { item: null, reason: 'api_error', diag };
  }
  let executeAt = normalizeExecTs(req?.variables?.execute_at ?? req?.execute_at);
  let text = schedSnippet(req?.variables?.post_tweet_request?.status ?? req?.variables?.post_tweet_request?.text ?? req?.variables?.status ?? '');
  let id = req?.variables?.scheduled_tweet_id != null && String(req.variables.scheduled_tweet_id).trim()
    ? String(req.variables.scheduled_tweet_id).trim()
    : null;
  walk(res?.data, (n) => {
    if (!id && typeof n.rest_id === 'string' && n.rest_id) id = n.rest_id;
    if (!id && typeof n.scheduled_tweet_id === 'string' && n.scheduled_tweet_id) id = n.scheduled_tweet_id;
    if (!id && typeof n.id === 'string' && n.id) id = n.id;
    if (!executeAt) executeAt = normalizeExecTs(n.scheduling_info?.execute_at ?? n.execute_at);
    if (!text) text = schedSnippet(n.tweet_create_request?.status ?? n.post_tweet_request?.status ?? n.post_tweet_request?.text ?? n.status ?? '');
  });
  if (!executeAt) {
    walk(req, (n) => {
      if (!executeAt) executeAt = normalizeExecTs(n.execute_at);
      if (!text) text = schedSnippet(n.post_tweet_request?.status ?? n.post_tweet_request?.text ?? n.tweet_create_request?.status ?? n.status ?? '');
    });
  }
  if (!executeAt) return { item: null, reason: 'missing_execute_at', diag };
  return { item: { id: String(id ?? executeAt), executeAt, text }, reason: null, diag };
}

/** 解析 DeleteScheduledTweet 旁听请求体与响应体，返回被删排期 ID 与脱敏结构诊断。 */
export function parseScheduledDelete(reqRaw, resRaw) {
  const req = safeJson(reqRaw);
  const res = safeJson(resRaw);
  const diag = { reqKeys: shapeKeys(req), resKeys: shapeKeys(res) };
  if (Array.isArray(res?.errors) && res.errors.length && !hasValidDataPayload(res?.data)) {
    return { id: null, reason: 'api_error', diag };
  }
  let id = req?.variables?.scheduled_tweet_id ?? req?.variables?.id ?? req?.variables?.rest_id ?? null;
  if (!id) {
    walk(req, (n) => {
      if (!id && (typeof n.scheduled_tweet_id === 'string' || typeof n.scheduled_tweet_id === 'number')) {
        id = String(n.scheduled_tweet_id);
      }
    });
  }
  if (!id) {
    walk(res?.data, (n) => {
      if (!id && typeof n.scheduled_tweet_id === 'string' && n.scheduled_tweet_id) id = n.scheduled_tweet_id;
      if (!id && typeof n.rest_id === 'string' && n.rest_id) id = n.rest_id;
    });
  }
  const cleanId = id != null && String(id).trim() ? String(id).trim() : null;
  return { id: cleanId, reason: cleanId ? null : 'missing_id', diag };
}
