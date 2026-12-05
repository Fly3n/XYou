// 弹窗纯函数与常量：格式化、状态文案推导、导出构造。不依赖 DOM 或 chrome API。
import { LIMITS, underMyPosts, countsFromMe } from '../rank.js';

export const COLOR_NAMES = { red: '红', orange: '橙', yellow: '黄', green: '绿', cyan: '青', blue: '蓝', purple: '紫', gray: '灰' };

export const SHOW_KEYS = ['showRank', 'showRel', 'showPlace', 'showShareCopy', 'showSchedule']; // 时间线上几种标签与辅助功能的开关
export const STORAGE_WATCH = /^(accounts|(domWarning|settings|cursor|snap|alert):)/;

export const pad = (n) => String(n).padStart(2, '0');
export const fmtDay = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
export const fmtShortDay = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()}`; };
export const fmtTime = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fmtExactTime = (ts) => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
export const fullTime = (ts) => new Date(ts).toLocaleString('zh-CN', { hour12: false });
export const windowLabel = (days) => ({ 15: '半个月', 30: '一个月', 60: ' 2 个月', 90: ' 3 个月' })[days] || ` ${days} 天`;

export function readSummary(at, counts, exact = false) {
  if (!at) return '暂无旁听记录';
  return (exact ? fmtExactTime(at) : fmtTime(at)) +
    (counts ? ` · 扫描 ${counts.read} 条 · 新增 ${counts.added} 条` : ' · 暂无条数');
}

// 加减按钮：名次上限每次 50（10 和 50 之间直接跳），次数每次 1
export function stepRuleValue(key, current, dir) {
  if (key === 'topN') return dir > 0 ? (current < 50 ? 50 : current + 50) : current <= 50 ? LIMITS.topN[0] : current - 50;
  return current + dir;
}

/** 判断是否为合法的 X @handle（非纯数字编号）。 */
export const isValidHandle = (handle) => typeof handle === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(handle) && !/^\d+$/.test(handle);

/** 用户主页链接：无合法 handle 时跳 /i/user/<id> 避免 404 死链。 */
export const profileUrl = (actorId, handle) => (isValidHandle(handle) ? `https://x.com/${handle}` : `https://x.com/i/user/${actorId}`);

/** 用户展示 ID：合法 handle 显示 @handle，否则显示数字 ID。 */
export const displayHandle = (actorId, handle) => (isValidHandle(handle) ? `@${handle}` : `ID ${actorId}`);

// 导出为 CSV（带 BOM，Excel 直接打开不乱码；对可触发公式注入的前缀做安全转义）
export function buildCsv(lines) {
  const safe = (v) => {
    const s = String(v ?? '');
    const dangerous = /^[=+\t\r]/.test(s) || (/^-/.test(s) && !/^-\d+(\.\d+)?$/.test(s)) || /^@[A-Za-z]+\(/.test(s);
    return dangerous ? `'${s}` : s;
  };
  const cell = (v) => `"${safe(v).replace(/"/g, '""')}"`;
  return '\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n');
}

export function buildBoardExportRows(rows, outCountable) {
  return [
    ['名次', '名字', 'ID', '回复次数', '我回他次数', '最近一次回复', '主页'],
    ...rows.map((r) => [
      r.rank, r.name, displayHandle(r.actor_id, r.handle), r.count,
      outCountable ? r.replied : '', fullTime(r.last), profileUrl(r.actor_id, r.handle),
    ]),
  ];
}

export function buildAllExportRows(inbound, outAll) {
  const counted = new Set(underMyPosts(inbound, outAll).map((e) => e.id));
  const out = outAll.filter((o) => !o.own);
  const handleOf = new Map(inbound.filter((e) => e.actor_handle).map((e) => [e.actor_id, e.actor_handle]));
  const link = (id) => `https://x.com/i/status/${id}`;
  const rows = [
    ...inbound.map((e) => ({
      ts: e.created_at,
      line: ['别人回我', fullTime(e.created_at), e.actor_name, e.actor_handle ? `@${e.actor_handle}` : `用户编号 ${e.actor_id}`, counted.has(e.id) ? '是' : '否', e.text || '', link(e.id)],
    })),
    ...out.map((e) => {
      const h = e.root_handle || handleOf.get(e.root_user_id);
      return { ts: e.created_at, line: ['我回别人', fullTime(e.created_at), '', h ? `@${h}` : e.root_user_id ? `用户编号 ${e.root_user_id}` : '未知', countsFromMe(e) ? '是' : '否', e.text || '', link(e.id)] };
    }),
  ].sort((x, y) => y.ts - x.ts);
  return [['类型', '时间', '对方名字', '对方 ID（我回别人时是帖子的主人）', '是否计入统计', '内容摘要', '链接'], ...rows.map((r) => r.line)];
}

/** 紧凑的「上次旁听」时间：今天只显示时分，其余显示月/日 时分。 */
export function fmtCompactTime(ts, now = Date.now()) {
  if (!ts) return '暂无旁听';
  const d = new Date(ts);
  const nowD = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === nowD.getFullYear() && d.getMonth() === nowD.getMonth() && d.getDate() === nowD.getDate();
  return sameDay ? `今天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 几个时间戳里最新的一个；都没有返回 null。 */
export const latestOf = (...vals) => Math.max(0, ...vals.map((v) => v || 0)) || null;
