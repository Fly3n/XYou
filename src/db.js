// 存储层：互动事件放 IndexedDB（别人对我的回复、我在别人帖子下的回复各一个表），按账号隔离；小状态放 chrome.storage.local。

import { DEFAULT_RULES, cleanRules } from './rank.js';

const DB_NAME = 'xir';
const DB_VERSION = 3; // 3：为 events/out 增加 [account, created_at] 复合索引加速 90 天清理
const TIME_INDEX = 'by_account_time';
const PUT_CHUNK_SIZE = 1000;
const STORE = 'events'; // 别人对我的回复
export const OUT = 'out'; // 我在别人帖子下的回复
let dbPromise;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const tx = req.transaction;
      // 主键 [account, id]：同一互动 ID 在同一账号下只存一条，去重靠它
      for (const name of [STORE, OUT]) {
        const store = db.objectStoreNames.contains(name)
          ? tx.objectStore(name)
          : db.createObjectStore(name, { keyPath: ['account', 'id'] });
        if (!store.indexNames.contains(TIME_INDEX)) {
          store.createIndex(TIME_INDEX, ['account', 'created_at']);
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const accountRange = (account) => IDBKeyRange.bound([account, ''], [account, '￿']);

// 整表读的结果缓存在内存里（Service Worker 活着的这一阵）：算一次榜、弹窗打开一次、通知页问一次归属，
// 都要把整张表读一遍，同一份数据没变时不必反复读。写入、清理、清空时作废。
// 返回的数组是冻结的、和别处共用，调用方不能改它（要排序先复制）。
const cache = new Map(); // `${表名}\n${账号}` -> Promise<rows>
const cacheKey = (account, name) => `${name}\n${account}`;
const forget = (account, names) => names.forEach((n) => cache.delete(cacheKey(account, n)));

/** 写入事件，返回 { added, updated }：内容完全未变时跳过写库也不清缓存，补齐新字段或异常中断时立即失效缓存。 */
export async function putEventsDetailed(account, events, name = STORE) {
  if (!events.length) return { added: 0, updated: 0 };
  try {
    const result = await putRows(account, events, name);
    if (result.added > 0 || result.updated > 0) forget(account, [name]);
    return result;
  } catch (err) {
    forget(account, [name]);
    throw err;
  }
}

/** 写入事件，返回其中新增（此前不存在）的条数。 */
export async function putEvents(account, events, name = STORE) {
  return (await putEventsDetailed(account, events, name)).added;
}

function sameRecord(a, b) {
  if (!a || !b) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(b, k) || a[k] !== b[k]) return false;
  }
  return true;
}

async function putRows(account, events, name) {
  // 同一批次内若出现重复 ID，先按 mergeKnown 合并去重，避免重复计数或同批后项空值覆盖前项已知事实
  const deduped = new Map();
  for (const e of events) {
    const row = { ...e, account };
    const prev = deduped.get(e.id);
    deduped.set(e.id, prev ? mergeKnown(prev, row) : row);
  }
  const db = await open();
  const rows = [...deduped.values()];
  let added = 0;
  let updated = 0;
  // 大批量导入（如恢复数万条备份）按 PUT_CHUNK_SIZE 分事务写入，防止单事务内存峰值与超时
  for (let offset = 0; offset < rows.length; offset += PUT_CHUNK_SIZE) {
    const chunk = rows.slice(offset, offset + PUT_CHUNK_SIZE);
    const tx = db.transaction(name, 'readwrite');
    const store = tx.objectStore(name);
    for (const row of chunk) {
      const get = store.get([account, row.id]);
      get.onsuccess = () => {
        const previous = get.result;
        if (previous === undefined) {
          added++;
          store.put(row);
          return;
        }
        const merged = mergeKnown(previous, row);
        if (!sameRecord(previous, merged)) {
          updated++;
          store.put(merged);
        }
      };
    }
    const prevAdded = added;
    const prevUpdated = updated;
    await done(tx);
    if (added > prevAdded || updated > prevUpdated) forget(account, [name]);
  }
  return { added, updated };
}

