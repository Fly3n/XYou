// 发帖排期纯逻辑：固定半小时档位（每天 07:00–24:00）、硬性 25 分钟安全防撞、优先贴合相邻排期 30–40 分钟、刚发主帖 30 分钟顺延。
// 经典脚本，供内容脚本（schedule-ui.js）和单元测试共用，不依赖 DOM 或 chrome API。
const XIRSchedule = (() => {
  const MIN_MS = 60_000;
  const STEP_MIN = 30; // 默认半小时一档
  const MIN_STEP_MIN = 15; // 自定义档位间隔下限（分钟）
  const MAX_STEP_MIN = 240; // 自定义档位间隔上限（分钟）
  const START_MIN = 7 * 60; // 默认 07:00
  const END_MIN = 24 * 60; // 默认 24:00（次日 00:00）
  const CONFLICT_MS = 15 * MIN_MS; // 默认档位前后 15 分钟内已有排期即归属该档并视为已占
  const MIN_GAP_MS = 25 * MIN_MS; // 默认任意两条排期之间硬性最小安全间距 25 分钟
  const IDEAL_MIN_MS = 30 * MIN_MS; // 默认优先贴合最近前/后排期 30–40 分钟区间
  const IDEAL_MAX_MS = 40 * MIN_MS;
  const POST_BUFFER_MS = 30 * MIN_MS; // 默认刚发过主帖后 30 分钟内不可发帖
  const MIN_FUTURE_MS = 5 * MIN_MS; // X 原生最小提前量：实际填入时间至少在未来 5 分钟
  const JITTER_MIN = 5; // 下一空档且无紧邻排期时的自然随机浮动下限（避开整点/半点）
  const JITTER_MAX = 12; // 下一空档且无紧邻排期时的自然随机浮动上限
  const SLOT_JITTER_MIN = 1; // 点击具体档位时的小幅浮动下限（±1–3 分钟，贴近所点时间）
  const SLOT_JITTER_MAX = 3;
  const CENTER_MAX_GAP_MS = 80 * MIN_MS; // 默认前后排期间距在 50–80 分钟内时取中点均匀居中
  const SEARCH_MAX = 15; // 默认围绕点击档位搜索安全分钟的最大半径（±15 分钟）
  const MAX_PRIORITY_WINDOWS = 8; // 重点时间窗口最多 8 段

  function normalizePriorityWindows(raw) {
    if (!Array.isArray(raw)) return [];
    const parseMin = (v) => {
      if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.min(END_MIN, Math.max(0, n)) : null;
    };
    const seen = new Set();
    const out = [];
    for (const w of raw) {
      if (!w || typeof w !== 'object') continue;
      const startMin = parseMin(w.startMin);
      const endMin = parseMin(w.endMin);
      if (startMin === null || endMin === null) continue;
      const key = `${startMin}-${endMin}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ startMin, endMin });
    }
    out.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    return out.slice(0, MAX_PRIORITY_WINDOWS);
  }

  /** 判断某档位分钟数（0–1440）是否落在任一重点时间窗口内（支持当天区间、单节点与跨午夜区间）。 */
  function isPrioritySlot(minuteOfDay, priorityWindows = []) {
    if (!Number.isFinite(minuteOfDay) || !Array.isArray(priorityWindows) || !priorityWindows.length) return false;
    const m = ((minuteOfDay % END_MIN) + END_MIN) % END_MIN;
    return priorityWindows.some((w) => {
      if (!w) return false;
      if (w.startMin <= w.endMin) {
        if (minuteOfDay >= w.startMin && minuteOfDay <= w.endMin) return true;
        if (minuteOfDay === END_MIN && w.startMin === 0) return true;
        if (minuteOfDay === 0 && w.endMin === END_MIN) return true;
        return false;
      }
      return m >= w.startMin || m <= w.endMin || minuteOfDay >= w.startMin;
    });
  }

  /** 将用户配置的窗口与档位间隔换算为全套自洽的防撞与浮动参数（支持跨午夜如 17:00–次日 12:00，步长 15–240 分钟）。 */
  function resolveConfig(raw = {}) {
    const startH = Number.isFinite(Number(raw?.startHour)) ? Math.min(23, Math.max(0, Math.round(Number(raw.startHour)))) : 7;
    const endRaw = Number.isFinite(Number(raw?.endHour)) ? Math.min(24, Math.max(1, Math.round(Number(raw.endHour)))) : 24;
    const endH = endRaw !== startH ? endRaw : Math.min(24, startH + 1);
    const spansMidnight = endH < startH;
    const startMin = startH * 60;
    const endMin = endH * 60;
    const spanMin = spansMidnight ? (END_MIN - startMin) + endMin : endMin - startMin;
    const rawStep = raw?.stepMin;
    const stepNum = rawStep !== null && rawStep !== undefined && rawStep !== '' ? Math.round(Number(rawStep)) : NaN;
    const stepMin = Number.isFinite(stepNum) && stepNum > 0
      ? Math.min(MAX_STEP_MIN, Math.max(MIN_STEP_MIN, stepNum))
      : STEP_MIN;
    const conflictMs = (stepMin / 2) * MIN_MS;
    const minGapMin = stepMin === 30 ? 25 : Math.max(10, Math.round(stepMin * 0.8));
    const minGapMs = minGapMin * MIN_MS;
    const idealMinMs = stepMin * MIN_MS;
    const idealMaxMs = (stepMin + Math.min(15, Math.max(5, Math.round(stepMin / 3)))) * MIN_MS;
    const postBufferMs = Math.min(60, stepMin) * MIN_MS;
    const searchMax = Math.min(15, Math.floor(stepMin / 2));
    const forwardMax = Math.min(searchMax, Math.ceil(stepMin / 2) - 1);
    const centerMaxGapMs = Math.round(stepMin * (80 / 30)) * MIN_MS;
    const jitterMax = Math.min(JITTER_MAX, Math.max(SLOT_JITTER_MAX, forwardMax));
    const jitterMin = Math.min(JITTER_MIN, Math.max(1, jitterMax - 3));
    return {
      startHour: startH,
      endHour: endH,
      spansMidnight,
      startMin,
      endMin,
      spanMin,
      stepMin,
      conflictMs,
      minGapMin,
      minGapMs,
      idealMinMs,
      idealMaxMs,
      postBufferMs,
      searchMax,
      forwardMax,
      centerMaxGapMs,
      jitterMin,
      jitterMax,
      priorityWindows: normalizePriorityWindows(raw?.priorityWindows),
    };
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const startOfDay = (ts) => {
    const d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };

  /** 一天内的档位标签：24*60 显示为 '24:00'，其余 'HH:MM'。 */
  function formatSlotLabel(minuteOfDay) {
    if (minuteOfDay === END_MIN) return '24:00';
    return `${pad2(Math.floor(minuteOfDay / 60))}:${pad2(minuteOfDay % 60)}`;
  }

  /** 格式化具体时间点，供悬停提示和状态栏使用。 */
  function formatTime(ts) {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  /** 日期分组标题：今天 / 明天 / 后天 / M月D日 周X。 */
  function formatDayTitle(dayStartTs, nowTs) {
    const today = startOfDay(nowTs);
    const diff = Math.round((dayStartTs - today) / 86_400_000);
    const d = new Date(dayStartTs);
    const md = `${d.getMonth() + 1}月${d.getDate()}日`;
    const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    if (diff === 0) return `今天（${md}）`;
    if (diff === 1) return `明天（${md} ${wk}）`;
    if (diff === 2) return `后天（${md} ${wk}）`;
    return `${md} ${wk}`;
  }

  /**
   * 某档位 slotTs 是否被已有排期占用。
   * 判定窗口为半开区间 [slotTs - step/2, slotTs + step/2)，确保任意排期精确归属且仅归属一个档位。
   */
  function conflictsFor(slotTs, scheduled = [], conflictMs = CONFLICT_MS) {
    const hits = [];
    for (const item of scheduled) {
      if (!item || !Number.isFinite(item.executeAt)) continue;
      const diff = item.executeAt - slotTs;
      if (diff >= -conflictMs && diff < conflictMs) hits.push(item);
    }
    hits.sort((a, b) => a.executeAt - b.executeAt);
    return hits;
  }

  function nearestGapMs(ts, scheduled = []) {
    let best = Infinity;
    for (const item of scheduled) {
      if (!item || !Number.isFinite(item.executeAt)) continue;
      const gap = Math.abs(ts - item.executeAt);
      if (gap < best) best = gap;
    }
    return best;
  }

  function isSafeCandidate(ts, { minTs, dayMin, dayMax, scheduled, minGapMs = MIN_GAP_MS }) {
    if (ts < minTs || ts < dayMin || ts > dayMax) return false;
    return nearestGapMs(ts, scheduled) >= minGapMs;
  }

  function hasSafeMinuteInSlot(slotTs, { minTs, dayMin, dayMax, scheduled, minGapMs = MIN_GAP_MS, searchMax = SEARCH_MAX, forwardMax = searchMax }) {
    for (let d = -searchMax; d <= forwardMax; d++) {
      if (isSafeCandidate(slotTs + d * MIN_MS, { minTs, dayMin, dayMax, scheduled, minGapMs })) return true;
    }
    return false;
  }

  function mergeAllItems(scheduled = [], recentSent = []) {
    if (!recentSent?.length) return scheduled;
    const byKey = new Map();
    for (const item of [...recentSent, ...scheduled]) {
      if (!item || !Number.isFinite(item.executeAt)) continue;
      const key = String(item.id ?? item.executeAt);
      if (!byKey.has(key) || (!byKey.get(key).text && item.text)) byKey.set(key, item);
    }
    return [...byKey.values()].sort((a, b) => a.executeAt - b.executeAt);
  }

  /**
   * 实际允许填入 X 表单的最早时间戳（全档期间隔通用）：
   * - 必须至少晚于 now + 5 分钟（X 原生最小提前量）；
   * - 若刚发过主帖（lastPostAt）或刚有排期到点发出（recentSent / scheduled 中 executeAt <= nowTs）在缓冲窗口内，
   *   再顺延到最近一条已发时间 + postBufferMs 之后。
   */
  function earliestAllowedTs(nowTs, lastPostAt = 0, recentSent = [], scheduled = [], postBufferMs = POST_BUFFER_MS) {
    const fromNow = nowTs + MIN_FUTURE_MS;
    let latestSent = lastPostAt && lastPostAt <= nowTs ? lastPostAt : 0;
    for (const list of [recentSent, scheduled]) {
      for (const item of list || []) {
        if (item && Number.isFinite(item.executeAt) && item.executeAt <= nowTs && item.executeAt > latestSent) {
          latestSent = item.executeAt;
        }
      }
    }
    const fromPost = latestSent && nowTs - latestSent < postBufferMs ? latestSent + postBufferMs : 0;
    return Math.max(fromNow, fromPost);
  }

  /**
   * 生成某一天（从 dayOffset = 0 今天起）的档位列表。
   * - 非跨午夜窗口（如 07:00–24:00）：按自然日 [startMin, endMin] 步进生成；
   * - 跨午夜窗口（如 17:00–次日 12:00）：按整轮连续班次递增生成（昨日班次的次日凌晨余档 + 今日班次的晚间档），
   *   保证跨零点步进严丝合缝不撞车、凌晨打开不漏昨晚开启的本轮档位，且微调边界精准贴合班次首尾。
   */
  function buildDaySlots({ nowTs = Date.now(), dayOffset = 0, scheduled = [], recentSent = [], lastPostAt = 0, config = null } = {}) {
    const cfg = resolveConfig(config);
    const combined = mergeAllItems(scheduled, recentSent);
    const base = new Date(startOfDay(nowTs));
    base.setDate(base.getDate() + dayOffset);
    const dayStart = base.getTime();
    const minTs = earliestAllowedTs(nowTs, lastPostAt, recentSent, scheduled, cfg.postBufferMs);
    const slots = [];

    const pushSlot = ({ ts, slotDayStart, minuteOfDay, windowMin, windowMax }) => {
      if (Math.min(windowMax, ts + cfg.forwardMax * MIN_MS) < minTs) return;
      const items = conflictsFor(ts, combined, cfg.conflictMs);
      let tooClose = false;
      let occupied = items.length > 0;
      if (!occupied && !hasSafeMinuteInSlot(ts, { minTs, dayMin: windowMin, dayMax: windowMax, scheduled: combined, minGapMs: cfg.minGapMs, searchMax: cfg.searchMax, forwardMax: cfg.forwardMax })) {
        occupied = true;
        tooClose = true;
        for (const item of combined) {
          if (item && Number.isFinite(item.executeAt) && Math.abs(item.executeAt - ts) < cfg.minGapMs + cfg.searchMax * MIN_MS) {
            items.push(item);
          }
        }
        items.sort((a, b) => Math.abs(a.executeAt - ts) - Math.abs(b.executeAt - ts));
      }
      slots.push({
        ts,
        dayStart: slotDayStart,
        windowMin,
        windowMax,
        minuteOfDay,
        label: formatSlotLabel(minuteOfDay),
        isHour: minuteOfDay % 60 === 0,
        priority: isPrioritySlot(minuteOfDay, cfg.priorityWindows),
        late: ts <= nowTs,
        occupied,
        tooClose,
        items,
      });
    };

    if (!cfg.spansMidnight) {
      const windowMin = new Date(base.getFullYear(), base.getMonth(), base.getDate(), cfg.startHour, 0, 0, 0).getTime();
      const windowMax = new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.floor(cfg.endMin / 60), cfg.endMin % 60, 0, 0).getTime();
      for (let m = cfg.startMin; m <= cfg.endMin; m += cfg.stepMin) {
        const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.floor(m / 60), m % 60, 0, 0);
        pushSlot({ ts: d.getTime(), slotDayStart: dayStart, minuteOfDay: m, windowMin, windowMax });
      }
    } else {
      for (const shiftDelta of [-1, 0]) {
        const shiftBase = new Date(base.getFullYear(), base.getMonth(), base.getDate() + shiftDelta);
        const windowMin = new Date(shiftBase.getFullYear(), shiftBase.getMonth(), shiftBase.getDate(), cfg.startHour, 0, 0, 0).getTime();
        const windowMax = new Date(shiftBase.getFullYear(), shiftBase.getMonth(), shiftBase.getDate() + 1, cfg.endHour, 0, 0, 0).getTime();
        for (let off = 0; off <= cfg.spanMin; off += cfg.stepMin) {
          const totalMin = cfg.startMin + off;
          const d = new Date(shiftBase.getFullYear(), shiftBase.getMonth(), shiftBase.getDate(), Math.floor(totalMin / 60), totalMin % 60, 0, 0);
          const ts = d.getTime();
          if (startOfDay(ts) !== dayStart) continue;
          const minuteOfDay = d.getHours() * 60 + d.getMinutes();
          pushSlot({ ts, slotDayStart: dayStart, minuteOfDay, windowMin, windowMax });
        }
      }
    }
    return { dayOffset, dayStart, title: formatDayTitle(dayStart, nowTs), slots };
  }

  /**
   * 生成今天 + 未来 days-1 天（默认共 7 天）的档期视图：
   * - primary：首个有档位的日期（今天或明天）
   * - groups：按天分组的所有档位（去掉空天，供「更多档期」下拉列表使用）
   */
  function buildSchedulePlan({ nowTs = Date.now(), days = 7, scheduled = [], recentSent = [], lastPostAt = 0, config = null } = {}) {
    const groups = [];
    const seenTs = new Set();
    for (let i = 0; i < days; i++) {
      const g = buildDaySlots({ nowTs, dayOffset: i, scheduled, recentSent, lastPostAt, config });
      // 全天 00:00–24:00 时，今天的 24:00 与明天的 00:00 是同一时间戳，跨天去重防止「下一空档」卡死在午夜
      g.slots = g.slots.filter((s) => !seenTs.has(s.ts) && seenTs.add(s.ts));
      if (g.slots.length) groups.push(g);
    }
    const primary = groups[0] || buildDaySlots({ nowTs, dayOffset: 1, scheduled, recentSent, lastPostAt, config });
    return { primary, groups };
  }

  /** 按时间顺序提取所有可用空档，供「← 上一档」「下一空档 →」快捷切换使用。 */
  function availableSlots(plan) {
    const out = [];
    for (const g of plan?.groups || []) {
      for (const s of g.slots || []) if (!s.occupied) out.push(s);
    }
    return out;
  }

  /**
   * 选定某个空档 slotTs 后，计算实际填入 X 原生表单的安全时间（精确到分钟）：
   * - 硬性保证：>= earliestAllowedTs（至少 now + 5m 且避开刚发主帖/已发排期缓冲）、不越出当天窗口、与前后所有已有排期均相距 >= minGapMs；
   * - mode === 'next'（点「下一空档 →」）：
   *   · 前后均夹着排期且总空隙在 50–80 分钟内（如正好差 1 小时）时，取正中点 ±1–3 分钟均匀居中；
   *   · 否则若前一条参考在 60 分钟内，优先落在前一条之后 30–40 分钟内随机一分钟；
   *   · 周围无紧邻排期时，在 [-12..-5, +5..+12] 内自然随机浮动。
   * - mode === 'slot'（点具体档位，如 22:00）：
   *   · 优先在 ±1–3 分钟内小幅浮动（避开整点/半点）；若不足 25 分钟安全间距，则就近微调到最贴近的安全分钟。
   */
  function pickJitteredTime(slotTs, { nowTs = Date.now(), scheduled = [], recentSent = [], random = Math.random, dayStart = null, windowMin = null, windowMax = null, lastPostAt = 0, mode = 'slot', config = null } = {}) {
    const cfg = resolveConfig(config);
    const combined = mergeAllItems(scheduled, recentSent);
    const minTs = earliestAllowedTs(nowTs, lastPostAt, recentSent, scheduled, cfg.postBufferMs);
    let dayMin = windowMin;
    let dayMax = windowMax;
    if (!Number.isFinite(dayMin) || !Number.isFinite(dayMax)) {
      if (!cfg.spansMidnight) {
        let slotDay = dayStart;
        if (!Number.isFinite(slotDay)) {
          const d = new Date(slotTs);
          const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
          slotDay = d.getHours() === 0 && d.getMinutes() === 0 ? midnight - 86_400_000 : midnight;
        }
        dayMin = slotDay + cfg.startMin * MIN_MS;
        dayMax = slotDay + cfg.endMin * MIN_MS;
      } else {
        const d = new Date(slotTs);
        const mOfDay = d.getHours() * 60 + d.getMinutes();
        const baseDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        if (mOfDay < cfg.startMin) baseDate.setDate(baseDate.getDate() - 1);
        dayMin = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), cfg.startHour, 0, 0, 0).getTime();
        dayMax = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + 1, cfg.endHour, 0, 0, 0).getTime();
      }
    }
    const ctx = { minTs, dayMin, dayMax, scheduled: combined, minGapMs: cfg.minGapMs };
    const pickRandom = (list) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
    const isRoundStep = (ts) => new Date(ts).getMinutes() % Math.min(30, cfg.stepMin) === 0;

    const safeAll = [];
    for (let d = -cfg.searchMax; d <= cfg.forwardMax; d++) {
      const ts = slotTs + d * MIN_MS;
      if (isSafeCandidate(ts, ctx)) safeAll.push({ d, ts });
    }

    if (mode === 'next') {
      const { prev, next } = neighborSummary(slotTs, { scheduled, recentSent, lastPostAt, nowTs });
      if (prev && next) {
        const span = next.ts - prev.ts;
        if (span >= 2 * cfg.minGapMs && span <= cfg.centerMaxGapMs) {
          const mid = Math.round(((prev.ts + next.ts) / 2) / MIN_MS) * MIN_MS;
          const centered = [];
          for (let off = -SLOT_JITTER_MAX; off <= SLOT_JITTER_MAX; off++) {
            const ts = mid + off * MIN_MS;
            if (isSafeCandidate(ts, ctx)) centered.push(ts);
          }
          const nonRound = centered.filter((ts) => !isRoundStep(ts));
          if (nonRound.length) return pickRandom(nonRound);
          if (centered.length) return pickRandom(centered);
        }
      }
      if (prev && slotTs - prev.ts <= cfg.stepMin * 2 * MIN_MS) {
        const ideal = [];
        for (let m = cfg.idealMinMs / MIN_MS; m <= cfg.idealMaxMs / MIN_MS; m++) {
          const ts = prev.ts + m * MIN_MS;
          if (ts >= slotTs - cfg.searchMax * MIN_MS && ts <= slotTs + cfg.forwardMax * MIN_MS && isSafeCandidate(ts, ctx)) ideal.push(ts);
        }
        const nonRound = ideal.filter((ts) => !isRoundStep(ts));
        if (nonRound.length) return pickRandom(nonRound);
        if (ideal.length) return pickRandom(ideal);
      }
      const natural = safeAll.filter((c) => Math.abs(c.d) >= cfg.jitterMin && Math.abs(c.d) <= cfg.jitterMax);
      if (natural.length) return pickRandom(natural).ts;
    } else {
      const tight = safeAll.filter((c) => Math.abs(c.d) >= SLOT_JITTER_MIN && Math.abs(c.d) <= SLOT_JITTER_MAX);
      if (tight.length) return pickRandom(tight).ts;
      if (safeAll.length) {
        const minDist = Math.min(...safeAll.map((c) => Math.abs(c.d)));
        const nearest = safeAll.filter((c) => Math.abs(c.d) <= minDist + 2 && c.d !== 0);
        if (nearest.length) return pickRandom(nearest).ts;
        return safeAll.reduce((a, b) => (Math.abs(a.d) <= Math.abs(b.d) ? a : b)).ts;
      }
    }

    const nonZero = safeAll.filter((c) => c.d !== 0);
    if (nonZero.length) return pickRandom(nonZero).ts;
    if (safeAll.length) return pickRandom(safeAll).ts;
    return null;
  }

  /** 格式化时间差（精确到分钟），供选定档期后展示与前后排期间隔。 */
  function formatGap(diffMs) {
    const mins = Math.max(0, Math.round(Math.abs(diffMs) / MIN_MS));
    if (mins < 60) return `${mins} 分钟`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hours < 24) return rem ? `${hours} 小时 ${rem} 分钟` : `${hours} 小时`;
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    return remH ? `${days} 天 ${remH} 小时` : `${days} 天`;
  }

  /** 相对于 targetTs 格式化参考时间：同一天只显示 HH:MM，跨天带 M/D HH:MM。 */
  function formatRefTime(ts, targetTs) {
    const t = formatTime(ts);
    if (startOfDay(ts) === startOfDay(targetTs)) return t;
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${t}`;
  }

  /**
   * 计算目标时间 targetTs 的前一条参考（已有排期、24 小时内已到点发出的排期或刚发主帖）与后一条已有排期。
   * @returns {{ prev: { ts, gapMs, kind: 'scheduled'|'sent'|'post' }|null, next: { ts, gapMs, kind: 'scheduled' }|null }}
   */
  function neighborSummary(targetTs, { scheduled = [], recentSent = [], lastPostAt = 0, nowTs = Date.now() } = {}) {
    const DAY_WINDOW = 24 * 3_600_000;
    let prev = null;
    let next = null;
    for (const item of scheduled) {
      if (!item || !Number.isFinite(item.executeAt)) continue;
      if (item.executeAt < targetTs || (item.executeAt === targetTs && item.executeAt <= nowTs)) {
        const isSent = item.executeAt <= nowTs;
        if (isSent && targetTs - item.executeAt > DAY_WINDOW) continue;
        if (!prev || item.executeAt > prev.ts) {
          prev = { ts: item.executeAt, gapMs: targetTs - item.executeAt, kind: isSent ? 'sent' : 'scheduled' };
        }
      } else if (item.executeAt > targetTs && (!next || item.executeAt < next.ts)) {
        next = { ts: item.executeAt, gapMs: item.executeAt - targetTs, kind: 'scheduled' };
      }
    }
    for (const item of recentSent) {
      if (!item || !Number.isFinite(item.executeAt)) continue;
      if (item.executeAt <= targetTs && targetTs - item.executeAt <= DAY_WINDOW) {
        if (!prev || item.executeAt > prev.ts) {
          prev = { ts: item.executeAt, gapMs: targetTs - item.executeAt, kind: 'sent' };
        }
      }
    }
    if (lastPostAt > 0 && lastPostAt <= targetTs && targetTs - lastPostAt <= DAY_WINDOW) {
      if (!prev || lastPostAt > prev.ts) {
        prev = { ts: lastPostAt, gapMs: targetTs - lastPostAt, kind: 'post' };
      }
    }
    return { prev, next };
  }

  const normalizeSnippet = (raw) => (typeof raw === 'string' ? [...raw.replace(/\s+/g, ' ').trim()].slice(0, 60).join('') : '');

  /**
   * 识别当前正在修改的已有排期条目（草稿箱/已排期帖子改期时排除其自身原时间，避免把旧时间算作相邻排期或防撞冲突）。
   * 仅匹配未来待发项（executeAt > nowTs）；新建排期时绝不误排除其他排期。
   */
  function findEditingItem(scheduled = [], { isEdit = false, initialTs = null, initialDate = null, composeText = '', nowTs = 0 } = {}) {
    const candidates = (scheduled || []).filter((x) => x && Number.isFinite(x.executeAt) && (!nowTs || x.executeAt > nowTs));
    if (!candidates.length) return null;
    const normCompose = normalizeSnippet(composeText);
    const textMatches = (item) => {
      const t = normalizeSnippet(item.text);
      return Boolean(t && normCompose && t === normCompose);
    };
    const sameDay = (ts, date) => {
      if (!date || !Number.isFinite(date.year) || !Number.isFinite(date.month) || !Number.isFinite(date.day)) return false;
      const d = new Date(ts);
      return d.getFullYear() === date.year && d.getMonth() + 1 === date.month && d.getDate() === date.day;
    };

    // 1) 同分钟精确匹配：编辑态直接命中（多条同分优先正文一致）；非编辑态仅在正文也一致时命中（兼容未识别按钮文案的新版/多语弹窗）
    if (Number.isFinite(initialTs)) {
      const targetMin = Math.floor(initialTs / MIN_MS);
      const byTime = candidates.filter((x) => Math.floor(x.executeAt / MIN_MS) === targetMin);
      if (byTime.length) {
        const both = byTime.find(textMatches);
        if (both) return both;
        if (isEdit) return byTime[0];
      }
    }

    if (!isEdit) return null;

    // 2) 编辑态未读出精确分钟但读出了日期（如 x-web 15 分钟列表未高亮非整刻时间）：同日优先正文匹配，或同日唯一项且无正文冲突
    if (!Number.isFinite(initialTs) && initialDate) {
      const onDay = candidates.filter((x) => sameDay(x.executeAt, initialDate));
      if (onDay.length) {
        const byText = onDay.find(textMatches);
        if (byText) return byText;
        if (onDay.length === 1 && (!normCompose || !normalizeSnippet(onDay[0].text))) return onDay[0];
      }
    }

    // 3) 编辑态下弹窗已改过时间但尚未保存回 X 又重开排期弹窗：正文足够明确且全库唯一匹配时仍识别为同一条
    if (normCompose.length >= 6) {
      const byText = candidates.filter(textMatches);
      if (byText.length === 1) return byText[0];
    }

    return null;
  }

  return {
    STEP_MIN,
    START_MIN,
    END_MIN,
    CONFLICT_MS,
    MIN_GAP_MS,
    IDEAL_MIN_MS,
    IDEAL_MAX_MS,
    MIN_FUTURE_MS,
    POST_BUFFER_MS,
    resolveConfig,
    isPrioritySlot,
    formatSlotLabel,
    formatTime,
    formatGap,
    formatRefTime,
    formatDayTitle,
    conflictsFor,
    earliestAllowedTs,
    buildDaySlots,
    buildSchedulePlan,
    availableSlots,
    neighborSummary,
    pickJitteredTime,
    findEditingItem,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.XIRSchedule = XIRSchedule;
