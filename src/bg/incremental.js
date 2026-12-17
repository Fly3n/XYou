// 别人回我：纯旁听浏览器通知页 / 提及页响应，零主动请求入库。
import { putEventsDetailed, kvGet, kvSet, kvRemove, keys, getSettings } from '../db.js';
import { hasBoardFilter } from '../rank.js';
import { record } from '../diagnostics.js';
import { parseNotificationsTap, notificationsTapMeta, ParseError, idGt } from '../x/parser.js';
import { now, updateCursor, refreshSnapshot, mergeUserMeta } from './runtime.js';
import { senderAccount } from './accounts.js';

/** 旁听浏览器通知页 / 提及页响应，零请求写入入站库并记录精简诊断。 */
export async function handleInboundTap(msg, sender) {
  const account = await senderAccount(msg, sender);
  const { url, status, text } = msg;
  if (!account || typeof text !== 'string' || text.length > 8_000_000) return {};
  const settings = await getSettings(account);
  if (!settings.tapInEnabled) {
    await record('inbound_tap_skipped', { account, source: 'notifications_tap', tabId: sender?.tab?.id ?? null, reason: 'tap_disabled' });
    return { skipped: 'tap_disabled' };
  }
  const tabId = sender?.tab?.id ?? null;
  const validStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  const { timeline, hasCursor } = notificationsTapMeta(url);
  const me = (await kvGet(keys.accounts, {}))[account];
  if (!me?.enabled) return {};
  if (validStatus && (validStatus < 200 || validStatus >= 300)) {
    await record('inbound_tap_skipped', {
      account, source: 'notifications_tap', tabId, timeline, hasCursor, status: validStatus, reason: 'http_status',
    });
    return { ok: false, skipped: true };
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    await record('inbound_tap_failed', {
      account, source: 'notifications_tap', tabId, timeline, hasCursor, status: validStatus, category: 'invalid_json',
    });
    return { ok: false };
  }
  const decisions = [];
  let parsed;
  try {
    parsed = parseNotificationsTap(body, me, {
      timeline,
      inspect: (id, reason) => {
        decisions.push({ postId: typeof id === 'string' && /^\d{1,24}$/.test(id) ? id : null, reason });
      },
    });
  } catch (e) {
    await record('inbound_tap_failed', {
      account, source: 'notifications_tap', tabId, timeline, hasCursor, status: validStatus,
      category: e instanceof ParseError ? 'unexpected_payload' : 'parser_exception',
      reason: String(e?.message || e).slice(0, 200),
      decisions,
    });
    await kvSet(keys.alert(account), {
      code: 'inbound_tap_failed',
      at: now(),
      message: '通知页返回结构异常，暂未能解析新回复（可能是 X 改版）。',
    }).catch(() => {});
    return { ok: false };
  }
  let added;
  let updated;
  try {
    ({ added, updated } = await putEventsDetailed(account, parsed.events));
  } catch {
    await record('save_failed', { account, mode: 'inbound_tap', source: 'notifications_tap', tabId, timeline, decisions });
    await kvSet(keys.alert(account), {
      code: 'save_failed',
      at: now(),
      message: '本机保存互动记录失败，请检查浏览器存储空间。',
    }).catch(() => {});
    return { ok: false };
  }
  let metaUpdated = 0;
  if (parsed.userMeta?.length) {
    ({ updated: metaUpdated = 0 } = await mergeUserMeta(account, parsed.userMeta).catch(() => ({ updated: 0 })));
  }
  const existingAlert = await kvGet(keys.alert(account));
  if (existingAlert?.code === 'inbound_tap_failed' || existingAlert?.code === 'save_failed') {
    await kvRemove(keys.alert(account)).catch(() => {});
  }
  const tapAt = now();
  await updateCursor(account, (cur) => {
    cur.inLastTapAt = tapAt;
    cur.inLastTapCounts = { read: parsed.events.length, added, timeline };
    if (parsed.newestId && (!cur.newestId || idGt(parsed.newestId, cur.newestId))) cur.newestId = parsed.newestId;
    if (parsed.oldestTs && (!cur.earliestTs || parsed.oldestTs < cur.earliestTs)) cur.earliestTs = parsed.oldestTs;
  });
  await record('inbound_tap', {
    account, source: 'notifications_tap', tabId, timeline, hasCursor,
    entries: parsed.entryIds.length,
    nonTweetEntries: parsed.nonTweetEntries,
    nonTweetKinds: parsed.nonTweetKinds,
    parsed: parsed.events.length,
    added,
    updated,
    deduped: parsed.events.length - added,
    newestAt: parsed.newestTs,
    oldestAt: parsed.oldestTs,
    more: !!parsed.bottomCursor,
    decisions,
  });
  if (added > 0 || updated > 0 || (metaUpdated > 0 && hasBoardFilter(settings))) {
    await refreshSnapshot(account).catch(() => {});
  }
  return { ok: true, added, updated, parsed: parsed.events.length, timeline };
}
