// 后台 Service Worker 入口：装配各领域模块并集中注册 Chrome 事件监听（零主动请求）。
import { record, readDiagnostics } from './diagnostics.js';
import { TICK_ALARM, enabledAccounts, enabledAccount, refreshSnapshot } from './bg/runtime.js';
import { migrateAccounts, syncUpdateBadge } from './bg/accounts.js';
import { maybePrune, handlers } from './bg/rpc.js';

async function ensureTick() {
  await migrateAccounts();
  if (!(await chrome.alarms.get(TICK_ALARM))) await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 30 });
  await syncUpdateBadge();
}

chrome.runtime.onInstalled.addListener(ensureTick);
chrome.runtime.onStartup.addListener(ensureTick);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await migrateAccounts();
  if (alarm.name !== TICK_ALARM) return;
  await readDiagnostics().catch(() => {});
  await Promise.allSettled((await enabledAccounts()).map(async ([account]) => {
    await maybePrune(account);
    await refreshSnapshot(account);
  }));
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  const logged = ['clearData', 'importBackup'].includes(msg.type);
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
    if (logged) await record(msg.type, { account: msg.account, outcome: result?.error ? 'rejected' : 'accepted' });
    sendResponse(result);
  }, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});
