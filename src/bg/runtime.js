// 后台共用常量、串行状态队列、并发锁与快照计算（零主动请求，纯本地维护）。
import { getEvents, kvGet, kvSet, keys, getSettings, OUT } from '../db.js';
import { ranking, badgeSnapshot } from '../rank.js';

export const TICK_ALARM = 'tick';
export const X_TABS = { url: ['https://x.com/*', 'https://twitter.com/*'] };

export const enabledAccounts = async () => Object.entries(await kvGet(keys.accounts, {})).filter(([, a]) => a.enabled && a.userId);
export const enabledAccount = async (account) => account && (await kvGet(keys.accounts, {}))[account]?.enabled === true;

export function accountForUser(accounts, userId) {
  if (!/^\d+$/.test(userId || '')) return null;
  if (accounts[`uid-${userId}`]?.userId === userId) return `uid-${userId}`;
  const matches = Object.keys(accounts).filter((key) => accounts[key].userId === userId);
  return matches.length === 1 ? matches[0] : null;
}

export const now = () => Date.now();

// 清空数据与导入恢复互斥锁
let busy = false;
export function tryAcquireBusy() {
  if (busy) return false;
  busy = true;
  return true;
}
export function releaseBusy() {
  busy = false;
}

// cursor:<账号> 与 accounts 写操作排队执行，防止并发读改写互相覆盖。
let cursorChain = Promise.resolve();
export function serial(fn) {
  const run = cursorChain.then(fn);
  cursorChain = run.catch(() => {});
  return run;
}

/** 改 cursor 的唯一入口：fn 就地改 cur，它的返回值原样返回。 */
export const updateCursor = (account, fn) =>
  serial(async () => {
    const cur = await kvGet(keys.cursor(account), {});
    const r = fn(cur);
    await kvSet(keys.cursor(account), cur);
    return r;
  });

export const aiExcludedSet = (rules, aiTags) => (
  rules?.showAiTag && rules?.aiExcludeBoard && aiTags && Object.keys(aiTags).length
    ? new Set(Object.keys(aiTags))
    : null
);

const VALID_RELS = new Set(['mutual', 'fan', 'following', 'none']);
const MAX_USER_META = 5000;

/**
 * 增量合并互动库用户的蓝 V 与关注关系缓存（明确新值覆盖旧值，空值不覆盖已知事实）。
 * onlyKnown=true 时仅收录当前账号 events/out 中出现过的用户，防止全站浏览把路人塞进存储。
 */
export async function mergeUserMeta(account, items, { onlyKnown = false } = {}) {
  if (!account || !Array.isArray(items) || !items.length) return { updated: 0 };
  let knownIds = null;
  if (onlyKnown) {
    const [events, out] = await Promise.all([getEvents(account), getEvents(account, OUT)]);
    knownIds = new Set();
    for (let i = 0; i < events.length; i++) {
      if (events[i].actor_id) knownIds.add(events[i].actor_id);
    }
    for (let i = 0; i < out.length; i++) {
      if (out[i].root_user_id) knownIds.add(out[i].root_user_id);
    }
    if (!knownIds.size) return { updated: 0 };
  }
  let updated = 0;
  await serial(async () => {
    const raw = await kvGet(keys.userMeta(account), {});
    const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
    const ts = now();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || typeof it !== 'object') continue;
      const id = typeof it.id === 'string' ? it.id.trim() : '';
      if (!/^\d{1,32}$/.test(id)) continue;
      if (knownIds && !knownIds.has(id)) continue;
      const hasBlue = typeof it.blue === 'boolean';
      const hasRel = typeof it.rel === 'string' && VALID_RELS.has(it.rel);
      if (!hasBlue && !hasRel) continue;
      const prev = map[id] && typeof map[id] === 'object' ? map[id] : null;
      const nextBlue = hasBlue ? it.blue : (typeof prev?.blue === 'boolean' ? prev.blue : undefined);
      const nextRel = hasRel ? it.rel : (typeof prev?.rel === 'string' && VALID_RELS.has(prev.rel) ? prev.rel : undefined);
      if (prev && prev.blue === nextBlue && prev.rel === nextRel) continue;
      const entry = { at: ts };
      if (typeof nextBlue === 'boolean') entry.blue = nextBlue;
      if (nextRel) entry.rel = nextRel;
      map[id] = entry;
      updated++;
    }
    if (!updated) return;
    const ids = Object.keys(map);
    if (ids.length > MAX_USER_META) {
      ids.sort((a, b) => (map[a]?.at || 0) - (map[b]?.at || 0));
      const drop = ids.length - Math.floor(MAX_USER_META * 0.85);
      for (let i = 0; i < drop; i++) delete map[ids[i]];
    }
    await kvSet(keys.userMeta(account), map);
  });
  return { updated };
}

