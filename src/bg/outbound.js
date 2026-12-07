// 我回别人：纯旁听浏览器发评论与本人主页回复栏响应，零主动请求入库。
import { putEvents, kvGet, kvSet, keys, getSettings, OUT } from '../db.js';
import { record } from '../diagnostics.js';
import { parseCreatedReply, parseMyReplies, repliesTapTargetUserId, repliesTapHasCursor, ParseError } from '../x/parser.js';
import { now, serial, updateCursor, refreshSnapshot } from './runtime.js';
import { senderAccount } from './accounts.js';

/** 旁听浏览器发回复响应，实时写入 OUT。 */
export async function handleOutboundTap(msg, sender) {
  const account = await senderAccount(msg, sender);
  const { text } = msg;
  if (!account || typeof text !== 'string' || text.length > 8_000_000) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    await record('outbound_tap_unmatched', { account, reason: 'invalid_json' });
    return {};
  }
  const me = (await kvGet(keys.accounts, {}))[account];
  if (!me?.enabled) return {};
  const parsed = parseCreatedReply(body, me);
  if (!parsed.ok) {
    const dataKeys = body?.data && typeof body.data === 'object' ? Object.keys(body.data).slice(0, 8) : [];
    await record('outbound_tap_unmatched', { account, reason: parsed.reason, ...(dataKeys.length ? { dataKeys } : {}) });
    return {};
  }
  if (!parsed.event) {
    // 原创/引用主帖（非回复）在发帖排期开启时刷新刚发帖缓冲，不受「旁听收集 [我回别人]」回复开关影响
    const showSchedule = !!(await getSettings(account)).showSchedule;
    let updatedLastPostAt = false;
    let lastPostAt = null;
    if (parsed.reason === 'not_reply' && showSchedule) {
      const ts = now();
      updatedLastPostAt = await serial(async () => {
        const prev = await kvGet(keys.lastPostAt(account), 0);
        if (ts < prev) return false;
        await kvSet(keys.lastPostAt(account), ts);
        return true;
      });
      if (updatedLastPostAt) lastPostAt = ts;
    }
    await record('outbound_post_tap', {
      account,
      reason: parsed.reason || 'no_event',
      showSchedule,
      updatedLastPostAt,
      ...(lastPostAt ? { lastPostAt } : {}),
    });
    return {};
  }
  const settings = await getSettings(account);
  if (!settings.tapOutEnabled) {
    await record('outbound_tap_skipped', { account, reason: 'tap_disabled', postId: parsed.event.id });
    return { skipped: 'tap_disabled' };
  }
  let added;
  try {
    added = await putEvents(account, [parsed.event], OUT);
  } catch {
    await record('save_failed', { account, mode: 'outbound_tap', source: 'create_tweet', postId: parsed.event.id });
    return { ok: false };
  }
  const firstOutTap = await updateCursor(account, (cur) => {
    const first = !cur.outLastTapAt;
    cur.outLastTapAt = now();
    cur.outLastTapCounts = { read: 1, added, source: 'create_tweet' };
    return first;
  });
  await record('outbound_tap', {
    account,
    postId: parsed.event.id,
    own: !!parsed.event.own,
    direct: parsed.event.reply_to_id === parsed.event.conversation_id,
    added,
  });
  if (added > 0 || firstOutTap) await refreshSnapshot(account).catch(() => {});
  return { ok: true, added };
}

/** 旁听本人个人主页「回复」栏响应，零请求写入 OUT（浏览他人主页静默跳过）。 */
export async function handleRepliesTap(msg, sender) {
  const account = await senderAccount(msg, sender);
  const { url, status, text } = msg;
  if (!account || typeof text !== 'string' || text.length > 8_000_000) return {};
  const me = (await kvGet(keys.accounts, {}))[account];
  if (!me?.enabled) return {};
  const settings = await getSettings(account);
  if (!settings.tapOutEnabled) {
    await record('outbound_replies_tap_skipped', { account, source: 'replies_tap', tabId: sender?.tab?.id ?? null, reason: 'tap_disabled' });
    return { skipped: 'tap_disabled' };
  }
  const tabId = sender?.tab?.id ?? null;
  const targetUserId = repliesTapTargetUserId(url);
  if (targetUserId && me.userId && targetUserId !== me.userId) {
    await record('outbound_replies_tap_skipped', { account, source: 'replies_tap', tabId, reason: 'other_user' });
    return { skipped: 'other_user' };
  }
  if (!targetUserId) {
    await record('outbound_replies_tap_skipped', { account, source: 'replies_tap', tabId, reason: 'missing_target_user' });
    return { ok: false, skipped: true };
  }
  const validStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  const hasCursor = repliesTapHasCursor(url);
  if (validStatus && (validStatus < 200 || validStatus >= 300)) {
    await record('outbound_replies_tap_skipped', {
      account, source: 'replies_tap', tabId, hasCursor, status: validStatus, reason: 'http_status',
    });
    return { ok: false, skipped: true };
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    await record('outbound_replies_tap_failed', {
      account, source: 'replies_tap', tabId, hasCursor, status: validStatus, category: 'invalid_json',
    });
    return { ok: false };
  }
  let parsed;
  try {
    parsed = parseMyReplies(body, me);
  } catch (e) {
    await record('outbound_replies_tap_failed', {
      account, source: 'replies_tap', tabId, hasCursor, status: validStatus,
      category: e instanceof ParseError ? 'unexpected_payload' : 'parser_exception',
      reason: String(e?.message || e).slice(0, 200),
    });
    return { ok: false };
  }
  let added;
  try {
    added = await putEvents(account, parsed.events, OUT);
  } catch {
    await record('save_failed', { account, mode: 'outbound_replies_tap', source: 'replies_tap', tabId });
    return { ok: false };
  }
  const ownCount = parsed.events.filter((e) => e.own).length;
  const directCount = parsed.events.filter((e) => !e.own && e.reply_to_id === e.conversation_id).length;
  const firstOutTap = await updateCursor(account, (cur) => {
    const first = !cur.outLastTapAt;
    cur.outLastTapAt = now();
    cur.outLastTapCounts = { read: parsed.events.length, added, source: 'replies_timeline' };
    return first;
  });
  await record('outbound_replies_tap', {
    account, source: 'replies_tap', tabId, hasCursor,
    parsed: parsed.events.length,
    direct: directCount,
    own: ownCount,
    added,
    deduped: parsed.events.length - added,
    newestAt: parsed.newestTs,
    oldestAt: parsed.oldestTs,
    more: !!parsed.bottomCursor,
  });
  if (added > 0 || firstOutTap) await refreshSnapshot(account).catch(() => {});
  return { ok: true, added, parsed: parsed.events.length };
}
