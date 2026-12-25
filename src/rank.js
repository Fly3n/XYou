// 统计层：纯函数，不依赖 X 的接口或页面结构。只统计回复。

export const DAY_MS = 86400000;
export const WINDOWS = [7, 15, 30, 60, 90]; // 榜单范围（天）：榜单、「我回 N」、时间线标签都按它
export const KEEP_DAYS = 90; // 本机数据保存多久，和最长的榜单范围一致；更早的每天自动清掉
export const WARN_DAYS = 80; // 最早的数据存满这么多天时，榜单上方提示「快到期了，先备份」
export const COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'gray']; // 色值在 content/badge.css
export const LIMITS = { topN: [10, 500], minCount: [1, 99], maxTiers: 4, scheduleStepMin: [15, 240], maxPriorityWindows: 8 }; // maxTiers：阈值档最多 4 个，加上兜底色共 5 种颜色；排期每档 15–240 分钟，重点窗口最多 8 段

/**
 * 榜单口径和标签颜色的默认值，用户可在弹窗「设置」里改，「恢复默认」回到这里（不含 windowDays）。
 * - topN / minCount：榜单和标签只有两个条件——窗口内至少回复 minCount 次，最多前 topN 名。
 * - tiers / baseColor：标签颜色按回复次数分档，不按名次（名次靠后的一大片往往都只有两三次，
 *   名次本身说明不了「值不值得回」）。达到某档的 min 就用那档的颜色，都没达到用 baseColor。
 */
export const DEFAULT_RULES = {
  windowDays: 7, // 榜单范围
  filterBlue: false, // 榜单筛选：仅看蓝 V 账号（持久化并同步作用于时间线小药丸）
  filterMutual: false, // 榜单筛选：互关（与粉丝取并集，与蓝 V 取交集）
  filterFan: false, // 榜单筛选：单向粉丝（他关注我、我未关注他）
  tapInEnabled: true, // 旁听收集 [别人回我]（默认开启，零主动请求）
  tapOutEnabled: true, // 旁听收集 [我回别人]（默认开启，零主动请求）
  topN: 100,
  minCount: 2,
  tiers: [
    { min: 20, color: 'red' },
    { min: 10, color: 'orange' },
    { min: 5, color: 'blue' },
  ],
  baseColor: 'gray',
  // 时间线上几种标签与辅助功能的独立开关
  showRank: true, // 小药丸（名次 · 他回我 · 我回他）
  showRel: true, // 关系：互 / 粉
  showPlace: true, // 通知列表里回复在我的帖子下的标 M
  showShareCopy: true, // 推文分享菜单里显示「复制原文」
  showAiTag: false, // 手动 AI 账号标记总开关（新账号默认关闭）
  aiHideHome: false, // 首页时间线（推荐流/关注流）隐藏已标 AI 账号
  aiHideNotifications: false, // 通知列表隐藏已标 AI 账号
  aiHideReplies: false, // 帖子评论区隐藏已标 AI 账号
  aiExcludeBoard: true, // 已标 AI 账号不计入回复榜（与名次小药丸）
  showViews: false, // 推文浏览量恢复显示总开关（新账号默认关闭）
  viewsFormat: 'zh', // 推文浏览量单位格式：'zh' 中文（1.7万） / 'en' 英文（17.4K）
  showVelocity: false, // 推文流速角标总开关（新账号默认关闭）
  showSchedule: false, // 发帖排期快捷档期总开关（新账号默认关闭，老账号保留原设置）
  scheduleStartHour: 7, // 排期每日起始小时（0–23，默认 07:00）
  scheduleEndHour: 24, // 排期每日结束小时（1–24，默认 24:00）
  scheduleStepMin: 30, // 排期每档间隔（分钟，默认 30）
  schedulePriorityWindows: [], // 排期重点时间窗口列表（[{ startMin, endMin }]，0–1440，起止相同为单节点）
  debugLog: false, // 调试日志开关（默认关闭；开启后保留 72 小时全链路日志）
};

