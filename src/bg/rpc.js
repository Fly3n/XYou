// 后台数据清理、备份恢复与消息路由表（内容脚本 xir:* 与弹窗 RPC，零主动网络请求）。
import { getEvents, putEvents, clearEvents, pruneEvents, kvGet, kvSet, kvRemove, keys, getSettings, DEFAULT_SETTINGS, OUT } from '../db.js';
import { replyPlaces, repliesOf, cleanRules, DAY_MS, WINDOWS, KEEP_DAYS } from '../rank.js';
import { readDiagnostics, clearDiagnostics, DEBUG_LOG_HOURS } from '../diagnostics.js';
import {
  now, accountForUser, tryAcquireBusy, releaseBusy,
  serial, updateCursor, board, refreshSnapshot,
} from './runtime.js';
import { senderAccount, activePage, pingPages, hasStaleActiveXTab, syncUpdateBadge, reloadActiveXTab, setAccountEnabled } from './accounts.js';
import { handleInboundTap } from './incremental.js';
import { handleOutboundTap, handleRepliesTap } from './outbound.js';
import { handleScheduledTap, handlePostEvent, handlePostsTap } from './scheduled.js';

export async function maybePrune(account) {
  const cur = await kvGet(keys.cursor(account), {});
  if (now() - (cur.lastPruneAt || 0) < DAY_MS) return; // 一天最多清一次
  const removed = (await pruneEvents(account, now() - KEEP_DAYS * DAY_MS)) + (await pruneEvents(account, now() - KEEP_DAYS * DAY_MS, OUT));
  await updateCursor(account, (c) => {
    c.lastPruneAt = now();
    if (removed) c.prunedAt = now();
  });
}

export async function clearData(account) {
  if (!tryAcquireBusy()) return { error: '正在处理本机数据，请稍后再清空。' };
  try {
    await clearEvents(account);
    await serial(() => kvRemove([
      keys.cursor(account), keys.snap(account), keys.alert(account),
      keys.domWarning(account), keys.scheduled(account), keys.lastPostAt(account),
    ]));
    await clearDiagnostics(account).catch(() => {});
    return { ok: true };
  } finally {
    releaseBusy();
  }
}

const BACKUP_FORMAT = 'xyou-backup';
const BACKUP_VERSION = 1;
const safeStr = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : '');
const safeNullableStr = (v, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const isValidId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
const isValidTs = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function sanitizeInboundEvent(e) {
  if (!e || typeof e !== 'object' || !isValidId(e.id) || !isValidId(e.actor_id) || !isValidTs(e.created_at)) return null;
  return {
    id: e.id,
    actor_id: e.actor_id,
    actor_handle: safeStr(e.actor_handle, 64),
    actor_name: safeStr(e.actor_name, 120),
    actor_avatar: safeStr(e.actor_avatar, 512),
    created_at: e.created_at,
    target_post_id: safeStr(e.target_post_id, 64),
    conversation_id: safeStr(e.conversation_id, 64),
    root_mine: typeof e.root_mine === 'boolean' ? e.root_mine : null,
    text: safeStr(e.text, 400),
  };
}

function sanitizeOutboundEvent(e) {
  if (!e || typeof e !== 'object' || !isValidId(e.id) || !isValidTs(e.created_at)) return null;
  return {
    ...(e.own === true ? { own: true } : {}),
    id: e.id,
    created_at: e.created_at,
    reply_to_id: safeStr(e.reply_to_id, 64),
    to_user_id: safeNullableStr(e.to_user_id, 64),
    root_user_id: safeNullableStr(e.root_user_id, 64),
    root_handle: safeNullableStr(e.root_handle, 64),
    conversation_id: safeStr(e.conversation_id, 64),
    text: safeStr(e.text, 400),
  };
}

export async function exportBackup(account) {
  const accounts = await kvGet(keys.accounts, {});
  const acc = accounts[account];
  if (!acc) return { error: '未找到该账号，无法生成备份。' };
  const stripAccount = ({ account: _a, ...rest }) => rest;
  const exportedAt = now();
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    exportedAtISO: new Date(exportedAt).toISOString(),
    _readme: {
      description: 'XYou (Reply Rank for X) 账号级全量备份：包含当前账号的规则设置与双向互动原始记录，可直接用于 XYou 恢复或交给 AI 分析。',
      rankingRule: '双向统计均仅计入直接评论主帖的第一层互动（inbound: root_mine===true 且 target_post_id===conversation_id；out: 非 own 且 reply_to_id===conversation_id）。',
      fields: {
        account: '备份所属 X 账号（userId 为 X 数字用户 ID，handle 为 @用户名）',
        settings: '弹窗榜单规则与页面显示开关配置',
        inbound: '别人对我的回复列表（id 帖子ID、actor_id/actor_handle/actor_name 回复者、created_at 毫秒时间戳、target_post_id/conversation_id 对话归属、root_mine 是否我的主帖、text 摘要）',
        out: '我发出的回复列表（id 帖子ID、created_at 毫秒时间戳、reply_to_id/conversation_id、root_user_id/root_handle 根帖作者、own=true 表示在我自己帖子下的自回复旁证、text 摘要）',
      },
    },
    account: { userId: acc.userId || '', handle: acc.handle || '' },
    settings: await getSettings(account),
    inbound: (await getEvents(account)).map(stripAccount),
    out: (await getEvents(account, OUT)).map(stripAccount),
  };
}

