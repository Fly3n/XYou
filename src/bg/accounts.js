// 账号管理、升级迁移与页面会话校验（不自动刷新用户页面，避免丢失正在编辑的草稿）。
import { kvGet, kvSet, kvRemove, keys } from '../db.js';
import { serial, now, accountForUser, refreshSnapshot, X_TABS } from './runtime.js';

let migration;
export function migrateAccounts() {
  return migration ??= serial(async () => {
    if (await kvGet('accountIsolationV1')) return;
    const accounts = await kvGet(keys.accounts, {});
    const data = await chrome.storage.local.get(null);
    const frequencies = new Map();
    for (const { userId } of Object.values(accounts)) {
      if (userId) frequencies.set(userId, (frequencies.get(userId) || 0) + 1);
    }
    const next = {};
    for (const [key, account] of Object.entries(accounts)) {
      const verified = /^\d+$/.test(account.userId || '') && frequencies.get(account.userId) === 1;
      const cur = data[keys.cursor(key)];
      const enabled = verified && !!(cur?.syncedId || cur?.lastBackfill || cur?.out?.lastAt || cur?.out?.syncedId ||
        cur?.out?.fullFor === 0 || cur?.inLastTapAt || cur?.outLastTapAt);
      next[key] = { ...account, enabled, activation: enabled ? now() : null };
      await kvRemove([keys.scheduled(key), keys.lastPostAt(key)]);
    }
    await chrome.storage.local.set({ [keys.accounts]: next, accountIsolationV1: true });
    await kvRemove(['current', 'pendingUserId', 'activeJobAccount', 'tpl:replies', 'tpl:mentions', 'tpl:scheduled', 'domWarning']);
    await Promise.all(['job', 'inc', 'out'].map((kind) => chrome.alarms.clear(kind)));
  }).catch((e) => {
    migration = null;
    throw e;
  });
}

export async function probeTab(tab) {
  try {
    const page = await chrome.tabs.sendMessage(tab.id, { type: 'xir:ping' });
    if (page?.ok) return page;
  } catch {
    // 页面关闭、休眠或还没加载这版插件。
  }
  return null;
}

export const pingTab = async (tab) => {
  const page = await probeTab(tab);
  return page?.version === chrome.runtime.getManifest().version ? page : null;
};

/** 查找当前浏览器中所有未连上当前版本脚本的旧 X 标签页。 */
async function staleXTabs() {
  const tabs = await chrome.tabs.query(X_TABS).catch(() => []);
  const stale = [];
  for (const tab of tabs) {
    if (!tab?.id || tab.discarded || tab.status !== 'complete') continue;
    const page = await probeTab(tab);
    if (!page || page.version !== chrome.runtime.getManifest().version) stale.push(tab);
  }
  return stale;
}

/** 清除工具栏图标角标（用于浏览器冷启动等不存在旧版残留脚本的场景）。 */
export async function clearUpdateBadge() {
  await chrome.action?.setBadgeText?.({ text: '' }).catch(() => {});
}

/** 是否存在尚未连上当前版本脚本的旧 X 页面（含后台已打开的 X 标签页）。 */
export async function hasStaleActiveXTab() {
  return (await staleXTabs()).length > 0;
}

/** 同步扩展工具栏图标角标：存在未刷新的旧 X 标签页时显示 ↻，全部连上新版或无 X 页时清除。 */
export async function syncUpdateBadge() {
  if (!chrome.action?.setBadgeText) return false;
  const hasStale = (await staleXTabs()).length > 0;
  await chrome.action.setBadgeText({ text: hasStale ? '↻' : '' }).catch(() => {});
  if (hasStale) await chrome.action.setBadgeBackgroundColor?.({ color: '#1d9bf0' }).catch(() => {});
  return hasStale;
}