const clampInt = (v, [lo, hi], fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const color = (c, fallback) => (COLORS.includes(c) ? c : fallback);

/** 把存储里或界面传来的设置整理成合法的规则：越界的夹回范围，档位按次数从高到低、去重、最多 maxTiers 个。 */
export function cleanRules(raw = {}) {
  const d = DEFAULT_RULES;
  const seen = new Set();
  const tiers = (Array.isArray(raw.tiers) ? raw.tiers : d.tiers)
    .map((t) => ({ min: clampInt(t?.min, [1, 9999], null), color: color(t?.color, 'gray') }))
    .filter((t) => t.min !== null && !seen.has(t.min) && seen.add(t.min))
    .sort((a, b) => b.min - a.min)
    .slice(0, LIMITS.maxTiers);
  return {
    windowDays: WINDOWS.includes(raw.windowDays) ? raw.windowDays : d.windowDays,
    filterBlue: raw.filterBlue === true,
    filterMutual: raw.filterMutual === true,
    filterFan: raw.filterFan === true,
    tapInEnabled: raw.tapInEnabled !== false,
    tapOutEnabled: raw.tapOutEnabled !== false,
    topN: clampInt(raw.topN, LIMITS.topN, d.topN),
    minCount: clampInt(raw.minCount, LIMITS.minCount, d.minCount),
    tiers,
    baseColor: color(raw.baseColor, d.baseColor),
    showRank: raw.showRank !== false,
    showRel: raw.showRel !== false,
    showPlace: raw.showPlace !== false,
    showShareCopy: raw.showShareCopy !== false,
    showAiTag: raw.showAiTag === true,
    aiHideHome: raw.aiHideHome === true,
    aiHideNotifications: raw.aiHideNotifications === true,
    aiHideReplies: raw.aiHideReplies === true,
    aiExcludeBoard: raw.aiExcludeBoard !== false,
    showViews: raw.showViews === true,
    viewsFormat: raw.viewsFormat === 'en' ? 'en' : 'zh',
    showVelocity: raw.showVelocity === true,
    showSchedule: raw.showSchedule === true,
    debugLog: raw.debugLog === true,
    ...cleanScheduleConfig(raw),
  };
}

function cleanSchedulePriorityWindows(raw) {
  if (!Array.isArray(raw)) return [];
  const parseMin = (v) => {
    if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(1440, Math.max(0, n)) : null;
  };
  const seen = new Set();
  const out = [];
  for (const w of raw) {
    if (!w || typeof w !== 'object') continue;
    const startMin = parseMin(w.startMin);
    const endRaw = parseMin(w.endMin);
    if (startMin === null || endRaw === null) continue;
    const endMin = endRaw >= startMin ? endRaw : startMin;
    const key = `${startMin}-${endMin}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ startMin, endMin });
  }
  out.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  return out.slice(0, LIMITS.maxPriorityWindows);
}

function cleanScheduleConfig(raw = {}) {
  const start = clampInt(raw.scheduleStartHour, [0, 23], DEFAULT_RULES.scheduleStartHour);
  const endRaw = clampInt(raw.scheduleEndHour, [1, 24], DEFAULT_RULES.scheduleEndHour);
  const end = endRaw > start ? endRaw : Math.min(24, start + 1);
  const rawStep = raw.scheduleStepMin;
  const step = rawStep !== '' && rawStep !== null && rawStep !== undefined
    ? clampInt(rawStep, LIMITS.scheduleStepMin, DEFAULT_RULES.scheduleStepMin)
    : DEFAULT_RULES.scheduleStepMin;
  return {
    scheduleStartHour: start,
    scheduleEndHour: end,
    scheduleStepMin: step,
    schedulePriorityWindows: cleanSchedulePriorityWindows(raw.schedulePriorityWindows),
  };
}

export const colorOf = (count, rules) => (rules.tiers.find((t) => count >= t.min) || { color: rules.baseColor }).color;

/** 当前榜单规则是否开启了蓝 V / 互关 / 粉丝筛选。 */
export const hasBoardFilter = (rules) => Boolean(rules?.filterBlue || rules?.filterMutual || rules?.filterFan);

/** 单条互动成员是否满足当前蓝 V / 互关 / 粉丝筛选（互关与粉丝组内并集，与蓝 V 取交集）。 */
export function matchesBoardFilter(row, rules) {
  if (rules?.filterBlue && row?.blue_verified !== true) return false;
  if (rules?.filterMutual || rules?.filterFan) {
    const relHit = (rules.filterMutual && row?.rel === 'mutual') || (rules.filterFan && row?.rel === 'fan');
    if (!relHit) return false;
  }
  return true;
}

/**
 * 「我回 N」计入的那一条：我直接评论他的帖子（第一层），记在帖子主人名下。
 * 深层（回他帖子下的评论、他回我后我再回）不算：实测只有一半左右认得出根帖是谁的。
 * own：我在自己帖子下的回复，只用来认「哪些对话是我的」，不计数。没有 reply_to_id 的是旧版本存的，判断不了，不算。
 */
export const countsFromMe = (o) => !o.own && !!o.reply_to_id && o.reply_to_id === o.conversation_id && !!o.root_user_id;

const isUnderMyPost = (e) => e.root_mine === true && (!e.target_post_id || !e.conversation_id || e.target_post_id === e.conversation_id);

const inPlaceCache = new WeakMap();
const outPlaceCache = new WeakMap();

function indexInboundPlaces(events) {
  if (Object.isFrozen(events)) {
    const hit = inPlaceCache.get(events);
    if (hit) return hit;
  }
  const mineConvs = new Set();
  const byId = new Map();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.root_mine === true) mineConvs.add(e.conversation_id);
    byId.set(e.id, e);
  }
  const idx = { mineConvs, byId };
  if (Object.isFrozen(events)) inPlaceCache.set(events, idx);
  return idx;
}

function indexOutboundPlaces(out) {
  if (Object.isFrozen(out)) {
    const hit = outPlaceCache.get(out);
    if (hit) return hit;
  }
  const ownConvs = new Set();
  const rootOf = new Map();
  for (let i = 0; i < out.length; i++) {
    const o = out[i];
    if (o.own) ownConvs.add(o.conversation_id);
    else if (o.root_user_id) rootOf.set(o.conversation_id, o.root_user_id);
  }
  const idx = { ownConvs, rootOf };
  if (Object.isFrozen(out)) outPlaceCache.set(out, idx);
  return idx;
}

/**
 * 计入回复榜的「别人回我」：只统计直接回复我主帖的第一层（与「我回别人」口径完全对称、100% 确切）。
 * 二/多级深层追评、他帖下回我、引用与普通 @ 均不计入榜单；通知列表小 M 仍由 replyPlaces 单独覆盖全层级。
 */
export function underMyPosts(events) {
  return events.filter(isUnderMyPost);
}

/**
 * 通知列表里的回复（ids）各自是在谁的帖子下：'me' 我的 / 'him' 回复者自己的 / 'other' 别人的 / null 本机数据看不出来。
 * 我的帖子靠入站事件的 root_mine 与同一对话旁证；未进入站表的深层回复（如我帖子下回别人）可凭 convById 对照 myConversations 识别。
 */
export function replyPlaces(events, out, ids, convById = null) {
  const inIdx = indexInboundPlaces(events);
  const outIdx = indexOutboundPlaces(out);
  const isMyConv = (conv) => Boolean(conv && (inIdx.mineConvs.has(conv) || outIdx.ownConvs.has(conv)));
  const result = {};
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const e = inIdx.byId.get(id);
    if (!e) {
      const conv = convById && typeof convById[id] === 'string' ? convById[id] : null;
      result[id] = conv && isMyConv(conv) ? 'me' : null;
      continue;
    }
    if (e.root_mine === true || (e.root_mine === null && isMyConv(e.conversation_id))) {
      result[id] = 'me';
      continue;
    }
    const root = outIdx.rootOf.get(e.conversation_id);
    result[id] = !root ? null : root === e.actor_id ? 'him' : 'other';
  }
  return result;
}

const inOutboundWindow = (e, since, now) => e.created_at >= since && e.created_at <= now && countsFromMe(e);

/** 窗口内我直接评论了谁的帖子几次（口径见 countsFromMe）。返回 Map<帖子主人 user_id, 次数>。 */
export function outboundCounts(out, windowDays, now = Date.now()) {
  const since = now - windowDays * DAY_MS;
  const counts = new Map();
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (!inOutboundWindow(e, since, now)) continue;
    counts.set(e.root_user_id, (counts.get(e.root_user_id) || 0) + 1);
  }
  return counts;
}

/** 按回复者聚合时间窗内计入榜单的回复（口径见 underMyPosts）。返回 Map<actor_id, row>。 */
export function aggregate(events, windowDays, now = Date.now(), _out = []) {
  const since = now - windowDays * DAY_MS;
  const byActor = new Map();
  const latestBlue = new Map();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.actor_id && typeof e.blue_verified === 'boolean') {
      const prev = latestBlue.get(e.actor_id);
      if (!prev || e.created_at >= prev.at) latestBlue.set(e.actor_id, { val: e.blue_verified, at: e.created_at });
    }
    if (!isUnderMyPost(e) || e.created_at < since || e.created_at > now) continue;
    let row = byActor.get(e.actor_id);
    if (!row) {
      const handle = String(e.actor_handle || e.actor_id || '');
      row = {
        actor_id: e.actor_id,
        handle,
        name: e.actor_name || handle,
        avatar: e.actor_avatar || '',
        count: 0,
        last: 0,
        blue_verified: null,
        rel: null,
      };
      byActor.set(e.actor_id, row);
    }
    row.count++;
    if (e.created_at >= row.last) {
      row.last = e.created_at;
      if (e.actor_handle) row.handle = String(e.actor_handle);
      if (e.actor_name) row.name = e.actor_name;
      else if (e.actor_handle && (!row.name || row.name === String(e.actor_id))) row.name = String(e.actor_handle);
      if (e.actor_avatar) row.avatar = e.actor_avatar;
    } else {
      if ((!row.handle || row.handle === String(e.actor_id)) && e.actor_handle) row.handle = String(e.actor_handle);
      if ((!row.name || row.name === row.handle || row.name === String(e.actor_id)) && e.actor_name) row.name = e.actor_name;
      if (!row.avatar && e.actor_avatar) row.avatar = e.actor_avatar;
    }
  }
  for (const row of byActor.values()) {
    row.blue_verified = latestBlue.get(row.actor_id)?.val ?? null;
  }
  return byActor;
}

/**
 * 回复榜 + 窗口内的全量周期库（供搜索用）。
 * rows：窗口内回复至少 minCount 次的人，最多前 topN 名；次数相同按最近回复时间排，再按 handle。
 * allRows：窗口内全部互动成员（含未达门槛、超出 topN 及仅我回过对方的成员），未上榜项 rank 为 null。
 * people / replies：窗口内在我帖子下回复过我的总人数和总次数（不受 minCount、topN 影响）。
 */
export function ranking(events, rules, now = Date.now(), out = [], showOut = true, excludedIds = null, { includeAllRows = true, userMeta = null } = {}) {
  const since = now - rules.windowDays * DAY_MS;
  const filtering = hasBoardFilter(rules);
  const needBlue = includeAllRows || filtering;
  const needProfile = includeAllRows && showOut;
  const byActor = new Map();
  const latestBlue = needBlue ? new Map() : null;
  const knownProfile = needProfile ? new Map() : null;
  const metaOf = (uid) => (userMeta && uid ? userMeta[uid] || null : null);
  const resolveBlue = (uid) => {
    const m = metaOf(uid);
    if (m && typeof m.blue === 'boolean') return m.blue;
    return latestBlue?.get(uid)?.val ?? null;
  };
  const resolveRel = (uid) => {
    const r = metaOf(uid)?.rel;
    return r === 'mutual' || r === 'fan' || r === 'following' || r === 'none' ? r : null;
  };

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (needBlue && e.actor_id && typeof e.blue_verified === 'boolean') {
      const prev = latestBlue.get(e.actor_id);
      if (!prev || e.created_at >= prev.at) latestBlue.set(e.actor_id, { val: e.blue_verified, at: e.created_at });
    }
    if (needProfile && e.actor_id) {
      const prev = knownProfile.get(e.actor_id);
      if (!prev) {
        const handle = String(e.actor_handle || e.actor_id || '');
        knownProfile.set(e.actor_id, { handle, name: e.actor_name || handle, avatar: e.actor_avatar || '', last: e.created_at });
      } else if (e.created_at >= prev.last) {
        prev.last = e.created_at;
        if (e.actor_handle) prev.handle = String(e.actor_handle);
        if (e.actor_name) prev.name = e.actor_name;
        else if (e.actor_handle && (!prev.name || prev.name === String(e.actor_id))) prev.name = String(e.actor_handle);
        if (e.actor_avatar) prev.avatar = e.actor_avatar;
      } else {
        if ((!prev.handle || prev.handle === String(e.actor_id)) && e.actor_handle) prev.handle = String(e.actor_handle);
        if ((!prev.name || prev.name === prev.handle || prev.name === String(e.actor_id)) && e.actor_name) prev.name = e.actor_name;
        if (!prev.avatar && e.actor_avatar) prev.avatar = e.actor_avatar;
      }
    }
    if (!isUnderMyPost(e) || e.created_at < since || e.created_at > now) continue;
    let row = byActor.get(e.actor_id);
    if (!row) {
      const handle = String(e.actor_handle || e.actor_id || '');
      row = {
        actor_id: e.actor_id,
        handle,
        name: e.actor_name || handle,
        avatar: e.actor_avatar || '',
        count: 0,
        last: 0,
        blue_verified: null,
        rel: null,
      };
      byActor.set(e.actor_id, row);
    }
    row.count++;
    if (e.created_at >= row.last) {
      row.last = e.created_at;
      if (e.actor_handle) row.handle = String(e.actor_handle);
      if (e.actor_name) row.name = e.actor_name;
      else if (e.actor_handle && (!row.name || row.name === String(e.actor_id))) row.name = String(e.actor_handle);
      if (e.actor_avatar) row.avatar = e.actor_avatar;
    } else {
      if ((!row.handle || row.handle === String(e.actor_id)) && e.actor_handle) row.handle = String(e.actor_handle);
      if ((!row.name || row.name === row.handle || row.name === String(e.actor_id)) && e.actor_name) row.name = e.actor_name;
      if (!row.avatar && e.actor_avatar) row.avatar = e.actor_avatar;
    }
  }
  if (needBlue) {
    for (const row of byActor.values()) {
      row.blue_verified = resolveBlue(row.actor_id);
      row.rel = resolveRel(row.actor_id);
    }
  }

  const mine = showOut ? new Map() : null;
  const outOnly = needProfile ? new Map() : null;
  if (showOut) {
    for (let i = 0; i < out.length; i++) {
      const e = out[i];
      if (!inOutboundWindow(e, since, now)) continue;
      mine.set(e.root_user_id, (mine.get(e.root_user_id) || 0) + 1);
      if (outOnly && e.root_user_id && !byActor.has(e.root_user_id)) {
        let row = outOnly.get(e.root_user_id);
        if (!row) {
          const prof = knownProfile.get(e.root_user_id);
          const handle = prof?.handle || String(e.root_handle || e.root_user_id);
          row = {
            actor_id: e.root_user_id,
            handle,
            name: prof?.name || handle,
            avatar: prof?.avatar || '',
            count: 0,
            last: e.created_at,
            blue_verified: resolveBlue(e.root_user_id),
            rel: resolveRel(e.root_user_id),
          };
          outOnly.set(e.root_user_id, row);
        } else {
          if (e.created_at > row.last) row.last = e.created_at;
          if ((!row.handle || row.handle === String(e.root_user_id)) && e.root_handle) {
            row.handle = e.root_handle;
            if (!row.name || row.name === String(e.root_user_id)) row.name = e.root_handle;
          }
        }
      }
    }
  }

  const exclude = rules.showAiTag && rules.aiExcludeBoard && excludedIds?.size ? excludedIds : null;
  const inboundAll = [];
  const rankedPool = [];
  let replies = 0;
  for (const r of byActor.values()) {
    if (exclude?.has(r.actor_id)) continue;
    if (filtering && !matchesBoardFilter(r, rules)) continue;
    inboundAll.push(r);
    replies += r.count;
    if (r.count >= rules.minCount) rankedPool.push(r);
  }
  rankedPool.sort((a, b) => b.count - a.count || b.last - a.last || a.handle.localeCompare(b.handle));
  const rows = rankedPool.slice(0, rules.topN).map((r, i) => ({
    rank: i + 1, ...r, color: colorOf(r.count, rules),
    replied: showOut ? mine.get(r.actor_id) || 0 : null,
  }));

  if (!includeAllRows) {
    return { rows, people: inboundAll.length, replies };
  }

  const rankOf = new Map(rows.map((r) => [r.actor_id, r.rank]));
  const allRows = [];
  for (const r of byActor.values()) {
    allRows.push({
      rank: rankOf.get(r.actor_id) ?? null,
      ...r,
      color: r.count > 0 ? colorOf(r.count, rules) : 'gray',
      replied: showOut ? mine.get(r.actor_id) || 0 : null,
    });
  }
  if (outOnly) {
    for (const r of outOnly.values()) {
      allRows.push({
        rank: null,
        ...r,
        color: 'gray',
        replied: mine.get(r.actor_id) || 0,
      });
    }
  }
  allRows.sort((a, b) => b.count - a.count || (b.replied || 0) - (a.replied || 0) || b.last - a.last || a.handle.localeCompare(b.handle));

  return {
    rows,
    allRows,
    people: inboundAll.length,
    replies,
  };
}

/** 某个人在窗口内计入两种次数的回复，按时间倒序，每栏最多 limit 条。 */
export function repliesOf(events, actorId, rules, now = Date.now(), limit = 50, out = []) {
  const since = now - rules.windowDays * DAY_MS;
  const mine = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.actor_id === actorId && e.created_at >= since && e.created_at <= now && isUnderMyPost(e)) mine.push(e);
  }
  mine.sort((a, b) => b.created_at - a.created_at);
  const sent = [];
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (e.root_user_id === actorId && inOutboundWindow(e, since, now)) sent.push(e);
  }
  sent.sort((a, b) => b.created_at - a.created_at);
  return {
    total: mine.length,
    items: mine.slice(0, limit).map((e) => ({ id: e.id, created_at: e.created_at, text: e.text || '' })),
    outbound: {
      total: sent.length,
      items: sent.slice(0, limit).map((e) => ({ id: e.id, created_at: e.created_at, text: e.text || '' })),
    },
  };
}

/**
 * 给内联标签用的快照：就是回复榜上的人。返回 { handle小写: { rank, count, color, last, replied? } }。
 * replied：同一窗口内我直接评论他的帖子几次。只有 showOut 为 true（「我回别人」已经读完）才带，没读过时不写 0，免得看成「一次没回」。
 * out 总是要传本机有的：认「哪些对话是我的」也要用它。
 */
export function badgeSnapshot(events, rules, now = Date.now(), out = [], showOut = true, excludedIds = null, { userMeta = null } = {}) {
  const users = {};
  for (const r of ranking(events, rules, now, out || [], showOut, excludedIds, { includeAllRows: false, userMeta }).rows) {
    const key = String(r.handle || r.actor_id || '').toLowerCase();
    if (key) users[key] = { rank: r.rank, count: r.count, color: r.color, last: r.last, ...(showOut ? { replied: r.replied } : {}) };
  }
  return users;
}
