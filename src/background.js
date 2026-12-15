// 后台 Service Worker 入口：装配各领域模块并集中注册 Chrome 事件监听（零主动请求）。
import { kvGet, keys } from './db.js';
import { record, pruneDiagnosticsIfNeeded } from './diagnostics.js';
import { TICK_ALARM, enabledAccount, refreshSnapshot } from './bg/runtime.js';
import { migrateAccounts, syncUpdateBadge, clearUpdateBadge } from './bg/accounts.js';
import { maybePrune, handlers } from './bg/rpc.js';

const TICK_PERIOD_MIN = 720; // 每 12 小时做一次本地 90 天清理与快照校准

async function ensureTick({ checkStale = false } = {}) {
  await migrateAccounts();
  const existing = await chrome.alarms.get(TICK_ALARM);
  if (!existing || existing.periodInMinutes !== TICK_PERIOD_MIN) {
    await chrome.alarms.create(TICK_ALARM, { periodInMinutes: TICK_PERIOD_MIN });
  }
  if (checkStale) await syncUpdateBadge();
  else await clearUpdateBadge();
}

chrome.runtime.onInstalled.addListener(() => ensureTick({ checkStale: true }));
chrome.runtime.onStartup.addListener(() => ensureTick({ checkStale: false }));

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await migrateAccounts();
  if (alarm.name !== TICK_ALARM) return;
  await pruneDiagnosticsIfNeeded().catch(() => {});
  // 已停用账号的历史记录仍按 90 天隐私承诺到期清理，但仅已启用账号刷新页面快照
  const registry = await kvGet(keys.accounts, {});
  await Promise.allSettled(Object.entries(registry).map(async ([account, meta]) => {
    await maybePrune(account, { enabled: meta?.enabled === true });
    if (meta?.enabled) await refreshSnapshot(account);
  }));
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  const logged = ['clearData', 'importBackup', 'exportBackup', 'setSettings', 'setAccountEnabled', 'xir:dom'].includes(msg.type);
  Promise.resolve().then(async () => {
    await migrateAccounts();
    if (msg.type.startsWith('xir:')) return h(msg, _sender);
    const ownOrigin = chrome.runtime.getURL?.('') || '';
    const isOwnExtensionPage = !_sender.tab || (
      ownOrigin && _sender.id === chrome.runtime.id && typeof _sender.url === 'string' && _sender.url.startsWith(ownOrigin)
    );
    if (!isOwnExtensionPage) return { error: '请从插件弹窗操作。' };
    const needsAccount = !['getState', 'setAccountEnabled', 'reloadActiveXTab'].includes(msg.type);
    if (needsAccount && (!msg.account || !await enabledAccount(msg.account))) return { error: '此账号尚未开启插件。' };
    return h(msg, _sender);
  }).then(async (result) => {
    if (logged) {
      const account = msg.account || result?.account;
      const patchKeys = msg.type === 'setSettings' && msg.patch && typeof msg.patch === 'object' ? Object.keys(msg.patch) : undefined;
      await record(msg.type, {
        ...(account ? { account } : {}),
        outcome: result?.error ? 'rejected' : 'accepted',
        ...(patchKeys ? { patchKeys } : {}),
        ...(msg.type === 'xir:dom' ? { broken: !!msg.broken } : {}),
      });
    }
    sendResponse(result);
  }, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});
