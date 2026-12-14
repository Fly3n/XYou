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

export const board = async (account) => {
  const settings = await getSettings(account);
  const cur = await kvGet(keys.cursor(account), {});
  const aiTags = await kvGet(keys.aiTags(account), {});
  const out = await getEvents(account, OUT);
  const hasOutData = out.some((o) => !o.own) || !!cur.outLastTapAt || !!cur.out?.lastAt;
  return ranking(await getEvents(account), settings, now(), out, hasOutData, aiExcludedSet(settings, aiTags));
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

export async function refreshSnapshot(account) {
  const rules = await getSettings(account);
  const cur = await kvGet(keys.cursor(account), {});
  const aiTags = await kvGet(keys.aiTags(account), {});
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
      velocity: rules.showVelocity,
      schedule: rules.showSchedule,
    },
    scheduleConfig: { startHour: rules.scheduleStartHour, endHour: rules.scheduleEndHour, stepMin: rules.scheduleStepMin },
    aiTags: { ids: aiIds, handles: aiHandles },
    users: badgeSnapshot(await getEvents(account), rules, now(), out, hasOutData, aiExcludedSet(rules, aiTags)),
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
