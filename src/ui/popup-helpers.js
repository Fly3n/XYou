// 弹窗纯函数与常量：格式化、状态文案推导。不依赖 DOM 或 chrome API。
import { LIMITS } from '../rank.js';

export const COLOR_NAMES = { red: '红', orange: '橙', yellow: '黄', green: '绿', cyan: '青', blue: '蓝', purple: '紫', gray: '灰' };

export const SHOW_KEYS = ['showRank', 'showRel', 'showPlace', 'showShareCopy', 'showAiTag', 'showViews', 'showVelocity', 'showSchedule']; // 时间线上几种标签与辅助功能的开关
export const STORAGE_WATCH = /^(accounts|(domWarning|settings|cursor|snap|alert|aiTags|userMeta):)/;

export const pad = (n) => String(n).padStart(2, '0');
export const fmtDay = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
export const fmtShortDay = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()}`; };
export const fmtTime = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fullTime = (ts) => new Date(ts).toLocaleString('zh-CN', { hour12: false });
export const windowLabel = (days) => ({ 15: '半个月', 30: '一个月', 60: ' 2 个月', 90: ' 3 个月' })[days] || ` ${days} 天`;

export function readSummary(at, counts) {
  if (!at) return '暂无旁听记录';
  return fmtTime(at) + (counts ? ` · 扫描 ${counts.read} 条 · 新增 ${counts.added} 条` : '');
}

/** 紧凑的「上次旁听」时间（精确到分钟）：今天只显示时分，其余显示月/日 时分。 */
export function fmtCompactTime(ts, now = Date.now()) {
  if (!ts) return '暂无旁听';
  const d = new Date(ts);
  const nowD = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === nowD.getFullYear() && d.getMonth() === nowD.getMonth() && d.getDate() === nowD.getDate();
  return sameDay ? `今天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 旁听开关行内中间展示：时间（精确到分钟）+ 扫描/新增条数。 */
export function fmtTapInline(at, counts, now = Date.now()) {
  if (!at) return '暂无旁听';
  const time = fmtCompactTime(at, now);
  return counts ? `${time} · 扫 ${counts.read} / +${counts.added}` : time;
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
