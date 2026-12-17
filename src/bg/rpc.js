// 后台数据清理、备份恢复与消息路由表（内容脚本 xir:* 与弹窗 RPC，零主动网络请求）。
import { getEvents, putEvents, clearEvents, pruneEvents, kvGet, kvSet, kvRemove, keys, getSettings, DEFAULT_SETTINGS, OUT } from '../db.js';
import { replyPlaces, repliesOf, cleanRules, hasBoardFilter, DAY_MS, WINDOWS, KEEP_DAYS } from '../rank.js';
import { readDiagnostics, clearDiagnostics, DEBUG_LOG_HOURS } from '../diagnostics.js';
import {
  now, accountForUser, tryAcquireBusy, releaseBusy,
  serial, updateCursor, board, refreshSnapshot, mergeUserMeta,
} from './runtime.js';
import { senderAccount, inspectXTabs, syncUpdateBadge, reloadActiveXTab, setAccountEnabled } from './accounts.js';
import { handleInboundTap } from './incremental.js';
import { handleOutboundTap, handleRepliesTap } from './outbound.js';
import { handleScheduledTap, handlePostEvent, handlePostsTap, reconcileScheduled } from './scheduled.js';

export async function maybePrune(account, { enabled = true } = {}) {
  const cur = await kvGet(keys.cursor(account), {});
  const ts = now();
  if (ts - (cur.lastPruneAt || 0) < DAY_MS) return; // 一天最多清一次
  const cutoff = ts - KEEP_DAYS * DAY_MS;
  const removed = (await pruneEvents(account, cutoff)) + (await pruneEvents(account, cutoff, OUT));
  await serial(async () => {
    // 清理超 90 天的关系/蓝 V 缓存
    const meta = await kvGet(keys.userMeta(account));
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      let metaChanged = false;
      const nextMeta = {};
      for (const [uid, entry] of Object.entries(meta)) {
        if (entry && typeof entry === 'object' && (!entry.at || entry.at >= cutoff)) {
          nextMeta[uid] = entry;
        } else {
          metaChanged = true;
        }
      }
      if (metaChanged) {
        if (Object.keys(nextMeta).length) await kvSet(keys.userMeta(account), nextMeta);
        else await kvRemove(keys.userMeta(account));
      }
    }
    // 清理超 24 小时的过期排期历史摘要
    const sched = await kvGet(keys.scheduled(account));
    if (sched && typeof sched === 'object') {
      const reconciled = reconcileScheduled(sched, null, ts, { full: false });
      const prevItems = Array.isArray(sched.items) ? sched.items : [];
      const prevSent = Array.isArray(sched.recentSent) ? sched.recentSent : [];
      if (!reconciled.items.length && !reconciled.recentSent.length && (!sched.syncedAt || sched.syncedAt < cutoff)) {
        await kvRemove(keys.scheduled(account));
      } else if (reconciled.items.length !== prevItems.length || reconciled.recentSent.length !== prevSent.length) {
        await kvSet(keys.scheduled(account), { ...reconciled, syncedAt: sched.syncedAt || 0 });
      }
    }
    // 已停用账号不再需要页面快照，清理避免长期残留旧排行信息
    if (!enabled) {
      await kvRemove(keys.snap(account));
    }
  });
  await updateCursor(account, (c) => {
    c.lastPruneAt = ts;
    if (removed) c.prunedAt = ts;
  });
}

export async function clearData(account) {
  if (!tryAcquireBusy()) return { error: '正在处理本机数据，请稍后再清空。' };
  try {
    await clearEvents(account);
    await serial(() => kvRemove([
      keys.cursor(account), keys.snap(account), keys.alert(account),
      keys.domWarning(account), keys.scheduled(account), keys.lastPostAt(account),
      keys.userMeta(account),
    ]));
    await clearDiagnostics(account).catch(() => {});
    await refreshSnapshot(account).catch(() => {});
    return { ok: true };
  } finally {
    releaseBusy();
  }
}

