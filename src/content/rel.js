// 关系、帖子归属与原文缓存：接收 tap.js 转来的 X 接口返回，从里面挑出三样东西，只放在这个页面的内存里，不落盘：
//   ① 每个用户和我的关注关系（我是否关注他、他是否关注我）
//   ② 每条帖子的作者、所在对话的根帖、回复的是哪条 / 回复给谁
//   ③ 每条帖子的完整原文（含折叠长文 note_tweet、展开后的外链与媒体直链），供分享菜单「复制原文」零请求使用
// content.js 给用户名旁加关系小标（互 / 粉）、通知列表加帖子归属小标（M）或复制原文时来这里查。
// 字段名是按 X 网页版的返回结构假设的；对不上时只是查不到、不显示，不会报错。
const XIRRel = (() => {
  const decodeHtml = (s) => String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

  /** 从单条媒体对象选出最具体的直链：视频/动图优先最高码率 mp4，图片取 media_url_https，兜底 expanded_url。 */
  function mediaUrlOf(m) {
    if (!m || typeof m !== 'object') return null;
    if (m.type === 'video' || m.type === 'animated_gif') {
      const variants = Array.isArray(m.video_info?.variants) ? m.video_info.variants : [];
      const mp4s = variants.filter((v) => v && typeof v.url === 'string' && (!v.content_type || v.content_type === 'video/mp4'));
      if (mp4s.length) {
        mp4s.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
        return mp4s[0].url;
      }
    }
    return (typeof m.media_url_https === 'string' && m.media_url_https)
      || (typeof m.expanded_url === 'string' && m.expanded_url)
      || null;
  }

  /**
   * 从一条 GraphQL/REST 帖子对象构造可直接复制的完整原文：
   * - 优先取 note_tweet 全文（折叠长文无需展开），其次取 legacy.full_text 并按码点跳过回复隐藏前缀；
   * - 将外链与引用短链替换为 expanded_url；
   * - 将媒体短链（或长文附带媒体）转为具体媒体直链，多条按行排列。
   * @returns {{ text: string, isNote: boolean } | null}
   */
  function formatTweetText(o, t) {
    if ((!o || typeof o !== 'object') && (!t || typeof t !== 'object')) return null;
    const legacy = t && typeof t === 'object' ? t : {};
    const details = o?.details && typeof o.details === 'object' ? o.details : null;
    const article = o?.article?.article_results?.result || null;
    const articleBlocks = Array.isArray(article?.content_state?.blocks) ? article.content_state.blocks : null;
    if (articleBlocks?.length) {
      const parts = [];
      if (typeof article.title === 'string' && article.title.trim()) parts.push(article.title.trim());
      for (const b of articleBlocks) {
        if (typeof b?.text === 'string' && b.text.trim()) parts.push(b.text);
      }
      if (parts.length) return { text: decodeHtml(parts.join('\n\n')).trim(), isNote: true };
    }

    const note = o?.note_tweet?.note_tweet_results?.result || o?.note_tweet_results?.result || null;
    const isNote = typeof note?.text === 'string' && note.text.length > 0;
    let raw = isNote
      ? note.text
      : (typeof details?.full_text === 'string' ? details.full_text
        : typeof legacy.full_text === 'string' ? legacy.full_text
        : typeof legacy.text === 'string' ? legacy.text : '');
    const displayRange = Array.isArray(details?.display_text_range) ? details.display_text_range
      : Array.isArray(legacy.display_text_range) ? legacy.display_text_range : null;
    if (!isNote && raw && displayRange && Number.isInteger(displayRange[0]) && displayRange[0] > 0) {
      raw = Array.from(raw).slice(displayRange[0]).join('');
    }
    let text = decodeHtml(raw);

    // 外链与引用帖短链展开（在 HTML 解码后替换，避免误改 URL 查询参数）
    const urlMap = new Map();
    const collectUrls = (list) => {
      if (!Array.isArray(list)) return;
      for (const u of list) {
        if (typeof u?.url === 'string' && u.url && typeof u?.expanded_url === 'string' && u.expanded_url) {
          urlMap.set(u.url, u.expanded_url);
        }
      }
    };
    collectUrls(o?.url_entities);
    collectUrls(legacy.entities?.urls);
    collectUrls(note?.entity_set?.urls);
    const qp = o?.quoted_status_permalink || legacy.quoted_status_permalink;
    if (typeof qp?.url === 'string' && qp.url && typeof qp?.expanded === 'string' && qp.expanded) {
      urlMap.set(qp.url, qp.expanded);
    }
    for (const [shortUrl, expanded] of urlMap) {
      if (text.includes(shortUrl)) text = text.split(shortUrl).join(expanded);
    }

    // 媒体短链替换为具体直链；长文 note_tweet 不含尾部媒体短链时追加在末尾
    const mediaList = Array.isArray(o?.media_entities2) && o.media_entities2.length
      ? o.media_entities2
      : Array.isArray(legacy.extended_entities?.media) && legacy.extended_entities.media.length
        ? legacy.extended_entities.media
        : Array.isArray(legacy.entities?.media) ? legacy.entities.media : [];
    const byShort = new Map();
    const extraMedia = [];
    const pushUnique = (arr, val) => {
      if (val && !arr.includes(val)) arr.push(val);
    };
    for (const m of mediaList) {
      const target = mediaUrlOf(m);
      if (!target) continue;
      if (typeof m.url === 'string' && m.url) {
        if (!byShort.has(m.url)) byShort.set(m.url, []);
        pushUnique(byShort.get(m.url), target);
      } else {
        pushUnique(extraMedia, target);
      }
    }
    for (const [shortUrl, urls] of byShort) {
      if (text.includes(shortUrl)) {
        const replacement = urls.join('\n');
        const idx = text.indexOf(shortUrl);
        const before = text.slice(0, idx).replace(/[ \t]+$/, '');
        const after = text.slice(idx + shortUrl.length).replace(/^[ \t]+/, '');
        const joinBefore = before && !before.endsWith('\n') ? '\n' : '';
        const joinAfter = after && !after.startsWith('\n') ? '\n' : '';
        text = `${before}${joinBefore}${replacement}${joinAfter}${after}`;
      } else {
        for (const u of urls) pushUnique(extraMedia, u);
      }
    }
    if (extraMedia.length) {
      const missing = extraMedia.filter((u) => !text.includes(u));
      if (missing.length) {
        const trimmed = text.trimEnd();
        text = trimmed ? `${trimmed}\n${missing.join('\n')}` : missing.join('\n');
      }
    }

    text = text.trim();
    return text ? { text, isNote } : null;
  }

  // 跳过与关系/帖子/原文/指标完全无关的巨型子树，降低全树 DFS 开销
  const SKIP_KEYS = new Set([
    'clientEventInfo', 'client_event_info', 'ext_media_color', 'birdwatch_pivot', 'richtext',
    'card', 'unified_card', 'promotedMetadata', 'feedbackInfo',
    'quick_promote_eligibility', 'edit_control', 'professional', 'affiliates_highlighted_label',
  ]);

  /**
   * 从一份接口返回里挑出用户关系和帖子。
   * @param {object} body
   * @param {{ needRel?: boolean, needText?: boolean, needMetrics?: boolean }} [opts]
   * @returns {{ users: Array<{id, handle, following, followedBy}>, tweets: Array<{id, uid, conv, rtoStatus, rtoUser, text, isNote}> }}
   */
  function extract(body, opts = null) {
    const needRel = opts ? opts.needRel !== false : true;
    const needText = opts ? opts.needText !== false : true;
    const needMetrics = opts ? opts.needMetrics !== false : true;
    const users = [];
    const profiles = [];
    const userMeta = [];
    const tweets = [];
    const seenLegacy = new WeakSet();
    const stack = [body];
    while (stack.length) {
      const o = stack.pop();
      if (!o || typeof o !== 'object') continue;
      if (Array.isArray(o)) {
        for (let i = 0; i < o.length; i++) {
          const x = o[i];
          if (x && typeof x === 'object') stack.push(x);
        }
        continue;
      }
      // 用户：新结构是 { rest_id, core: { screen_name }, relationship_perspectives: { following, followed_by } }，
      // 旧结构把 screen_name、following、followed_by 都放在 legacy（或 REST 接口的用户对象本身）里
      const lg = o.legacy && typeof o.legacy === 'object' ? o.legacy : null;
      const handle = o.core?.screen_name || lg?.screen_name || (typeof o.id_str === 'string' && typeof o.screen_name === 'string' ? o.screen_name : null);
      const uid = typeof o.rest_id === 'string' ? o.rest_id : o.id_str;
      if (handle && typeof handle === 'string' && uid && !o.conversation_id_str && !lg?.conversation_id_str) {
        const lower = handle.toLowerCase();
        const name = o.core?.name || lg?.name || o.name || handle;
        const rawFollowers = needMetrics ? (o.relationship_counts?.followers ?? lg?.followers_count ?? o.followers_count) : null;
        const followers = rawFollowers != null && rawFollowers !== '' && Number.isFinite(Number(rawFollowers)) && Number(rawFollowers) >= 0 ? Math.floor(Number(rawFollowers)) : null;
        profiles.push({ id: uid, handle: lower, rawHandle: handle, name: typeof name === 'string' ? name : handle, followers });
        // 关系字段只在为真时出现的情况也有，但 null/undefined 属于未知，必须至少有一个明确的布尔值才算已知
        const relSrc = [o.relationship_perspectives, lg, o].find((s) => s && typeof s === 'object' && (typeof s.following === 'boolean' || typeof s.followed_by === 'boolean'));
        const relObj = relSrc ? { following: relSrc.following === true, followedBy: relSrc.followed_by === true } : null;
        if (needRel && relObj) {
          users.push({ id: uid, handle: lower, ...relObj });
        }
        const blue = typeof o.verification?.is_blue_verified === 'boolean'
          ? o.verification.is_blue_verified
          : typeof o.is_blue_verified === 'boolean'
            ? o.is_blue_verified
            : (typeof lg?.is_blue_verified === 'boolean' ? lg.is_blue_verified : null);
        if (blue !== null || relObj) {
          userMeta.push({
            id: uid,
            ...(blue !== null ? { blue } : {}),
            ...(relObj ? { rel: relOf(relObj) } : {}),
          });
        }
      }
      // 帖子：GraphQL 是 { rest_id, details?, legacy: { conversation_id_str, ... } }，REST 是帖子对象本身；
      // GraphQL 外层已合入 legacy 后标记 seenLegacy，避免再次把内层 legacy 当独立帖子重提、丢失外层 note_tweet/quoted_status_permalink
      const isNewGraphqlTweet = typeof o.rest_id === 'string' && !seenLegacy.has(o) && Boolean(o.details || o.reply_to_results || o.counts);
      const t = lg?.conversation_id_str
        ? lg
        : isNewGraphqlTweet
          ? (lg || {})
          : (!seenLegacy.has(o) && typeof o.conversation_id_str === 'string' ? o : null);
      const tid = t && (t === o ? t.id_str : (o.rest_id || t.id_str));
      if (t && tid) {
        if (lg && t === lg) seenLegacy.add(lg);
        const authorUser = o.core?.user_results?.result || o.core?.user_result?.result || null;
        const formatted = needText ? formatTweetText(o, t) : null;
        let views = null;
        let createdAt = null;
        let followers = null;
        let counts = null;
        if (needMetrics) {
          const rawViews = o.views?.count ?? t.views?.count;
          views = rawViews != null && /^\d+$/.test(String(rawViews)) ? Number(rawViews) : null;
          const rawMs = o.details?.created_at_ms;
          const parsedTs = typeof rawMs === 'number' && Number.isFinite(rawMs)
            ? rawMs
            : (typeof t.created_at === 'string' ? Date.parse(t.created_at) : NaN);
          createdAt = Number.isFinite(parsedTs) ? parsedTs : null;
          const rawAuthorFollowers = authorUser?.relationship_counts?.followers ?? authorUser?.legacy?.followers_count;
          followers = rawAuthorFollowers != null && rawAuthorFollowers !== '' && Number.isFinite(Number(rawAuthorFollowers)) && Number(rawAuthorFollowers) >= 0 ? Math.floor(Number(rawAuthorFollowers)) : null;
          const rawFav = o.counts?.favorite_count ?? t.favorite_count;
          const rawRt = o.counts?.retweet_count ?? t.retweet_count;
          const rawReply = o.counts?.reply_count ?? t.reply_count;
          const rawQuote = o.counts?.quote_count ?? t.quote_count;
          const numOrNull = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
          if (rawFav != null || rawRt != null || rawReply != null || rawQuote != null) {
            counts = {
              favorite_count: numOrNull(rawFav),
              retweet_count: numOrNull(rawRt),
              reply_count: numOrNull(rawReply),
              quote_count: numOrNull(rawQuote),
            };
          }
        }
        tweets.push({
          id: tid,
          uid: t.user_id_str || authorUser?.rest_id || null,
          conv: t.conversation_id_str || o.conversation_id_str || null,
          rtoStatus: o.reply_to_results?.rest_id || o.reply_to_results?.result?.rest_id || o.reply_to_results?.result?.tweet?.rest_id || t.in_reply_to_status_id_str || null,
          rtoUser: o.reply_to_user_results?.rest_id || o.reply_to_user_results?.result?.rest_id || t.in_reply_to_user_id_str || null,
          text: formatted?.text || null,
          isNote: Boolean(formatted?.isNote),
          views,
          createdAt,
          followers,
          ...(counts ? { counts } : {}),
          isRetweet: Boolean(o.retweeted_status_result?.result || o.retweeted_tweet_results?.result || o.retweeted_tweet_results?.rest_id || t.retweeted_status_result?.result || t.retweeted_status_id_str),
        });
      }
      for (const k in o) {
        if (SKIP_KEYS.has(k)) continue;
        const v = o[k];
        if (v && typeof v === 'object') stack.push(v);
      }
    }
    return { users, profiles, userMeta, tweets };
  }

  /** 关系归成一个词：mutual 互关 / fan 他关注我 / following 我关注他 / none 互不关注 */
  const relOf = (u) => (u.following && u.followedBy ? 'mutual' : u.followedBy ? 'fan' : u.following ? 'following' : 'none');

  /**
   * 通知列表里一条回复是在谁的帖子下：'me' 我的 / 'him' 回复者自己的 / 'other' 别人的 / null 看不出来。
   * - 直接回复我：根帖归属已知时返回 'me' / 'him' / 'other'；
   * - 非直接回复我（如我帖子下的二、三级评论）：只要能证明根帖是我的就返回 'me'，其余返回 null。
   * 只用页面旁听内存能直接确定的情况；确定不了的由 content.js 再去问后台的本地数据。
   */
  function placeOf(id, myId, tweets, convOwners) {
    const t = tweets.get(id);
    if (!t || !myId || !t.rtoStatus) return null;
    if (t.rtoUser === myId && t.conv === t.rtoStatus) return 'me'; // 直接回复的就是根帖，而回复对象是我
    const root = tweets.get(t.conv);
    let rootUid = convOwners?.get(t.conv) || (root && !root.rtoStatus ? root.uid : null) || null;
    if (!rootUid && !convOwners) {
      for (const x of tweets.values()) {
        if (x.conv === t.conv && x.rtoStatus === t.conv && x.rtoUser) {
          rootUid = x.rtoUser;
          break;
        }
      }
    }
    if (!rootUid) return null;
    if (t.rtoUser !== myId) return rootUid === myId ? 'me' : null;
    return rootUid === myId ? 'me' : rootUid === t.uid ? 'him' : 'other';
  }

  const rel = new Map(); // 小写 handle -> 'mutual' | 'fan' | 'following' | 'none'
  const usersByHandle = new Map(); // 小写 handle -> { id, handle, rawHandle, name }
  const usersById = new Map(); // 数字 userId -> { id, handle, rawHandle, name }
  const userByHandle = (handle) => (handle ? usersByHandle.get(String(handle).toLowerCase()) || null : null);
  const userById = (id) => (id ? usersById.get(String(id)) || null : null);
  const tweets = new Map(); // 帖子 ID -> { uid, conv, rtoStatus, rtoUser }
  const convOwners = new Map(); // 对话根帖 ID -> 根帖作者数字 ID（由根帖本身或一级回复直接推断，O(1) 查询）
  const tweetTexts = new Map(); // 帖子 ID -> { text, isNote }
  const tweetText = (id) => (id ? tweetTexts.get(String(id))?.text || null : null);
  const tweetMetrics = new Map(); // 帖子 ID -> { id, uid, views, createdAt, followers, isReply, isRetweet }
  const tweetMetric = (id) => {
    if (!id) return null;
    const m = tweetMetrics.get(String(id));
    if (!m) return null;
    const followers = m.followers ?? (m.uid ? usersById.get(m.uid)?.followers ?? null : null);
    return { ...m, followers };
  };
  // 按当前账号 snap:<account>.show 门控提取项，关闭某功能时跳过无用计算与内存填充（默认首屏加载前全开，snap 加载后按实际开关裁剪）
  let collectFlags = { needRel: true, needText: true, needMetrics: true };
  const applyShowFlags = (show) => {
    if (!show || typeof show !== 'object') {
      collectFlags = { needRel: true, needText: true, needMetrics: true };
      return;
    }
    collectFlags = {
      needRel: show.rel !== false,
      needText: show.shareCopy !== false,
      needMetrics: show.velocity === true || show.views === true,
    };
    if (!collectFlags.needRel) rel.clear();
    if (!collectFlags.needText) tweetTexts.clear();
    if (!collectFlags.needMetrics) tweetMetrics.clear();
  };
  // notificationsTaps / repliesTaps / postsTaps：content.js 就绪之前来的先短缓冲，就绪后由对应回调接手
  const dataListeners = new Set();
  const api = {
    extract, formatTweetText, relOf, placeOf, rel, usersByHandle, usersById, userByHandle, userById, tweets, convOwners, tweetTexts, tweetText, tweetMetrics, tweetMetric,
    notificationsTaps: [], repliesTaps: [], postsTaps: [], scheduledTaps: [],
    onNotificationsTap: null, onRepliesTap: null, onPostsTap: null,
    onChange: null, onDataChange: (fn) => dataListeners.add(fn), onUserMeta: null, onCreateTweetTap: null, onScheduledTap: null, onPostEvent: null,
  };

  // 页面开久了会越攒越多，超了就把最早的一批丢掉
  const trim = (map, max) => {
    if (map.size <= max) return;
    let n = map.size - Math.floor(max * 0.75);
    for (const k of map.keys()) {
      if (n-- <= 0) break;
      map.delete(k);
    }
  };

  function take(text) {
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return;
    }
    const got = extract(body, collectFlags);
    let changed = false;
    for (const p of got.profiles) {
      const prev = usersById.get(p.id);
      const merged = {
        id: p.id,
        handle: p.handle,
        rawHandle: p.rawHandle,
        name: p.name || prev?.name || p.rawHandle,
        followers: p.followers ?? prev?.followers ?? null,
      };
      if (!prev || prev.handle !== merged.handle || prev.name !== merged.name || prev.followers !== merged.followers) changed = true;
      usersByHandle.set(merged.handle, merged);
      usersById.set(merged.id, merged);
    }
    for (const u of got.users) {
      const r = relOf(u);
      if (rel.get(u.handle) !== r) changed = true;
      rel.set(u.handle, r);
    }
    for (const t of got.tweets) {
      const prevTweet = tweets.get(t.id);
      const nextTweet = {
        id: t.id,
        uid: t.uid || prevTweet?.uid || null,
        conv: t.conv || prevTweet?.conv || null,
        rtoStatus: t.rtoStatus || prevTweet?.rtoStatus || null,
        rtoUser: t.rtoUser || prevTweet?.rtoUser || null,
      };
      if (!prevTweet || prevTweet.uid !== nextTweet.uid || prevTweet.conv !== nextTweet.conv ||
          prevTweet.rtoStatus !== nextTweet.rtoStatus || prevTweet.rtoUser !== nextTweet.rtoUser) {
        changed = true;
      }
      tweets.set(t.id, nextTweet);
      const owner = nextTweet.id === nextTweet.conv && !nextTweet.rtoStatus
        ? nextTweet.uid
        : nextTweet.conv && nextTweet.conv === nextTweet.rtoStatus ? nextTweet.rtoUser : null;
      if (owner && convOwners.get(nextTweet.conv) !== owner) {
        convOwners.set(nextTweet.conv, owner);
        changed = true;
      }
      if (t.text) {
        const prev = tweetTexts.get(t.id);
        if (!prev || !prev.isNote || t.isNote) {
          tweetTexts.set(t.id, { text: t.text, isNote: Boolean(t.isNote) });
        }
      }
      if (t.views !== null || t.createdAt !== null || t.followers !== null) {
        const prev = tweetMetrics.get(t.id);
        const nextMetric = {
          id: t.id,
          uid: t.uid || prev?.uid || null,
          views: t.views ?? prev?.views ?? null,
          createdAt: t.createdAt ?? prev?.createdAt ?? null,
          followers: t.followers ?? prev?.followers ?? null,
          isReply: Boolean(nextTweet.rtoStatus || prev?.isReply),
          isRetweet: Boolean(t.isRetweet || prev?.isRetweet),
        };
        if (!prev || prev.views !== nextMetric.views || prev.followers !== nextMetric.followers) changed = true;
        tweetMetrics.set(t.id, nextMetric);
      }
    }
    trim(rel, 8000);
    trim(usersByHandle, 8000);
    trim(usersById, 8000);
    trim(tweets, 8000);
    trim(convOwners, 8000);
    trim(tweetTexts, 2000);
    trim(tweetMetrics, 4000);
    if (got.userMeta.length) {
      try { api.onUserMeta?.(got.userMeta); } catch {}
    }
    if (changed) {
      api.onChange?.();
      for (const fn of dataListeners) {
        try { fn(); } catch {}
      }
    }
  }

  // 开关与登录会话共同决定本页是否工作。切换时清掉上一账号留在页面里的信息。
  const BOOT_INIT = 'ui:ch:i';
  const BOOT_READY = 'ui:ch:r';
  const randCh = () => {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return '_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return '_' + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
  };
  const toMain = randCh();
  const toIso = randCh();
  let lastSessionMsg = null;
  const pushSession = (payload) => {
    lastSessionMsg = payload;
    if (typeof document === 'undefined' || !document.dispatchEvent) return;
    try {
      document.dispatchEvent(new CustomEvent(toMain, { detail: JSON.stringify({ t: 's', s: payload }) }));
    } catch {
      // 忽略
    }
  };
  const sendBoot = () => {
    if (typeof document === 'undefined' || !document.dispatchEvent) return;
    try {
      document.dispatchEvent(new CustomEvent(BOOT_INIT, { detail: JSON.stringify({ a: toMain, b: toIso }) }));
    } catch {
      // 忽略
    }
  };

  /** 读取当前登录的 X 数字用户 ID（仅读本页 twid cookie 用于多账号隔离，不发任何网络请求）。 */
  function sessionUserId() {
    if (typeof document === 'undefined') return null;
    const raw = (document.cookie || '').match(/(?:^|;\s*)twid=([^;]*)/)?.[1];
    try { return raw && decodeURIComponent(raw).match(/u=(\d+)/)?.[1] || null; }
    catch { return null; }
  }

  let accounts = {};
  let session = null;
  const listeners = new Set();
  let lastHydrateReqAt = 0;
  const HYDRATE_ID_TTL_MS = 8_000;
  const hydratedAttemptAt = new Map(); // 推文 ID -> 最近一次请求水合时间戳（短 TTL 负缓存，避免缺记录推文滚动时反复扫描 Relay Store）
  const requestHydrate = (ids = null, opts = null) => {
    if (!session || typeof document === 'undefined' || !document.dispatchEvent) return;
    const now = Date.now();
    const force = opts?.force === true;
    if (Array.isArray(ids)) {
      const cleanIds = [...new Set(ids.filter((id) => typeof id === 'string' && /^\d{1,24}$/.test(id)))].slice(0, 100);
      const freshIds = force
        ? cleanIds
        : cleanIds.filter((id) => now - (hydratedAttemptAt.get(id) || 0) >= HYDRATE_ID_TTL_MS);
      if (!freshIds.length) return;
      for (const id of freshIds) hydratedAttemptAt.set(id, now);
      trim(hydratedAttemptAt, 2000);
      try {
        document.dispatchEvent(new CustomEvent(toMain, {
          detail: JSON.stringify({ t: 'h', ids: freshIds }),
        }));
      } catch {
        // 忽略
      }
      return;
    }
    if (!force && now - lastHydrateReqAt < 1500) return;
    lastHydrateReqAt = now;
    try {
      document.dispatchEvent(new CustomEvent(toMain, {
        detail: JSON.stringify({ t: 'h' }),
      }));
    } catch {
      // 忽略
    }
  };
  api.requestHydrate = requestHydrate;
  api.sessionUserId = sessionUserId;
  api.onSession = (fn) => listeners.add(fn);
  api.session = () => {
    const userId = sessionUserId();
    const matches = userId ? Object.entries(accounts).filter(([, a]) => a.enabled && a.userId === userId) : [];
    const [account, entry] = matches.length === 1 ? matches[0] : [];
    if (session?.account === account && session?.activation === entry?.activation) return session;
    session = account ? { account, userId, activation: entry.activation, handle: entry.handle } : null;
    rel.clear();
    usersByHandle.clear();
    usersById.clear();
    tweets.clear();
    convOwners.clear();
    tweetTexts.clear();
    tweetMetrics.clear();
    hydratedAttemptAt.clear();
    lastHydrateReqAt = 0;
    api.notificationsTaps.length = 0;
    api.repliesTaps.length = 0;
    api.postsTaps.length = 0;
    api.scheduledTaps.length = 0;
    if (session && typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      const snapKey = `snap:${session.account}`;
      Promise.resolve().then(() => chrome.storage.local.get(snapKey)).then((stored) => {
        if (api.session() === session) applyShowFlags(stored?.[snapKey]?.show);
      }).catch(() => {});
    } else {
      applyShowFlags(null);
    }
    pushSession(session && { userId, activation: session.activation });
    for (const fn of listeners) fn(session);
    return session;
  };

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.addEventListener && typeof chrome !== 'undefined') {
    let readyArmed = true;
    const onReady = () => {
      disarmReady();
      sendBoot();
      pushSession(lastSessionMsg);
    };
    const disarmReady = () => {
      if (!readyArmed) return;
      readyArmed = false;
      document.removeEventListener(BOOT_READY, onReady);
    };
    document.addEventListener(toIso, (e) => {
      if (typeof e?.detail !== 'string') return;
      const raw = e.detail;
      const nl = raw.indexOf('\n');
      let data;
      let tapText = null;
      try {
        if (nl >= 0) {
          data = JSON.parse(raw.slice(0, nl));
          tapText = raw.slice(nl + 1);
        } else {
          data = JSON.parse(raw);
          if (typeof data?.tap === 'string') tapText = data.tap;
        }
      } catch { return; }
      if (data?.ack === 1) {
        disarmReady();
        return;
      }
      if (!data?.s) return;
      const current = api.session();
      if (!current || data.s.userId !== current.userId || data.s.activation !== current.activation) return;
      if (data.pe && typeof data.pe.op === 'string') {
        api.onPostEvent?.(data.pe);
      }
      if (typeof tapText !== 'string') return;
      if (data.ev && tapText.length < 8_000_000) {
        const item = { ...data.ev, text: tapText };
        if (api.onNotificationsTap) api.onNotificationsTap(item);
        else {
          api.notificationsTaps.push(item);
          if (api.notificationsTaps.length > 4) api.notificationsTaps.shift();
        }
      }
      if (data.rv && tapText.length < 8_000_000) {
        const item = { ...data.rv, text: tapText };
        if (api.onRepliesTap) api.onRepliesTap(item);
        else {
          api.repliesTaps.push(item);
          if (api.repliesTaps.length > 4) api.repliesTaps.shift();
        }
      }
      if (data.pv && tapText.length < 8_000_000) {
        const item = { ...data.pv, text: tapText };
        if (api.onPostsTap) api.onPostsTap(item);
        else {
          api.postsTaps.push(item);
          if (api.postsTaps.length > 4) api.postsTaps.shift();
        }
      }
      if (data.top === 'FetchScheduledTweets' || data.top === 'scheduledPostsQuery' || data.top === 'composeOpeningsScheduledListQuery') {
        try {
          if (api.onScheduledTap) api.onScheduledTap(tapText);
          else {
            api.scheduledTaps.push(tapText);
            if (api.scheduledTaps.length > 4) api.scheduledTaps.shift();
          }
        } catch {
          // 忽略
        }
      }
      if (data.top === 'CreateTweet' || data.top === 'CreateNoteTweet' || data.top === 'createTweetNoteTweetMutation') {
        try {
          api.onCreateTweetTap?.(tapText);
        } catch {
          // 忽略
        }
      }
      try {
        take(tapText);
      } catch {
        // 结构对不上就当没看到
      }
    });
    document.addEventListener(BOOT_READY, onReady);
    sendBoot();

    let registryChanged = false;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.accounts) {
        registryChanged = true;
        accounts = changes.accounts.newValue || {};
        api.session();
      }
      if (session && changes[`snap:${session.account}`]) {
        applyShowFlags(changes[`snap:${session.account}`].newValue?.show);
      }
    });
    chrome.storage.local.get('accounts').then((stored) => {
      if (registryChanged) return;
      accounts = stored.accounts || {};
      api.session();
    }).catch(() => {});
    // 纯事件驱动感知切号（Chrome 120+ 原生支持 cookieStore，无需 setInterval 轮询）
    window.cookieStore?.addEventListener('change', () => api.session());
    window.addEventListener?.('focus', () => api.session());
    document.addEventListener?.('visibilitychange', () => {
      if (document.visibilityState === 'visible') api.session();
    });
  }

  return api;
})();
if (typeof globalThis !== 'undefined') globalThis.XIRRel = XIRRel;
