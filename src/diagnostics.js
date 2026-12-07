const PREFIX = 'diagnostics:';
const HOUR = 3_600_000;
export const DEBUG_LOG_HOURS = 72;
const KEEP = DEBUG_LOG_HOURS * HOUR; // 保留最近 72 小时，防止撑爆 chrome.storage.local 10 MB 配额
const MAX_PER_HOUR = 200;
const MAX_TOTAL = 2000;
const MAX_ARRAY_LEN = 48;
const MAX_STR_LEN = 600;
let writes = Promise.resolve();

function compactValue(val, depth = 0) {
  if (val === null || val === undefined || typeof val !== 'object') {
    return typeof val === 'string' && val.length > MAX_STR_LEN ? val.slice(0, MAX_STR_LEN) : val;
  }
  if (depth >= 4) return '[depth]';
  if (Array.isArray(val)) {
    return val.slice(0, MAX_ARRAY_LEN).map((item) => compactValue(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v === undefined) continue;
    out[k] = compactValue(v, depth + 1);
  }
  return out;
}

async function isDebugLogEnabled(account) {
  if (account) {
    const key = `settings:${account}`;
    const stored = await chrome.storage.local.get(key);
    return stored?.[key]?.debugLog === true;
  }
  const stored = await chrome.storage.local.get('accounts');
  const accounts = stored?.accounts;
  if (!accounts || typeof accounts !== 'object') return false;
  const enabledKeys = Object.entries(accounts)
    .filter(([, acc]) => acc?.enabled)
    .map(([id]) => `settings:${id}`);
  if (!enabledKeys.length) return false;
  const settingsMap = await chrome.storage.local.get(enabledKeys);
  return enabledKeys.some((k) => settingsMap?.[k]?.debugLog === true);
}

// 调用方只传诊断字段。未开启 debugLog 时彻底零写入；日志失败不影响业务主流程。
export function record(event, fields) {
  const at = Date.now();
  const key = PREFIX + Math.floor(at / HOUR);
  const account = fields?.account;
  writes = writes.then(async () => {
    if (!(await isDebugLogEnabled(account))) return;
    const entry = compactValue({
      at,
      event,
      version: chrome.runtime.getManifest?.().version ?? null,
      ...fields,
    });
    const stored = await chrome.storage.local.get(key);
    const prev = Array.isArray(stored[key]) ? stored[key] : [];
    const next = [...prev, entry].slice(-MAX_PER_HOUR);
    await chrome.storage.local.set({ [key]: next });
  }).catch(() => {});
  return writes;
}

export async function readDiagnostics(account = null) {
  await writes;
  const cutoff = Date.now() - KEEP;
  const all = await chrome.storage.local.get(null);
  const expired = [];
  const buckets = [];
  for (const [key, entries] of Object.entries(all)) {
    if (!key.startsWith(PREFIX) || !Array.isArray(entries)) continue;
    const hourIdx = Number(key.slice(PREFIX.length));
    if (!Number.isFinite(hourIdx) || (hourIdx + 1) * HOUR <= cutoff) {
      expired.push(key);
      continue;
    }
    const valid = entries.filter((row) => row && row.at >= cutoff);
    if (!valid.length) expired.push(key);
    else buckets.push([hourIdx, key, valid]);
  }
  // 按时间从新到旧累计，超过总条数上限的更早分桶直接裁剪清理
  buckets.sort((a, b) => b[0] - a[0]);
  const rows = [];
  for (const [, key, valid] of buckets) {
    if (rows.length >= MAX_TOTAL) {
      expired.push(key);
      continue;
    }
    rows.push(...valid);
  }
  if (expired.length) await chrome.storage.local.remove(expired);
  const sorted = rows.sort((a, b) => b.at - a.at).slice(0, MAX_TOTAL);
  return account ? sorted.filter((row) => row?.account === account) : sorted;
}

/** 清空指定账号的诊断日志（用于清空账号数据或手动清空日志）。 */
export async function clearDiagnostics(account) {
  await writes;
  if (!account) return;
  const all = await chrome.storage.local.get(null);
  const removeKeys = [];
  const updates = {};
  for (const [key, entries] of Object.entries(all)) {
    if (!key.startsWith(PREFIX) || !Array.isArray(entries)) continue;
    const kept = entries.filter((row) => row?.account !== account);
    if (kept.length === entries.length) continue;
    if (!kept.length) removeKeys.push(key);
    else updates[key] = kept;
  }
  if (removeKeys.length) await chrome.storage.local.remove(removeKeys);
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}