const BACKUP_FORMAT = 'xyou-backup';
const BACKUP_VERSION = 1;
const safeStr = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : '');
const safeNullableStr = (v, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const safeAvatarUrl = (v) => (typeof v === 'string' && /^https:\/\/(?:pbs|abs)\.twimg\.com\/[^\s"'<>]{1,480}$/.test(v) ? v : '');
const isValidId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
const isValidTs = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function sanitizeInboundEvent(e) {
  if (!e || typeof e !== 'object' || !isValidId(e.id) || !isValidId(e.actor_id) || !isValidTs(e.created_at)) return null;
  return {
    id: e.id,
    actor_id: e.actor_id,
    actor_handle: safeStr(e.actor_handle, 64),
    actor_name: safeStr(e.actor_name, 120),
    actor_avatar: safeAvatarUrl(e.actor_avatar),
    ...(typeof e.blue_verified === 'boolean' ? { blue_verified: e.blue_verified } : {}),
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

function sanitizeAiTagEntry(e, fallbackId = '') {
  if (!e || typeof e !== 'object') return null;
  const userId = String(e.userId || fallbackId || '').trim();
  if (!/^\d{1,32}$/.test(userId)) return null;
  const handle = safeStr(String(e.handle || '').replace(/^@/, ''), 64);
  const name = safeStr(e.name || handle, 120);
  const taggedAt = isValidTs(e.taggedAt) ? e.taggedAt : now();
  return { userId, handle, name, taggedAt };
}

function sanitizeAiTagsMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const entry = sanitizeAiTagEntry(v, k);
    if (entry) out[entry.userId] = entry;
  }
  return out;
}

export async function setAiTagEntry(account, { targetUserId, handle = '', name = '', tagged }) {
  const uid = String(targetUserId || '').trim();
  if (!/^\d{1,32}$/.test(uid)) return { error: '缺少有效的 X 数字用户 ID，无法标记。' };
  const cleanHandle = safeStr(String(handle || '').replace(/^@/, ''), 64);
  const cleanName = safeStr(name || cleanHandle, 120);
  let nextTagged = false;
  let nextMap = {};
  let entry = null;
  await serial(async () => {
    const map = sanitizeAiTagsMap(await kvGet(keys.aiTags(account), {}));
    const exists = Boolean(map[uid]);
    nextTagged = typeof tagged === 'boolean' ? tagged : !exists;
    if (nextTagged) {
      const prev = map[uid];
      entry = {
        userId: uid,
        handle: cleanHandle || prev?.handle || '',
        name: cleanName || prev?.name || cleanHandle || prev?.handle || '',
        taggedAt: prev?.taggedAt || now(),
      };
      map[uid] = entry;
    } else {
      delete map[uid];
    }
    nextMap = map;
    await kvSet(keys.aiTags(account), map);
  });
  await refreshSnapshot(account);
  return { ok: true, tagged: nextTagged, entry, aiTags: nextMap };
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
        aiTags: '手动标记的 AI 账号本机名单（以 X 数字用户 ID 为键，含 handle/name/taggedAt）',
        inbound: '别人对我的回复列表（id 帖子ID、actor_id/actor_handle/actor_name 回复者、created_at 毫秒时间戳、target_post_id/conversation_id 对话归属、root_mine 是否我的主帖、text 摘要）',
        out: '我发出的回复列表（id 帖子ID、created_at 毫秒时间戳、reply_to_id/conversation_id、root_user_id/root_handle 根帖作者、own=true 表示在我自己帖子下的自回复旁证、text 摘要）',
      },
    },
    account: { userId: acc.userId || '', handle: acc.handle || '' },
    settings: await getSettings(account),
    aiTags: sanitizeAiTagsMap(await kvGet(keys.aiTags(account), {})),
    inbound: (await getEvents(account)).map(stripAccount),
    out: (await getEvents(account, OUT)).map(stripAccount),
  };
}

