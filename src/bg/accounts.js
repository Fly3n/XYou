// 账号管理、升级迁移与页面会话校验（不自动刷新用户页面，避免丢失正在编辑的草稿）。
import { kvGet, kvSet, kvRemove, keys } from '../db.js';
import {
  serial, now, accountForUser, refreshSnapshot,
  JOB_ALARM, INC_ALARM, OUT_ALARM, X_TABS,
} from './runtime.js';
import { clearAccountAlarms, recoverAlarms } from './alarms.js';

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
        cur?.out?.fullFor === 0 || data[keys.job(key)]?.startedAt);
      next[key] = { ...account, enabled, activation: enabled ? now() : null };
      if (enabled) {
        // 旧回复模板只提供接口参数，实际用户 ID 在发请求时会替换。旧档期缓存无法确认来源，重新同步。
        if (data.current === key && data['tpl:replies'] && !data[keys.tpl(key)]) {
          await kvSet(keys.tpl(key), data['tpl:replies']);
        }
      }
      await kvRemove([keys.scheduled(key), keys.lastPostAt(key)]);
    }
    await chrome.storage.local.set({ [keys.accounts]: next, accountIsolationV1: true });
    await kvRemove(['current', 'pendingUserId', 'activeJobAccount', 'tpl:replies', 'tpl:mentions', 'tpl:scheduled', 'domWarning']);
    await Promise.all([JOB_ALARM, INC_ALARM, OUT_ALARM].map((kind) => chrome.alarms.clear(kind)));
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

/** 当前窗口前台是否为 X 页面但尚未连上当前版本的内容脚本（如刚更新插件尚未刷新）。 */
export async function hasStaleActiveXTab() {
  const [tab] = await chrome.tabs.query({ ...X_TABS, active: true, currentWindow: true }).catch(() => []);
  if (!tab?.id || tab.discarded || tab.status === 'loading') return false;
  const page = await probeTab(tab);
  return !page || page.version !== chrome.runtime.getManifest().version;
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

/** 只有正在前台显示的已登录 X 页面才接受读取；隐藏标签页不发请求。 */
export async function hasVisiblePage(account) {
  const me = (await kvGet(keys.accounts, {}))[account];
  if (!me?.enabled || !me.userId) return false;
  return (await pingPages()).some((page) => page.userId === me.userId && page.visible !== false);
}

export async function setAccountEnabled({ userId, account, enabled }) {
  const page = enabled ? await activePage() : null;
  if (enabled && (!/^\d+$/.test(userId || '') || page?.userId !== userId)) return { error: '请在要开启的 X 账号页面重试。' };
  const updated = await serial(async () => {
    const accounts = await kvGet(keys.accounts, {});
    const existing = enabled ? accountForUser(accounts, userId) : account;
    // uid- 不可能出现在旧版使用的 @用户名键里。
    const key = existing || (enabled ? `uid-${userId}` : null);
    const previous = accounts[key];
    if (!key || (!enabled && !previous?.enabled)) return null;
    const handle = /^[A-Za-z0-9_]{1,15}$/.test(page?.handle || '') ? page.handle : previous?.handle || null;
    if (previous?.enabled === enabled) return key;
    accounts[key] = { ...previous, userId: enabled ? userId : previous.userId, handle, enabled,
      activation: Math.max(now(), (previous?.activation || 0) + 1) };
    await kvSet(keys.accounts, accounts);
    if (!enabled) await clearAccountAlarms(key);
    return key;
  });
  if (!updated) return { error: '找不到要关闭的账号。' };
  if (enabled) {
    await refreshSnapshot(updated);
    await recoverAlarms(updated);
  }
  return { ok: true, account: updated };
}