/** 重读同一条时保留已知事实，别让新响应里的 null / 空串覆盖掉根帖归属和正文。 */
function mergeKnown(previous, incoming) {
  if (!previous) return incoming;
  const merged = { ...previous };
  for (const [key, value] of Object.entries(incoming)) {
    const known = value !== null && value !== undefined && value !== '';
    if (known || merged[key] === null || merged[key] === undefined || merged[key] === '') merged[key] = value;
  }
  return merged;
}

/** 该账号在这张表里的全部事件。结果冻结、共用，不要改。 */
export function getEvents(account, name = STORE) {
  const k = cacheKey(account, name);
  if (!cache.has(k)) {
    const p = readAll(account, name).then(Object.freeze);
    p.catch(() => cache.get(k) === p && cache.delete(k)); // 读失败不留在缓存里
    cache.set(k, p);
  }
  return cache.get(k);
}

async function readAll(account, name) {
  const db = await open();
  const tx = db.transaction(name, 'readonly');
  const req = tx.objectStore(name).getAll(accountRange(account));
  await done(tx);
  return req.result;
}

export async function clearEvents(account) {
  forget(account, [STORE, OUT]);
  const db = await open();
  const tx = db.transaction([STORE, OUT], 'readwrite');
  for (const name of [STORE, OUT]) tx.objectStore(name).delete(accountRange(account));
  try {
    await done(tx);
  } finally {
    forget(account, [STORE, OUT]);
  }
}

/** 删掉早于 beforeTs 的事件，返回删了几条。 */
export async function pruneEvents(account, beforeTs, name = STORE) {
  forget(account, [name]);
  try {
    return await pruneRows(account, beforeTs, name);
  } finally {
    forget(account, [name]);
  }
}

async function pruneRows(account, beforeTs, name) {
  const db = await open();
  const tx = db.transaction(name, 'readwrite');
  const store = tx.objectStore(name);
  let removed = 0;
  const req = store.indexNames.contains(TIME_INDEX)
    ? store.index(TIME_INDEX).openCursor(IDBKeyRange.bound([account, -Infinity], [account, beforeTs], false, true))
    : store.openCursor(accountRange(account));
  const useIndex = store.indexNames.contains(TIME_INDEX);
  req.onsuccess = () => {
    const c = req.result;
    if (!c) return;
    if (useIndex || c.value.created_at < beforeTs) {
      c.delete();
      removed++;
    }
    c.continue();
  };
  await done(tx);
  return removed;
}

// ---- chrome.storage.local ----

export async function kvGet(key, fallback = null) {
  const r = await chrome.storage.local.get(key);
  return r[key] ?? fallback;
}

export const kvSet = (key, value) => chrome.storage.local.set({ [key]: value });
export const kvRemove = (keys) => chrome.storage.local.remove(keys);

// 设置 = 旁听收集开关 + 榜单规则（统计窗口、名次上限、最少次数、颜色档位，定义和默认值在 rank.js）
export const DEFAULT_SETTINGS = { ...DEFAULT_RULES };

export const keys = {
  accounts: 'accounts', // { [dataKey]: { handle, userId, enabled, activation } }
  settings: (a) => `settings:${a}`,
  cursor: (a) => `cursor:${a}`, // { newestId, earliestTs, lastPruneAt, prunedAt, inLastTapAt, inLastTapCounts, outLastTapAt, outLastTapCounts }
  scheduled: (a) => `scheduled:${a}`, // { items: [{ id, executeAt, text }], recentSent: [{ id, executeAt, text }], syncedAt }
  lastPostAt: (a) => `lastPostAt:${a}`, // 最近一次电脑端原创/引用主帖时间戳，用于顺延首个可用档
  aiTags: (a) => `aiTags:${a}`, // 手动标记的 AI 账号名单：{ [userId]: { userId, handle, name, taggedAt } }
  userMeta: (a) => `userMeta:${a}`, // 互动库内用户的蓝 V 与关注关系缓存：{ [userId]: { blue?: boolean, rel?: 'mutual'|'fan'|'following'|'none', at } }
  snap: (a) => `snap:${a}`, // 内联标签快照
  alert: (a) => `alert:${a}`, // 异常提示
  domWarning: (a) => `domWarning:${a}`,
};

/** 读出来的设置总是合法的：缺的补默认，越界的夹回范围。 */
export async function getSettings(a) {
  return cleanRules({ ...DEFAULT_SETTINGS, ...(await kvGet(keys.settings(a), {})) });
}