export async function importBackup(account, backup, { allowMissingAccountId = false } = {}) {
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
  if (!srcUid && target.userId && !allowMissingAccountId) {
    return {
      needsConfirm: true,
      reason: 'missing_account_id',
      error: '这份备份缺少账号 ID，无法核实归属。请确认属于当前账号后再合并。',
    };
  }
  const rawIn = Array.isArray(backup.inbound) ? backup.inbound : [];
  const rawOut = Array.isArray(backup.out) ? backup.out : [];
  const cleanIn = rawIn.map(sanitizeInboundEvent).filter(Boolean);
  const cleanOut = rawOut.map(sanitizeOutboundEvent).filter(Boolean);
  const inSkipped = rawIn.length - cleanIn.length;
  const outSkipped = rawOut.length - cleanOut.length;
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
    let aiTagsAdded = 0;
    if (backup.aiTags && typeof backup.aiTags === 'object' && !Array.isArray(backup.aiTags)) {
      const incoming = sanitizeAiTagsMap(backup.aiTags);
      if (Object.keys(incoming).length) {
        await serial(async () => {
          const current = sanitizeAiTagsMap(await kvGet(keys.aiTags(account), {}));
          for (const [uid, entry] of Object.entries(incoming)) {
            if (!current[uid]) {
              current[uid] = entry;
              aiTagsAdded++;
            } else {
              current[uid] = {
                userId: uid,
                handle: current[uid].handle || entry.handle,
                name: current[uid].name || entry.name,
                taggedAt: current[uid].taggedAt || entry.taggedAt,
              };
            }
          }
          await kvSet(keys.aiTags(account), current);
        });
      }
    }
    await refreshSnapshot(account);
    return { ok: true, inTotal: cleanIn.length, inAdded, inSkipped, outTotal: cleanOutPublic.length, outAdded, outSkipped, settingsRestored, aiTagsAdded };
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
    const badgeText = await chrome.action?.getBadgeText?.({}).catch(() => '');
    if (badgeText === '↻') await syncUpdateBadge();
    return { account };
  },
  'xir:inbound:tap': handleInboundTap,
  'xir:replies:tap': handleRepliesTap,
  'xir:outbound:tap': handleOutboundTap,
  'xir:scheduled:tap': handleScheduledTap,
  'xir:postEvent': handlePostEvent,
  'xir:posts:tap': handlePostsTap,
  async 'xir:userMeta'(msg, sender) {
    const account = await senderAccount(msg, sender);
    if (!account || !Array.isArray(msg.items)) return { updated: 0 };
    const res = await mergeUserMeta(account, msg.items.slice(0, 200), { onlyKnown: true });
    if (res.updated > 0 && hasBoardFilter(await getSettings(account))) {
      await refreshSnapshot(account).catch(() => {});
    }
    return res;
  },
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
  async 'xir:aiTag:toggle'(msg, sender) {
    const account = await senderAccount(msg, sender);
    if (!account) return { error: '当前账号未启用 XYou。' };
    return setAiTagEntry(account, {
      targetUserId: msg.targetUserId,
      handle: msg.handle,
      name: msg.name,
      tagged: typeof msg.tagged === 'boolean' ? msg.tagged : undefined,
    });
  },

  // 弹窗 RPC
  setAccountEnabled,
  reloadActiveXTab,
  async getState() {
    const registry = await kvGet(keys.accounts, {});
    const accounts = Object.fromEntries(Object.entries(registry).filter(([, a]) => a.enabled));
    const { active: page, pages, stalePage, activeStale } = await inspectXTabs();
    const activeKey = accountForUser(accounts, page?.userId);
    const active = page?.userId ? { userId: page.userId, handle: page.handle, account: activeKey } : null;
    const online = [...new Set(pages.map((p) => accountForUser(accounts, p.userId)).filter(Boolean))];
    return { accounts, active, online, stalePage, activeStale };
  },
  async getAccountState({ account }) {
    const span = (rows) => rows.reduce((d, e) => ({ count: d.count + 1, from: Math.min(d.from ?? e.created_at, e.created_at), to: Math.max(d.to ?? e.created_at, e.created_at) }), { count: 0, from: null, to: null });
    const db = { in: span(await getEvents(account)), out: span((await getEvents(account, OUT)).filter((o) => !o.own)) };
    return {
      settings: await getSettings(account),
      cursor: await kvGet(keys.cursor(account), {}),
      alert: await kvGet(keys.alert(account)),
      aiTags: sanitizeAiTagsMap(await kvGet(keys.aiTags(account), {})),
      db,
      domWarning: await kvGet(keys.domWarning(account)),
    };
  },
  async getBoard({ account }) {
    return board(account);
  },
  exportBackup: ({ account }) => exportBackup(account),
  importBackup: ({ account, backup, allowMissingAccountId }) => importBackup(account, backup, { allowMissingAccountId: allowMissingAccountId === true }),
  exportDebugLogs: ({ account }) => exportDebugLogs(account),
  async clearDebugLogs({ account }) {
    await clearDiagnostics(account);
    return { ok: true };
  },
  getReplies: async ({ account, actorId }) => repliesOf(await getEvents(account), actorId, await getSettings(account), now(), 50, await getEvents(account, OUT)),
  setAiTag: ({ account, targetUserId, handle, name, tagged }) => setAiTagEntry(account, { targetUserId, handle, name, tagged }),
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