export async function importBackup(account, backup) {
  const accounts = await kvGet(keys.accounts, {});
  const target = accounts[account];
  if (!target) return { error: '未找到目标账号，请先为此账号开启 XYou。' };
  if (!backup || typeof backup !== 'object' || backup.format !== BACKUP_FORMAT || backup.version !== BACKUP_VERSION) {
    return { error: '备份文件格式不正确，请选择 XYou 导出的 JSON 备份文件。' };
  }
  if (!Array.isArray(backup.inbound) || !Array.isArray(backup.out)) {
    return { error: '备份文件缺少互动记录列表，无法恢复。' };
  }
  const srcUid = typeof backup.account?.userId === 'string' ? backup.account.userId.trim() : '';
  if (srcUid && target.userId && srcUid !== String(target.userId)) {
    const who = backup.account?.handle ? `@${backup.account.handle}` : `ID ${srcUid}`;
    return { error: `这份备份属于账号 ${who}，请先切换到对应账号再恢复。` };
  }
  const cleanIn = (Array.isArray(backup.inbound) ? backup.inbound : []).map(sanitizeInboundEvent).filter(Boolean);
  const cleanOut = (Array.isArray(backup.out) ? backup.out : []).map(sanitizeOutboundEvent).filter(Boolean);
  const cleanOutPublic = cleanOut.filter((e) => !e.own);
  const cleanOutOwn = cleanOut.filter((e) => e.own);
  if (!tryAcquireBusy()) return { error: '正在处理本机数据，请稍后再恢复备份。' };
  try {
    const inAdded = await putEvents(account, cleanIn);
    const outAdded = await putEvents(account, cleanOutPublic, OUT);
    await putEvents(account, cleanOutOwn, OUT);
    let settingsRestored = false;
    if (backup.settings && typeof backup.settings === 'object' && !Array.isArray(backup.settings)) {
      const next = cleanRules({ ...DEFAULT_SETTINGS, ...backup.settings });
      await serial(() => kvSet(keys.settings(account), next));
      settingsRestored = true;
    }
    await refreshSnapshot(account);
    return { ok: true, inTotal: cleanIn.length, inAdded, outTotal: cleanOutPublic.length, outAdded, settingsRestored };
  } finally {
    releaseBusy();
  }
}

export async function exportDebugLogs(account) {
  const accounts = await kvGet(keys.accounts, {});
  const acc = accounts[account];
  if (!acc) return { error: '未找到该账号，无法导出日志。' };
  const [settings, cursor, lastPostAt, scheduled, logs] = await Promise.all([
    getSettings(account),
    kvGet(keys.cursor(account), {}),
    kvGet(keys.lastPostAt(account), null),
    kvGet(keys.scheduled(account), null),
    readDiagnostics(account),
  ]);
  const exportedAt = now();
  return {
    format: 'xyou-debug-logs',
    version: 1,
    exportedAt,
    exportedAtISO: new Date(exportedAt).toISOString(),
    extensionVersion: chrome.runtime.getManifest?.().version ?? null,
    retentionHours: DEBUG_LOG_HOURS,
    account: { id: account, userId: acc.userId || '', handle: acc.handle || '' },
    settings,
    cursor,
    lastPostAt,
    scheduledSummary: scheduled
      ? {
        syncedAt: scheduled.syncedAt ?? null,
        itemsCount: Array.isArray(scheduled.items) ? scheduled.items.length : 0,
        recentSentCount: Array.isArray(scheduled.recentSent) ? scheduled.recentSent.length : 0,
        itemTimes: Array.isArray(scheduled.items) ? scheduled.items.map((x) => x.executeAt) : [],
        recentSentTimes: Array.isArray(scheduled.recentSent) ? scheduled.recentSent.map((x) => x.executeAt) : [],
      }
      : null,
    count: logs.length,
    logs,
  };
}

