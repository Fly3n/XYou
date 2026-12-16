// 发帖排期纯旁听与本地增量维护：零主动请求；通过旁听 FetchScheduledTweets 全量校准、
// CreateScheduledTweet / DeleteScheduledTweet 增量维护，并保留最近 24 小时已到点发出的排期作为上一条参考。
import { kvGet, kvSet, keys, getSettings } from '../db.js';
import { record } from '../diagnostics.js';
import { parseScheduledTweets, parseScheduledCreate, parseScheduledDelete, parseMyLatestPost, repliesTapTargetUserId, repliesTapTargetScreenName, repliesTapHasCursor, ParseError } from '../x/parser.js';
import { now, serial } from './runtime.js';
import { senderAccount } from './accounts.js';

const RECENT_SENT_WINDOW_MS = 24 * 3_600_000;

function validEntry(x) {
  return x && typeof x === 'object' && Number.isFinite(x.executeAt) && x.executeAt > 0;
}

function dedupeSort(list) {
  const byKey = new Map();
  for (const item of list) {
    if (!validEntry(item)) continue;
    const id = String(item.id ?? item.executeAt);
    const prev = byKey.get(id);
    if (!prev || (!prev.text && item.text)) {
      byKey.set(id, { id, executeAt: item.executeAt, text: item.text || '' });
    }
  }
  return [...byKey.values()].sort((a, b) => a.executeAt - b.executeAt);
}

/**
 * 归档已到点的旧排期并清理 24 小时以外的历史。
 * - full = true（来自 FetchScheduledTweets 全量校准）：用 nextItems 替换未来待发列表，
 *   但旧列表里已经到点（executeAt <= nowTs）的条目保留进 recentSent，不被覆盖抹除；
 * - full = false（仅做时间流转整理）：把 items 里已到点的条目移入 recentSent。
 */
export function reconcileScheduled(prev, nextItems, nowTs, { full = false } = {}) {
  const prevItems = Array.isArray(prev?.items) ? prev.items.filter(validEntry) : [];
  const prevSent = Array.isArray(prev?.recentSent) ? prev.recentSent.filter(validEntry) : [];
  const cutoff = nowTs - RECENT_SENT_WINDOW_MS;

  const sentPool = prevSent.filter((x) => x.executeAt <= nowTs && x.executeAt >= cutoff);
  for (const x of prevItems) {
    if (x.executeAt <= nowTs && x.executeAt >= cutoff) sentPool.push(x);
  }

  const futurePool = [];
  const source = full ? (Array.isArray(nextItems) ? nextItems : []) : prevItems;
  for (const x of source) {
    if (!validEntry(x)) continue;
    if (x.executeAt <= nowTs) {
      if (x.executeAt >= cutoff) sentPool.push(x);
    } else {
      futurePool.push(x);
    }
  }

  return {
    items: dedupeSort(futurePool),
    recentSent: dedupeSort(sentPool),
  };
}

export async function handleScheduledTap(msg, sender) {
  const { text } = msg;
  const account = await senderAccount(msg, sender);
  if (!account || typeof text !== 'string' || text.length > 8_000_000) return {};
  if (!(await getSettings(account)).showSchedule) return { skipped: 'schedule_disabled' };
  let parsed;
  try {
    parsed = parseScheduledTweets(JSON.parse(text));
  } catch (e) {
    await record('parse_failed', {
      account,
      source: 'scheduled',
      mode: 'tap',
      category: e instanceof ParseError ? 'unexpected_payload' : 'parser_exception',
    });
    return {};
  }
  const ts = now();
  const next = await serial(async () => {
    const prev = await kvGet(keys.scheduled(account), {});
    const reconciled = reconcileScheduled(prev, parsed, ts, { full: true });
    const value = { ...reconciled, syncedAt: ts };
    await kvSet(keys.scheduled(account), value);
    return value;
  });
  await record('scheduled_sync', {
    account,
    source: 'scheduled',
    mode: 'tap',
    outcome: 'ok',
    count: next.items.length,
    recentSentCount: next.recentSent.length,
    scheduledTimes: next.items.map(({ executeAt }) => executeAt),
  });
  return { ok: true, items: next.items, recentSent: next.recentSent, syncedAt: ts };
}

const SCHED_UPSERT_OPS = new Set(['CreateScheduledTweet', 'scheduleTweetCreateMutation', 'scheduleTweetUpdateMutation']);
const SCHED_DELETE_OPS = new Set(['DeleteScheduledTweet', 'deleteScheduledTweetMutation']);

