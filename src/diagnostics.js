const PREFIX = 'diagnostics:';
const HOUR = 3_600_000;
export const DEBUG_LOG_HOURS = 72;
const KEEP = DEBUG_LOG_HOURS * HOUR; // 保留最近 72 小时，防止撑爆 chrome.storage.local 10 MB 配额
const MAX_PER_CHUNK = 25; // 小分块写入，将单小时 O(200^2) 写放大压低 8 倍
const MAX_CHUNKS_PER_HOUR = 8; // 8 * 25 = 每小时上限 200 条
const MAX_TOTAL = 2000;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024; // 调试日志总预算上限 2 MB，防止挤占 chrome.storage.local 10 MB 业务配额
const MAX_ARRAY_LEN = 48;
const MAX_STR_LEN = 600;
let writes = Promise.resolve();
let activeHour = -1;
let activeChunk = 0;

function parseDiagKey(key) {
  if (!key.startsWith(PREFIX)) return null;
  const rest = key.slice(PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon < 0) {
    const hourIdx = Number(rest);
    return Number.isFinite(hourIdx) ? { hourIdx, chunkIdx: 0 } : null;
  }
  const hourIdx = Number(rest.slice(0, colon));
  const chunkIdx = Number(rest.slice(colon + 1));
  return Number.isFinite(hourIdx) && Number.isFinite(chunkIdx) ? { hourIdx, chunkIdx } : null;
}

const chunkKey = (hourIdx, chunkIdx) => `${PREFIX}${hourIdx}:${chunkIdx}`;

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
  const hourIdx = Math.floor(at / HOUR);
  const account = fields?.account;
  writes = writes.then(async () => {
    if (!(await isDebugLogEnabled(account))) return;
    const entry = compactValue({
      at,
      event,
      version: chrome.runtime.getManifest?.().version ?? null,
      ...fields,
    });
    if (hourIdx !== activeHour) {
      activeHour = hourIdx;
      activeChunk = 0;
    }
    let key = chunkKey(hourIdx, activeChunk);
    let stored = await chrome.storage.local.get(key);
    let prev = Array.isArray(stored[key]) ? stored[key] : [];
    // 若当前分块已满且未达单小时分块上限，向前滚到下一个空分块（兼容 SW 重启后接着写）
    while (prev.length >= MAX_PER_CHUNK && activeChunk < MAX_CHUNKS_PER_HOUR - 1) {
      activeChunk++;
      key = chunkKey(hourIdx, activeChunk);
      stored = await chrome.storage.local.get(key);
      prev = Array.isArray(stored[key]) ? stored[key] : [];
    }
    const next = [...prev, entry].slice(-MAX_PER_CHUNK);
    await chrome.storage.local.set({ [key]: next });
    if (prev.length === 0) await trimDiagnosticsLocked();
  }).catch(() => {});
  return writes;
}

async function listDiagnosticKeys() {
  if (typeof chrome.storage.local.getKeys === 'function') {
    const allKeys = await chrome.storage.local.getKeys();
    return allKeys.filter((k) => k.startsWith(PREFIX));
  }
  const all = await chrome.storage.local.get(null);
  return Object.keys(all).filter((k) => k.startsWith(PREFIX));
}

/** 12 小时维护闹钟调用：若不存在任何诊断日志键则零全库读取直接返回。 */
export async function pruneDiagnosticsIfNeeded() {
  const diagKeys = await listDiagnosticKeys();
  if (!diagKeys.length) return;
  await readDiagnostics();
}

export async function readDiagnostics(account = null) {
  await writes;
  return trimDiagnosticsLocked(account);
}

async function trimDiagnosticsLocked(account = null) {
  const cutoff = Date.now() - KEEP;
  const diagKeys = await listDiagnosticKeys();
  if (!diagKeys.length) return [];
  const all = await chrome.storage.local.get(diagKeys);
  const expired = [];
  const buckets = [];
  for (const [key, entries] of Object.entries(all)) {
    const parsed = parseDiagKey(key);
    if (!parsed || !Array.isArray(entries)) continue;
    const { hourIdx, chunkIdx } = parsed;
    if ((hourIdx + 1) * HOUR <= cutoff) {
      expired.push(key);
      continue;
    }
    const valid = entries.filter((row) => row && row.at >= cutoff);
    if (!valid.length) expired.push(key);
    else buckets.push([hourIdx, chunkIdx, key, valid]);
  }
  // 按时间从新到旧累计，超过总条数或总字节预算（2 MB）的更早分块直接裁剪清理
  buckets.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const rows = [];
  let totalBytes = 0;
  for (const [, , key, valid] of buckets) {
    const chunkBytes = JSON.stringify(valid).length;
    if (rows.length >= MAX_TOTAL || (rows.length > 0 && totalBytes + chunkBytes > MAX_TOTAL_BYTES)) {
      expired.push(key);
      continue;
    }
    totalBytes += chunkBytes;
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
  const diagKeys = await listDiagnosticKeys();
  if (!diagKeys.length) return;
  const all = await chrome.storage.local.get(diagKeys);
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
  activeHour = -1;
  activeChunk = 0;
}