export const board = async (account) => {
  const settings = await getSettings(account);
  const cur = await kvGet(keys.cursor(account), {});
  const aiTags = await kvGet(keys.aiTags(account), {});
  const userMeta = await kvGet(keys.userMeta(account), {});
  const out = await getEvents(account, OUT);
  const hasOutData = out.some((o) => !o.own) || !!cur.outLastTapAt || !!cur.out?.lastAt;
  return ranking(await getEvents(account), settings, now(), out, hasOutData, aiExcludedSet(settings, aiTags), { userMeta });
};

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i];
    if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
  }
  return true;
}

const snapChains = new Map();

export function refreshSnapshot(account) {
  const prevChain = snapChains.get(account) || Promise.resolve();
  const run = prevChain.then(() => refreshSnapshotInner(account));
  const settled = run.catch(() => {});
  snapChains.set(account, settled);
  settled.finally(() => {
    if (snapChains.get(account) === settled) snapChains.delete(account);
  });
  return run;
}

async function refreshSnapshotInner(account) {
  const rules = await getSettings(account);
  const cur = await kvGet(keys.cursor(account), {});
  const aiTags = await kvGet(keys.aiTags(account), {});
  const userMeta = await kvGet(keys.userMeta(account), {});
  const out = await getEvents(account, OUT);
  const hasOutData = out.some((item) => !item.own) || !!cur.outLastTapAt || !!cur.out?.lastAt;
  const aiIds = Object.keys(aiTags).sort();
  const aiHandles = {};
  for (const id of aiIds) {
    const h = String(aiTags[id]?.handle || '').toLowerCase();
    if (h) aiHandles[h] = id;
  }
  const snap = {
    windowDays: rules.windowDays,
    show: {
      rank: rules.showRank,
      out: rules.showRank,
      rel: rules.showRel,
      place: rules.showPlace,
      shareCopy: rules.showShareCopy,
      aiTag: rules.showAiTag,
      aiHideHome: rules.aiHideHome,
      aiHideNotifications: rules.aiHideNotifications,
      aiHideReplies: rules.aiHideReplies,
      views: rules.showViews,
      viewsFormat: rules.viewsFormat,
      velocity: rules.showVelocity,
      schedule: rules.showSchedule,
    },
    scheduleConfig: {
      startHour: rules.scheduleStartHour,
      endHour: rules.scheduleEndHour,
      stepMin: rules.scheduleStepMin,
      priorityWindows: rules.schedulePriorityWindows,
    },
    aiTags: { ids: aiIds, handles: aiHandles },
    users: badgeSnapshot(await getEvents(account), rules, now(), out, hasOutData, aiExcludedSet(rules, aiTags), { userMeta }),
  };
  const prev = await kvGet(keys.snap(account));
  if (prev && deepEqual({
    windowDays: prev.windowDays,
    show: prev.show,
    scheduleConfig: prev.scheduleConfig,
    aiTags: prev.aiTags,
    users: prev.users,
  }, snap)) return;
  await kvSet(keys.snap(account), { at: now(), ...snap });
}