export async function handlePostEvent(msg, sender) {
  const { op, req, res } = msg;
  const account = await senderAccount(msg, sender);
  const isUpsert = SCHED_UPSERT_OPS.has(op);
  const isDelete = SCHED_DELETE_OPS.has(op);
  if (!account || (!isUpsert && !isDelete)) return {};
  if (!(await getSettings(account)).showSchedule) return { skipped: 'schedule_disabled' };
  const ts = now();

  if (isUpsert) {
    const parsed = parseScheduledCreate(req, res);
    if (!parsed.item) {
      await record('scheduled_event', {
        account,
        source: 'scheduled',
        op,
        outcome: 'unmatched',
        reason: parsed.reason,
        reqKeys: parsed.diag.reqKeys,
        resKeys: parsed.diag.resKeys,
      });
      return { ok: false, reason: parsed.reason };
    }
    const next = await serial(async () => {
      const prev = await kvGet(keys.scheduled(account), {});
      const base = reconcileScheduled(prev, null, ts, { full: false });
      const items = dedupeSort([...base.items, parsed.item]).filter((x) => x.executeAt > ts);
      const recentSent = parsed.item.executeAt <= ts
        ? dedupeSort([...base.recentSent, parsed.item])
        : base.recentSent;
      const value = { items, recentSent, syncedAt: ts };
      await kvSet(keys.scheduled(account), value);
      return value;
    });
    await record('scheduled_event', {
      account,
      source: 'scheduled',
      op,
      outcome: 'ok',
      executeAt: parsed.item.executeAt,
      count: next.items.length,
      reqKeys: parsed.diag.reqKeys,
      resKeys: parsed.diag.resKeys,
    });
    return { ok: true, item: parsed.item, count: next.items.length };
  }

  const parsed = parseScheduledDelete(req, res);
  if (!parsed.id) {
    await record('scheduled_event', {
      account,
      source: 'scheduled',
      op,
      outcome: 'unmatched',
      reason: parsed.reason,
      reqKeys: parsed.diag.reqKeys,
      resKeys: parsed.diag.resKeys,
    });
    return { ok: false, reason: parsed.reason };
  }
  const result = await serial(async () => {
    const prev = await kvGet(keys.scheduled(account), {});
    const base = reconcileScheduled(prev, null, ts, { full: false });
    const items = base.items.filter((x) => x.id !== parsed.id);
    const recentSent = base.recentSent.filter((x) => x.id !== parsed.id);
    const removed = (base.items.length - items.length) + (base.recentSent.length - recentSent.length);
    const value = { items, recentSent, syncedAt: prev?.syncedAt || ts };
    await kvSet(keys.scheduled(account), value);
    return { value, removed };
  });
  await record('scheduled_event', {
    account,
    source: 'scheduled',
    op,
    outcome: 'ok',
    removed: result.removed,
    count: result.value.items.length,
    reqKeys: parsed.diag.reqKeys,
    resKeys: parsed.diag.resKeys,
  });
  return { ok: true, removed: result.removed, count: result.value.items.length };
}

/** 旁听本人个人主页「帖子」栏（UserTweets），只进不退校准 lastPostAt（补漏手机端等外部发帖）。 */
export async function handlePostsTap(msg, sender) {
  const { url, status, text } = msg;
  const account = await senderAccount(msg, sender);
  if (!account || typeof text !== 'string' || text.length > 8_000_000) return {};
  const me = (await kvGet(keys.accounts, {}))[account];
  if (!me?.enabled) return {};
  if (!(await getSettings(account)).showSchedule) return { skipped: 'schedule_disabled' };
  const targetUserId = repliesTapTargetUserId(url);
  const targetScreenName = targetUserId ? null : repliesTapTargetScreenName(url);
  let needBodyOwnerCheck = false;
  if (targetUserId) {
    if (me.userId && targetUserId !== me.userId) {
      await record('scheduled_posts_tap_skipped', { account, source: 'posts_tap', reason: 'other_user' });
      return { skipped: 'other_user' };
    }
  } else if (targetScreenName) {
    if (!me.handle || targetScreenName.toLowerCase() !== me.handle.toLowerCase()) {
      needBodyOwnerCheck = true;
    }
  } else {
    await record('scheduled_posts_tap_skipped', { account, source: 'posts_tap', reason: 'missing_target_user' });
    return { ok: false, skipped: true };
  }
  const validStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  if (validStatus && (validStatus < 200 || validStatus >= 300)) {
    await record('scheduled_posts_tap_skipped', { account, source: 'posts_tap', status: validStatus, reason: 'http_status' });
    return { ok: false, skipped: true };
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    await record('scheduled_posts_tap_failed', { account, source: 'posts_tap', category: 'invalid_json' });
    return { ok: false };
  }
  if (needBodyOwnerCheck) {
    const ownerId = body?.data?.user_result_by_screen_name?.result?.rest_id;
    if (!(typeof ownerId === 'string' && me.userId && ownerId === me.userId)) {
      const reason = !me.handle ? 'missing_handle' : 'other_user';
      await record('scheduled_posts_tap_skipped', { account, source: 'posts_tap', reason });
      return { skipped: reason };
    }
  }
  let parsed;
  try {
    parsed = parseMyLatestPost(body, me);
  } catch (e) {
    await record('scheduled_posts_tap_failed', {
      account,
      source: 'posts_tap',
      category: e instanceof ParseError ? 'unexpected_payload' : 'parser_exception',
      reason: String(e?.message || e).slice(0, 200),
    });
    return { ok: false };
  }
  const ts = now();
  const hasCursor = repliesTapHasCursor(url);
  let prevLastPostAt = 0;
  const updated = await serial(async () => {
    prevLastPostAt = await kvGet(keys.lastPostAt(account), 0);
    if (!parsed.newestTs || parsed.newestTs > ts + 60_000) return false;
    if (parsed.newestTs <= prevLastPostAt) return false;
    await kvSet(keys.lastPostAt(account), parsed.newestTs);
    return true;
  });
  await record('scheduled_posts_tap', {
    account,
    source: 'posts_tap',
    hasCursor,
    count: parsed.count,
    prevLastPostAt: prevLastPostAt || null,
    newestAt: parsed.newestTs,
    updated,
  });
  return { ok: true, count: parsed.count, newestAt: parsed.newestTs, updated };
}