/** 仅在用户主动点击弹窗「立即刷新」按钮时，刷新单个目标 X 标签页（优先当前前台 X 页，绝不批量刷新后台草稿页）。 */
export async function reloadActiveXTab() {
  const [active] = await chrome.tabs.query({ ...X_TABS, active: true, currentWindow: true }).catch(() => []);
  if (active?.id) {
    await chrome.tabs.reload(active.id);
    const remaining = (await staleXTabs()).filter((t) => t.id !== active.id);
    await chrome.action?.setBadgeText?.({ text: remaining.length ? '↻' : '' }).catch(() => {});
    return { ok: true, reloadedTabId: active.id };
  }
  const stale = await staleXTabs();
  const target = stale.find((t) => t.active) || stale[0];
  if (!target?.id) return { error: '没有找到需要刷新的 X 页面。' };
  await chrome.tabs.reload(target.id);
  const remaining = stale.filter((t) => t.id !== target.id);
  await chrome.action?.setBadgeText?.({ text: remaining.length ? '↻' : '' }).catch(() => {});
  return { ok: true, reloadedTabId: target.id };
}

export async function senderAccount(msg, sender) {
  if (!Number.isInteger(sender?.tab?.id) || (sender.frameId ?? 0) !== 0 ||
      !/^https:\/\/(?:x|twitter)\.com\//.test(sender.url || sender.tab.url || '')) return null;
  const page = await pingTab(sender.tab);
  if (!msg.userId || msg.userId !== page?.userId) return null;
  const accounts = await kvGet(keys.accounts, {});
  const account = accountForUser(accounts, page.userId);
  return accounts[account]?.enabled && accounts[account].activation === msg.activation ? account : null;
}

export async function activePage() {
  const [tab] = await chrome.tabs.query({ ...X_TABS, active: true, currentWindow: true });
  return tab ? pingTab(tab) : null;
}

export async function pingPages() {
  const tabs = await chrome.tabs.query(X_TABS);
  return (await Promise.all(tabs.map(pingTab))).filter(Boolean);
}

/** 一次遍历全部 X 标签页，合并产出前台页、已连接页列表与是否存在旧版页，避免弹窗 getState 重复探测。 */
export async function inspectXTabs() {
  const [allTabs, activeTabs] = await Promise.all([
    chrome.tabs.query(X_TABS).catch(() => []),
    chrome.tabs.query({ ...X_TABS, active: true, currentWindow: true }).catch(() => []),
  ]);
  const activeTabId = activeTabs[0]?.id ?? null;
  const manifestVer = chrome.runtime.getManifest().version;
  const pages = [];
  let active = null;
  let stalePage = false;
  await Promise.all(allTabs.map(async (tab) => {
    if (!tab?.id) return;
    const raw = await probeTab(tab);
    const isCurrent = Boolean(raw && raw.version === manifestVer);
    if (isCurrent) {
      pages.push(raw);
      if (tab.id === activeTabId) active = raw;
    } else if (!tab.discarded && tab.status === 'complete') {
      stalePage = true;
    }
  }));
  return { active, pages, stalePage };
}

export async function setAccountEnabled({ userId, account, enabled }) {
  const page = enabled ? await activePage() : null;
  if (enabled && (!/^\d+$/.test(userId || '') || page?.userId !== userId)) return { error: '请在要开启的 X 账号页面重试。' };
  const updated = await serial(async () => {
    const accounts = await kvGet(keys.accounts, {});
    const existing = enabled ? accountForUser(accounts, userId) : account;
    const key = existing || (enabled ? `uid-${userId}` : null);
    const previous = accounts[key];
    if (!key || (!enabled && !previous?.enabled)) return null;
    const handle = /^[A-Za-z0-9_]{1,15}$/.test(page?.handle || '') ? page.handle : previous?.handle || null;
    if (previous?.enabled === enabled) return key;
    accounts[key] = { ...previous, userId: enabled ? userId : previous.userId, handle, enabled,
      activation: Math.max(now(), (previous?.activation || 0) + 1) };
    await kvSet(keys.accounts, accounts);
    return key;
  });
  if (!updated) return { error: '找不到要关闭的账号。' };
  if (enabled) await refreshSnapshot(updated);
  return { ok: true, account: updated };
}