export const handlers = {
  // 内容脚本
  async 'xir:hello'(msg, sender) {
    const account = await senderAccount(msg, sender);
    if (!account) return { account: null };
    if (/^[A-Za-z0-9_]{1,15}$/.test(msg.handle || '')) {
      await serial(async () => {
        const accounts = await kvGet(keys.accounts, {});
        if (accounts[account]?.enabled && accounts[account].handle !== msg.handle) {
          accounts[account].handle = msg.handle;
          await kvSet(keys.accounts, accounts);
        }
      });
    }
    await refreshSnapshot(account);
    await syncUpdateBadge();
    return { account };
  },
  'xir:inbound:tap': handleInboundTap,
  'xir:replies:tap': handleRepliesTap,
  'xir:outbound:tap': handleOutboundTap,
  'xir:scheduled:tap': handleScheduledTap,
  'xir:postEvent': handlePostEvent,
  'xir:posts:tap': handlePostsTap,
  async 'xir:where'(msg, sender) {
    const { ids, convs } = msg;
    const account = await senderAccount(msg, sender);
    if (!account || !Array.isArray(ids)) return { places: {} };
    const safeConvs = convs && typeof convs === 'object' ? convs : undefined;
    return { places: replyPlaces(await getEvents(account), await getEvents(account, OUT), ids.slice(0, 200).map(String), safeConvs) };
  },
  async 'xir:dom'(msg, sender) {
    const account = await senderAccount(msg, sender);
    if (!account) return {};
    if (msg.broken) await kvSet(keys.domWarning(account), { at: now() });
    else await kvRemove(keys.domWarning(account));
    return {};
  },

  // 弹窗 RPC
  setAccountEnabled,
  reloadActiveXTab,
  async getState() {
    const registry = await kvGet(keys.accounts, {});
    const accounts = Object.fromEntries(Object.entries(registry).filter(([, a]) => a.enabled));
    const [page, pages, stalePage] = await Promise.all([activePage(), pingPages(), hasStaleActiveXTab()]);
    const activeKey = accountForUser(accounts, page?.userId);
    const active = page?.userId ? { userId: page.userId, handle: page.handle, account: activeKey } : null;
    const online = [...new Set(pages.map((p) => accountForUser(accounts, p.userId)).filter(Boolean))];
    return { accounts, active, online, stalePage };
  },
  async getAccountState({ account }) {
    const span = (rows) => rows.reduce((d, e) => ({ count: d.count + 1, from: Math.min(d.from ?? e.created_at, e.created_at), to: Math.max(d.to ?? e.created_at, e.created_at) }), { count: 0, from: null, to: null });
    const db = { in: span(await getEvents(account)), out: span((await getEvents(account, OUT)).filter((o) => !o.own)) };
    return {
      settings: await getSettings(account),
      cursor: await kvGet(keys.cursor(account), {}),
      alert: await kvGet(keys.alert(account)),
      db,
      domWarning: await kvGet(keys.domWarning(account)),
    };
  },
  async getBoard({ account }) {
    return board(account);
  },
  exportBackup: ({ account }) => exportBackup(account),
  importBackup: ({ account, backup }) => importBackup(account, backup),
  exportDebugLogs: ({ account }) => exportDebugLogs(account),
  async clearDebugLogs({ account }) {
    await clearDiagnostics(account);
    return { ok: true };
  },
  getReplies: async ({ account, actorId }) => repliesOf(await getEvents(account), actorId, await getSettings(account), now(), 50, await getEvents(account, OUT)),
  async setSettings({ account, patch }) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { error: '无效的设置参数。' };
    if ('windowDays' in patch && !WINDOWS.includes(patch.windowDays)) return { error: '榜单范围只能是 7 天、15 天、30 天、2 个月或 3 个月' };
    await serial(async () => {
      const merged = { ...(await getSettings(account)), ...patch };
      const next = cleanRules(merged);
      await kvSet(keys.settings(account), next);
    });
    await refreshSnapshot(account);
    return { ok: true };
  },
  async dismissAlert({ account }) {
    await kvRemove(keys.alert(account));
    return { ok: true };
  },
  clearData: ({ account }) => clearData(account),
};
