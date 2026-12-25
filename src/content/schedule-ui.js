// X 原生排期弹窗辅助界面：在排期日期/时间选择器上方嵌入快捷半小时档期条 + 「更多档期」下拉列表。
// 只负责展示档期占用状态、点击后将带随机浮动的时间填入 X 原生表单，绝不代点确认或发布。
/* global XIRSchedule, XIRRel, XIRPage */

(() => {
  if (typeof XIRSchedule === 'undefined') return;

  // X 原生排期表单选择器（优先 legacy data-testid / 语义 <select>，再识别新版 x-web Base UI 日历弹窗）
  const SEL = {
    dialog: '[role="dialog"]',
    month: 'select[data-testid="scheduledDateSelectMonth"]',
    day: 'select[data-testid="scheduledDateSelectDay"]',
    year: 'select[data-testid="scheduledDateSelectYear"]',
    hour: 'select[data-testid="scheduledDateSelectHour"]',
    minute: 'select[data-testid="scheduledDateSelectMinute"]',
    ampm: 'select[data-testid="scheduledDateSelectAmPm"]',
    legacyTextarea: '[data-testid="tweetTextarea_0"]',
  };

  const EDIT_ACTION_RE = /^(清除|clear|クリア|지우기|移除|remove|更新|update|업데이트)$/i;

  const MAX_MONTH_STEPS = 24;
  const EN_MONTHS = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12,
  };

  const INLINE_LIMIT = 7; // 直接排列区最多展示最近 7 个半小时档，放不下的收进「更多档期」下拉
  const DAYS_AHEAD = 2; // 只看今天和明天

  const alive = () => !!globalThis.chrome?.runtime?.id;
  let account = null;
  let enabled = false; // 设置页「发帖排期快捷档期」总开关
  let scheduleConfig = null; // { startHour, endHour, stepMin, priorityWindows }
  let state = { items: [], recentSent: [], syncedAt: 0, lastPostAt: 0 };
  let activeDialog = null;
  let panel = null;
  let panelRenderedMinute = -1;
  let dropOpen = false;
  let lastPicked = null; // { slotTs, filledTs }
  let initialContext = null; // { isEdit, initialTs, initialDate, composeText }

  // ---------- 识别 X 原生排期表单 ----------

  function findByTestId(dialog) {
    const month = dialog.querySelector(SEL.month);
    const day = dialog.querySelector(SEL.day);
    const year = dialog.querySelector(SEL.year);
    const hour = dialog.querySelector(SEL.hour);
    const minute = dialog.querySelector(SEL.minute);
    const ampm = dialog.querySelector(SEL.ampm);
    if (month && day && year && hour && minute) return { kind: 'legacy', dialog, month, day, year, hour, minute, ampm };
    return null;
  }

  /** 语义兜底：X 去掉 data-testid 时，按 <select> 选项范围识别年/月/日/时/分/AMPM。 */
  function findBySemantics(dialog) {
    const selects = [...dialog.querySelectorAll('select')];
    if (selects.length < 5 || selects.length > 7) return null;
    const vals = (s) => [...s.options].map((o) => String(o.value).trim()).filter(Boolean);
    const nums = (s) => vals(s).map(Number).filter(Number.isFinite);
    let year = null;
    let month = null;
    let day = null;
    let hour = null;
    let minute = null;
    let ampm = null;
    for (const s of selects) {
      const v = vals(s);
      const n = nums(s);
      if (!v.length) continue;
      if (!ampm && v.length === 2 && v.some((x) => /am|pm|上午|下午/i.test(x))) {
        ampm = s;
      } else if (!year && n.length >= 2 && n.every((x) => x >= 2024 && x <= 2100)) {
        year = s;
      } else if (!minute && n.length === 60 && n[0] === 0 && n[n.length - 1] === 59) {
        minute = s;
      } else if (!day && n.length >= 28 && n.length <= 31 && n[0] === 1) {
        day = s;
      } else if (!hour && ((n.length === 24 && n[0] === 0) || (n.length === 12 && n[0] === 1 && !month))) {
        // 12 选项可能是月或 12 小时制的小时：结合位置与 aria-label 区分
        const label = (s.getAttribute('aria-label') || s.previousElementSibling?.textContent || '').toLowerCase();
        if (n.length === 24 || /hour|时|時/.test(label)) hour = s;
        else if (!month) month = s;
        else hour = s;
      } else if (!month && n.length === 12 && n[0] === 1) {
        month = s;
      }
    }
    if (month && day && year && hour && minute) return { kind: 'legacy', dialog, month, day, year, hour, minute, ampm };
    return null;
  }

  // ---------- 识别与解析新版 x-web Base UI 排期弹窗 ----------

  function parseYearMonth(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    let m = s.match(/(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*月?/);
    if (!m) m = s.match(/(\d{4})\s*년\s*(\d{1,2})\s*월/);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      if (year >= 2020 && year <= 2100 && month >= 1 && month <= 12) return { year, month };
    }
    m = s.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?\s*,?\s*(\d{4})/i);
    if (m) {
      const month = EN_MONTHS[m[1].toLowerCase()];
      const year = Number(m[2]);
      if (month && year >= 2020 && year <= 2100) return { year, month };
    }
    m = s.match(/(\d{4})\s*,?\s*\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
    if (m) {
      const year = Number(m[1]);
      const month = EN_MONTHS[m[2].toLowerCase()];
      if (month && year >= 2020 && year <= 2100) return { year, month };
    }
    return null;
  }

  function parseDateLabel(label) {
    const s = String(label || '').trim();
    if (!s) return null;
    let m = s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (!m) m = s.match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
    if (!m) m = s.match(/(\d{4})[\-\/](\d{1,2})[\-\/](\d{1,2})/);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (year >= 2020 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return { year, month, day };
      }
    }
    m = s.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(\d{4})/i);
    if (m) {
      const month = EN_MONTHS[m[1].toLowerCase()];
      const day = Number(m[2]);
      const year = Number(m[3]);
      if (month && day >= 1 && day <= 31 && year >= 2020 && year <= 2100) return { year, month, day };
    }
    m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?\s*,?\s*(\d{4})/i);
    if (m) {
      const day = Number(m[1]);
      const month = EN_MONTHS[m[2].toLowerCase()];
      const year = Number(m[3]);
      if (month && day >= 1 && day <= 31 && year >= 2020 && year <= 2100) return { year, month, day };
    }
    return null;
  }

  function parseTimeLabel(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    const m = s.match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    const isPm = /(?:\b|\d)pm\b|p\.m\.|下午/i.test(s);
    const isAm = /(?:\b|\d)am\b|a\.m\.|上午/i.test(s);
    if (isPm) {
      if (hour >= 1 && hour <= 11) hour += 12;
      else if (hour !== 12 && hour > 23) return null;
    } else if (isAm) {
      if (hour === 12) hour = 0;
      else if (hour > 23) return null;
    }
    if (hour < 0 || hour > 23) return null;
    return { hour, minute };
  }

  function isInsideNestedDialog(el, rootDialog) {
    let cur = el?.parentElement;
    while (cur && cur !== rootDialog) {
      if (cur.getAttribute?.('role') === 'dialog') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function closestButton(el, root) {
    let cur = el;
    while (cur && cur !== root) {
      if (cur.tagName?.toUpperCase() === 'BUTTON' || cur.getAttribute?.('role') === 'button') return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function isDisabledEl(el) {
    return !el || Boolean(el.disabled) || el.getAttribute?.('aria-disabled') === 'true';
  }

  function findTimeListbox(dialog) {
    const boxes = [...dialog.querySelectorAll('[role="listbox"]')].filter((el) => !isInsideNestedDialog(el, dialog));
    for (const box of boxes) {
      const opts = [...box.querySelectorAll('[role="option"]')];
      if (opts.some((o) => parseTimeLabel(o.textContent) !== null)) return box;
    }
    return null;
  }

  function findClockButton(dialog) {
    const icons = [
      ...dialog.querySelectorAll('svg[data-icon="icon-clock"]'),
      ...dialog.querySelectorAll('use[href="#icon-clock"]'),
    ];
    for (const icon of icons) {
      if (isInsideNestedDialog(icon, dialog)) continue;
      const btn = closestButton(icon, dialog);
      if (btn) return btn;
    }
    return null;
  }

  function isInsideSchedulePanel(el, rootDialog) {
    let cur = el;
    while (cur && cur !== rootDialog) {
      if (cur.classList?.contains?.('xir-sched') || String(cur.className || '').split(/\s+/).includes('xir-sched')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isCalendarGrid(grid) {
    const btns = [...grid.querySelectorAll('[role="gridcell"] button')];
    if (btns.length < 28) return false;
    if (btns.some((b) => parseDateLabel(b.getAttribute?.('aria-label')) !== null)) return true;
    const days = new Set();
    for (const b of btns) {
      const raw = String(b.textContent || '').trim();
      if (/^\d{1,2}$/.test(raw)) {
        const n = Number(raw);
        if (n >= 1 && n <= 31) days.add(n);
      }
    }
    for (let d = 1; d <= 28; d++) {
      if (!days.has(d)) return false;
    }
    return true;
  }

  function findMonthNavButtons(dialog, monthTrigger, grid) {
    let prevMonthBtn = null;
    let nextMonthBtn = null;
    if (monthTrigger) {
      let container = monthTrigger.parentElement;
      for (let depth = 0; depth < 3 && container && container !== dialog; depth++) {
        if (!grid || !container.contains?.(grid)) {
          const btns = [...container.querySelectorAll('button')]
            .filter((b) => !isInsideNestedDialog(b, dialog) && !isInsideSchedulePanel(b, dialog));
          const idx = btns.indexOf(monthTrigger);
          if (idx > 0 && idx < btns.length - 1) {
            prevMonthBtn = btns[idx - 1];
            nextMonthBtn = btns[idx + 1];
            break;
          }
        }
        container = container.parentElement;
      }
    }
    if (!prevMonthBtn || !nextMonthBtn) {
      for (const btn of dialog.querySelectorAll('button')) {
        if (isInsideNestedDialog(btn, dialog)) continue;
        if (isInsideSchedulePanel(btn, dialog)) continue;
        if (grid && grid.contains?.(btn)) continue;
        const label = btn.getAttribute?.('aria-label') || '';
        if (!prevMonthBtn && /prev|上个?月/i.test(label)) prevMonthBtn = btn;
        else if (!nextMonthBtn && /next|下个?月/i.test(label)) nextMonthBtn = btn;
      }
    }
    return { prevMonthBtn, nextMonthBtn };
  }

  /** 识别新版 x-web Base UI 排期弹窗（带日历 grid + 时间 listbox 或时钟按钮，天然排除时钟子弹窗与表情面板）。 */
  function findXWebForm(dialog) {
    const grid = dialog.querySelector('div[role="grid"]') || dialog.querySelector('[role="grid"]');
    if (!grid || isInsideNestedDialog(grid, dialog)) return null;
    if (!isCalendarGrid(grid)) return null;
    const timeListbox = findTimeListbox(dialog);
    const clockBtn = findClockButton(dialog);
    const triggers = [...dialog.querySelectorAll('button[data-slot="xds-menu-trigger"]')]
      .filter((b) => !isInsideNestedDialog(b, dialog));
    const parsedMonthTrigger = triggers.find((b) => parseYearMonth(b.textContent) !== null) || null;
    const monthTrigger = parsedMonthTrigger || triggers[0] || null;
    if (!timeListbox && !(clockBtn && parsedMonthTrigger)) return null;
    const { prevMonthBtn, nextMonthBtn } = findMonthNavButtons(dialog, monthTrigger, grid);
    return {
      kind: 'xweb',
      dialog,
      grid,
      monthTrigger,
      prevMonthBtn,
      nextMonthBtn,
      timeListbox,
      clockBtn,
    };
  }

  function findScheduleForm(dialog) {
    return findByTestId(dialog) || findBySemantics(dialog) || findXWebForm(dialog);
  }

  function isHourListbox(box) {
    const opts = [...box.querySelectorAll('[role="option"]')];
    if (opts.length !== 24 && opts.length !== 12) return false;
    const nums = opts.map((o) => {
      const raw = String(o.textContent || '').trim();
      return /^\d+$/.test(raw) ? Number(raw) : NaN;
    });
    if (!nums.every(Number.isInteger)) return false;
    if (nums.length === 24) return nums[0] === 0 && nums[23] === 23;
    const uniq = new Set(nums);
    return uniq.size === 12 && nums.every((n) => n >= 1 && n <= 12);
  }

  function isMinuteListbox(box) {
    const opts = [...box.querySelectorAll('[role="option"]')];
    if (opts.length !== 60) return false;
    const nums = opts.map((o) => {
      const raw = String(o.textContent || '').trim();
      return /^\d+$/.test(raw) ? Number(raw) : NaN;
    });
    return nums.every(Number.isInteger) && nums[0] === 0 && nums[59] === 59;
  }

  function findClockSubDialog(mainDialog) {
    const dialogs = [...document.querySelectorAll(SEL.dialog)];
    let fallback = null;
    for (const sub of dialogs) {
      if (sub === mainDialog) continue;
      if (sub.querySelector('[role="grid"]')) continue;
      const boxes = [...sub.querySelectorAll('[role="listbox"]')];
      if (boxes.length < 2) continue;
      const hourList = boxes.find(isHourListbox);
      const minList = boxes.find((b) => b !== hourList && isMinuteListbox(b));
      if (!hourList || !minList) continue;
      const ampmList = boxes.find(
        (b) => b !== hourList && b !== minList && [...b.querySelectorAll('[role="option"]')].some((o) => /am|pm|上午|下午/i.test(o.textContent || '')),
      ) || null;
      const match = { dialog: sub, hourList, minList, ampmList };
      if (sub.hasAttribute?.('data-open')) return match;
      if (!fallback) fallback = match;
    }
    return fallback;
  }

  function readXWebSelection(form) {
    if (!form || form.kind !== 'xweb') return null;
    let date = null;
    const selCell = form.grid.querySelector('[role="gridcell"][aria-selected="true"]');
    const selBtn = selCell?.querySelector('button') || form.grid.querySelector('[role="gridcell"] button[aria-selected="true"]');
    if (selBtn) {
      date = parseDateLabel(selBtn.getAttribute?.('aria-label'));
      if (!date) {
        const ym = parseYearMonth(form.monthTrigger?.textContent);
        const dayNum = Number(String(selBtn.textContent || '').trim());
        if (ym && Number.isInteger(dayNum) && dayNum >= 1 && dayNum <= 31) {
          date = { year: ym.year, month: ym.month, day: dayNum };
        }
      }
    }

    let time = null;
    const sub = findClockSubDialog(form.dialog);
    if (sub) {
      const hOpt = sub.hourList.querySelector('[role="option"][aria-selected="true"]');
      const mOpt = sub.minList.querySelector('[role="option"][aria-selected="true"]');
      const hNum = hOpt ? Number(String(hOpt.textContent || '').trim()) : NaN;
      const mNum = mOpt ? Number(String(mOpt.textContent || '').trim()) : NaN;
      if (Number.isInteger(hNum) && Number.isInteger(mNum)) {
        let hour = hNum;
        if (sub.ampmList) {
          const apOpt = sub.ampmList.querySelector('[role="option"][aria-selected="true"]');
          const apText = String(apOpt?.textContent || '');
          if (/pm|下午/i.test(apText) && hour >= 1 && hour <= 11) hour += 12;
          else if (/am|上午/i.test(apText) && hour === 12) hour = 0;
        }
        if (hour >= 0 && hour <= 23 && mNum >= 0 && mNum <= 59) time = { hour, minute: mNum };
      }
    }
    if (!time) {
      const selOpt = form.timeListbox?.querySelector('[role="option"][aria-selected="true"]');
      if (selOpt) time = parseTimeLabel(selOpt.textContent);
    }
    if (!time && form.clockBtn) {
      time = parseTimeLabel(form.clockBtn.textContent) || parseTimeLabel(form.clockBtn.getAttribute?.('aria-label'));
    }

    if (!date && !time) return null;
    const ts = date && time
      ? new Date(date.year, date.month - 1, date.day, time.hour, time.minute, 0, 0).getTime()
      : null;
    return {
      year: date?.year ?? null,
      month: date?.month ?? null,
      day: date?.day ?? null,
      hour: time?.hour ?? null,
      minute: time?.minute ?? null,
      ts,
    };
  }

  function readSelectedDateTime(form) {
    if (!form) return null;
    if (form.kind === 'xweb') return readXWebSelection(form);
    const year = Number(form.year?.value);
    const month = Number(form.month?.value);
    const day = Number(form.day?.value);
    let hour = Number(form.hour?.value);
    const minute = Number(form.minute?.value);
    if (![year, month, day, hour, minute].every(Number.isFinite)) return null;
    if (form.ampm) {
      const ap = String(form.ampm.value || '').toLowerCase();
      if (/pm|下午/.test(ap) && hour >= 1 && hour <= 11) hour += 12;
      else if (/am|上午/.test(ap) && hour === 12) hour = 0;
    }
    return {
      year,
      month,
      day,
      hour,
      minute,
      ts: new Date(year, month - 1, day, hour, minute, 0, 0).getTime(),
    };
  }

  /** 找到适合插在日期选择器上方的位置（legacy 弹窗）。 */
  function findMountAnchor(dialog, form) {
    if (form?.kind === 'xweb') return dialog.firstElementChild?.firstElementChild || null;
    let cur = form.month;
    while (cur && cur.parentElement && cur.parentElement !== dialog) {
      if (cur.parentElement.contains(form.year) && cur.parentElement.contains(form.minute)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return form.month.parentElement || dialog.firstElementChild;
  }

  function mountPanel(dialog, form, el) {
    if (form.kind === 'xweb' && dialog.firstElementChild) {
      dialog.firstElementChild.insertBefore(el, dialog.firstElementChild.firstElementChild);
      return;
    }
    const anchor = findMountAnchor(dialog, form);
    if (anchor?.parentElement) anchor.parentElement.insertBefore(el, anchor);
    else dialog.prepend(el);
  }

  // ---------- 填充 X 原生表单（legacy <select> 与新版 x-web Base UI 双兼容） ----------

  const nativeSelectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;

  function setSelectValue(select, candidates) {
    if (!select) return false;
    const opts = [...select.options];
    let target = null;
    for (const c of candidates) {
      const s = String(c);
      target = opts.find((o) => o.value === s || o.textContent.trim() === s);
      if (target) break;
    }
    if (!target) return false;
    if (select.value === target.value) return true;
    if (nativeSelectSetter) nativeSelectSetter.call(select, target.value);
    else select.value = target.value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const stepWait = () => new Promise((resolve) => setTimeout(resolve, 35 + Math.floor(Math.random() * 50)));
  let fillToken = 0;
  let clockOpenAt = 0;

  async function waitUntil(fn, timeout = 600, shouldStop = null) {
    const start = performance.now();
    for (;;) {
      if (shouldStop?.()) return null;
      const val = fn();
      if (val) return val;
      if (performance.now() - start >= timeout) return null;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** X 换月后 React 可能异步重建「日」的选项：等到目标选项出现再填，最多等 600ms。 */
  async function setSelectWhenReady(select, candidates, timeout = 600, shouldStop = null) {
    return Boolean(await waitUntil(() => setSelectValue(select, candidates), timeout, shouldStop));
  }

  function getVisibleYearMonth(form) {
    const fromTrigger = parseYearMonth(form.monthTrigger?.textContent);
    if (fromTrigger) return fromTrigger;
    const allBtns = [...form.grid.querySelectorAll('[role="gridcell"] button')];
    const sample = allBtns.find((b) => String(b.textContent || '').trim() === '15')
      || allBtns.find((b) => !isDisabledEl(b))
      || allBtns[0];
    const parsed = parseDateLabel(sample?.getAttribute?.('aria-label'));
    return parsed ? { year: parsed.year, month: parsed.month } : null;
  }

  function isOutsideMonthDay(btn) {
    const cell = btn.parentElement;
    return Boolean(
      btn.hasAttribute?.('data-outside-month')
      || btn.hasAttribute?.('data-outside')
      || cell?.hasAttribute?.('data-outside-month')
      || cell?.hasAttribute?.('data-outside'),
    );
  }

  function findDayButton(form, y, m, day) {
    const btns = [...form.grid.querySelectorAll('[role="gridcell"] button')].filter((b) => !isDisabledEl(b));
    for (const btn of btns) {
      const parsed = parseDateLabel(btn.getAttribute?.('aria-label'));
      if (parsed && parsed.year === y && parsed.month === m && parsed.day === day) return btn;
    }
    const ym = getVisibleYearMonth(form);
    if (ym && ym.year === y && ym.month === m) {
      for (const btn of btns) {
        if (isOutsideMonthDay(btn)) continue;
        const raw = String(btn.textContent || '').trim();
        if (/^\d+$/.test(raw) && Number(raw) === day) return btn;
      }
    }
    return null;
  }

  function findNumericOption(listbox, targetNum) {
    for (const opt of listbox.querySelectorAll('[role="option"]')) {
      if (isDisabledEl(opt)) continue;
      const raw = String(opt.textContent || '').trim();
      if (/^\d+$/.test(raw) && Number(raw) === targetNum) return opt;
    }
    return null;
  }

  /** 填充新版 x-web Base UI 排期弹窗：切换月份、点目标日期、选 15 分钟档或通过时钟子弹窗精确到分钟，绝不点确认/安排表。 */
  async function fillXWebForm(form, targetTs) {
    const seq = ++fillToken;
    const rootDialog = activeDialog && document.contains(activeDialog) ? activeDialog : form.dialog;
    const stale = () => seq !== fillToken || document.visibilityState !== 'visible' || (rootDialog && !document.contains(rootDialog));
    const current = () => {
      const found = rootDialog && document.contains(rootDialog) ? findXWebForm(rootDialog) : null;
      return found || form;
    };

    // 若上一次点击刚刚触发打开时钟子弹窗，短暂等待子弹窗挂载后再统一关闭，避免快速连点导致双击翻转
    if (clockOpenAt && Date.now() - clockOpenAt < 120 && !findClockSubDialog(rootDialog)) {
      await waitUntil(() => Boolean(findClockSubDialog(rootDialog)), 150, stale);
      if (stale()) return null;
    }
    clockOpenAt = 0;
    if (findClockSubDialog(rootDialog)) {
      const preCloseBtn = current().clockBtn;
      if (preCloseBtn && !isDisabledEl(preCloseBtn)) {
        preCloseBtn.click();
        await nextFrame();
        await waitUntil(() => !findClockSubDialog(rootDialog), 300, stale);
        if (stale()) return null;
      }
    }

    const d = new Date(targetTs);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const h24 = d.getHours();
    const min = d.getMinutes();
    const targetMonthIdx = y * 12 + (m - 1);

    // 1) 翻月（最多 MAX_MONTH_STEPS 步防死循环）
    for (let step = 0; step < MAX_MONTH_STEPS; step++) {
      const f = current();
      const curYM = getVisibleYearMonth(f);
      if (!curYM) break;
      const curMonthIdx = curYM.year * 12 + (curYM.month - 1);
      if (curMonthIdx === targetMonthIdx) break;
      const navBtn = curMonthIdx < targetMonthIdx ? f.nextMonthBtn : f.prevMonthBtn;
      if (isDisabledEl(navBtn)) return false;
      navBtn.click();
      await nextFrame();
      await stepWait();
      if (stale()) return null;
    }
    const afterNavYM = getVisibleYearMonth(current());
    if (afterNavYM && afterNavYM.year * 12 + (afterNavYM.month - 1) !== targetMonthIdx) return false;

    // 2) 点选目标日期按钮（等待翻月后 React 重渲染完成）
    const dayBtn = await waitUntil(() => findDayButton(current(), y, m, day), 600, stale);
    if (stale()) return null;
    if (!dayBtn) return false;
    const dayCell = dayBtn.parentElement;
    if (dayCell?.getAttribute?.('aria-selected') !== 'true' && dayBtn.getAttribute?.('aria-selected') !== 'true') {
      dayBtn.click();
      await nextFrame();
      await stepWait();
      if (stale()) return null;
    }

    // 3) 选时间：整 15 分钟优先直接点时间列表，其余（或找不到时）点时钟按钮进子弹窗精确选时/分
    let f = current();
    if (min % 15 === 0 && f.timeListbox) {
      const opts = [...f.timeListbox.querySelectorAll('[role="option"]')];
      const match = opts.find((opt) => {
        if (isDisabledEl(opt)) return false;
        const t = parseTimeLabel(opt.textContent);
        return t && t.hour === h24 && t.minute === min;
      });
      if (match) {
        if (match.getAttribute?.('aria-selected') !== 'true') {
          match.click();
          await nextFrame();
          if (stale()) return null;
        }
        return true;
      }
    }

    // 精确到任意分钟：打开时钟子弹窗 -> 选时 -> 选分 -> 再点时钟按钮仅关闭子弹窗
    f = current();
    if (isDisabledEl(f.clockBtn)) return false;
    let sub = findClockSubDialog(rootDialog);
    if (!sub) {
      if (clockOpenAt && Date.now() - clockOpenAt < 120) {
        sub = await waitUntil(() => findClockSubDialog(rootDialog), 150, stale);
        if (stale()) return null;
      }
      if (!sub) {
        const openedAt = Date.now();
        clockOpenAt = openedAt;
        f.clockBtn.click();
        await nextFrame();
        sub = await waitUntil(() => findClockSubDialog(rootDialog), 600, stale);
        if (sub && clockOpenAt === openedAt) clockOpenAt = 0;
        if (stale()) return null;
        if (clockOpenAt === openedAt) clockOpenAt = 0;
        if (!sub) return false;
      }
    }

    let okAmPm = true;
    let targetHour = h24;
    const hourOpts = [...sub.hourList.querySelectorAll('[role="option"]')];
    if (hourOpts.length === 12 && sub.ampmList) {
      const isPm = h24 >= 12;
      targetHour = h24 % 12 === 0 ? 12 : h24 % 12;
      const apOpt = [...sub.ampmList.querySelectorAll('[role="option"]')].find(
        (o) => !isDisabledEl(o) && (isPm ? /pm|下午/i : /am|上午/i).test(o.textContent || ''),
      );
      okAmPm = Boolean(apOpt);
      if (apOpt && apOpt.getAttribute?.('aria-selected') !== 'true') {
        apOpt.click();
        await nextFrame();
        await stepWait();
        if (stale()) return null;
      }
    }

    sub = findClockSubDialog(rootDialog);
    if (!sub) return false;
    const hourOpt = findNumericOption(sub.hourList, targetHour);
    const okHour = Boolean(hourOpt);
    if (hourOpt && hourOpt.getAttribute?.('aria-selected') !== 'true') {
      hourOpt.click();
      await nextFrame();
      await stepWait();
      if (stale()) return null;
    }

    sub = findClockSubDialog(rootDialog);
    if (!sub) return false;
    const minOpt = findNumericOption(sub.minList, min);
    const okMin = Boolean(minOpt);
    if (minOpt && minOpt.getAttribute?.('aria-selected') !== 'true') {
      minOpt.click();
      await nextFrame();
      await stepWait();
      if (stale()) return null;
    }

    // 仅在子弹窗仍打开时再点一次时钟按钮关闭子弹窗，绝不触碰外部确认按钮
    if (findClockSubDialog(rootDialog)) {
      const closeBtn = current().clockBtn || f.clockBtn;
      if (closeBtn && !isDisabledEl(closeBtn)) {
        closeBtn.click();
        await nextFrame();
      }
    }
    if (stale()) return null;
    return okAmPm && okHour && okMin;
  }

  /** 按轻微人类错开节奏填写 legacy 5 个下拉框，并带单调序号防连续快点竞态；被后续点击取代或页面切后台时返回 null。 */
  async function fillLegacyForm(form, targetTs) {
    const seq = ++fillToken;
    const rootDialog = activeDialog && document.contains(activeDialog) ? activeDialog : form.dialog;
    const stale = () => seq !== fillToken || document.visibilityState !== 'visible' || (rootDialog && !document.contains(rootDialog));
    const current = () => (rootDialog && document.contains(rootDialog) && findScheduleForm(rootDialog)) || form;
    const d = new Date(targetTs);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const h24 = d.getHours();
    const min = d.getMinutes();

    let f = current();
    const okY = setSelectValue(f.year, [y]);
    await stepWait();
    if (stale()) return null;
    f = current();
    const okM = setSelectValue(f.month, [m, String(m).padStart(2, '0')]);
    await nextFrame();
    await stepWait();
    if (stale()) return null;
    f = current();
    const okD = await setSelectWhenReady(f.day, [day, String(day).padStart(2, '0')], 600, stale);
    if (stale()) return null;

    await stepWait();
    if (stale()) return null;
    let okH = false;
    let okAmPm = true;
    f = current();
    if (f.ampm) {
      const isPm = h24 >= 12;
      const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
      okAmPm = setSelectValue(f.ampm, isPm ? ['pm', 'PM', '下午'] : ['am', 'AM', '上午']);
      await nextFrame();
      await stepWait();
      if (stale()) return null;
      f = current();
      okH = await setSelectWhenReady(f.hour, [h12, String(h12).padStart(2, '0')], 600, stale);
    } else {
      okH = setSelectValue(f.hour, [h24, String(h24).padStart(2, '0')]);
    }
    if (stale()) return null;
    await stepWait();
    if (stale()) return null;
    f = current();
    const okMin = await setSelectWhenReady(f.minute, [min, String(min).padStart(2, '0')], 600, stale);
    if (stale()) return null;
    return okY && okM && okD && okAmPm && okH && okMin;
  }

  async function fillNativeForm(form, targetTs) {
    if (form?.kind === 'xweb') return fillXWebForm(form, targetTs);
    return fillLegacyForm(form, targetTs);
  }

  function isInsideRole(el, root, roles) {
    let cur = el;
    while (cur && cur !== root) {
      if (roles.includes(cur.getAttribute?.('role'))) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  /** 判断排期弹窗是否处于修改已有排期的编辑态（出现「清除/更新」按钮；兼容嵌套 role="dialog" 壳层）。 */
  function isEditScheduleDialog(dialog) {
    if (!dialog) return false;
    for (const btn of dialog.querySelectorAll('button')) {
      if (isInsideSchedulePanel(btn, dialog)) continue;
      if (isInsideRole(btn, dialog, ['grid', 'listbox'])) continue;
      const label = String(btn.textContent || '').trim();
      if (EDIT_ACTION_RE.test(label)) return true;
    }
    return false;
  }

  /** 只读采集页面上可见发帖框正文（排除排期弹窗与搜索框），辅助在多语/无精准分钟场景下定位改期条目。 */
  function readComposeText(excludeDialog) {
    const readFrom = (root) => {
      if (!root) return '';
      const candidates = [
        ...root.querySelectorAll(SEL.legacyTextarea),
        ...root.querySelectorAll('textarea'),
        ...root.querySelectorAll('[role="textbox"]'),
      ];
      for (const el of candidates) {
        if (excludeDialog && excludeDialog.contains?.(el)) continue;
        if (isInsideRole(el, document.body, ['search', 'combobox'])) continue;
        const raw = typeof el.value === 'string' && el.value ? el.value : (el.textContent || '');
        const text = String(raw).trim();
        if (text) return text;
      }
      return '';
    };
    for (const d of document.querySelectorAll(SEL.dialog)) {
      if (d === excludeDialog || excludeDialog?.contains?.(d) || d.contains?.(excludeDialog)) continue;
      const t = readFrom(d);
      if (t) return t;
    }
    return readFrom(document.querySelector('main') || document.body);
  }

  function captureDialogContext(dialog, form) {
    const sel = readSelectedDateTime(form);
    const initialDate = sel && Number.isFinite(sel.year) && Number.isFinite(sel.month) && Number.isFinite(sel.day)
      ? { year: sel.year, month: sel.month, day: sel.day }
      : null;
    return {
      isEdit: isEditScheduleDialog(dialog),
      initialTs: Number.isFinite(sel?.ts) ? sel.ts : null,
      initialDate,
      composeText: readComposeText(dialog),
    };
  }

  function getEditingItem(nowTs) {
    if (!initialContext) return null;
    return XIRSchedule.findEditingItem(state.items, { ...initialContext, nowTs });
  }

  function getEffectiveScheduled(editingItem) {
    if (!editingItem) return state.items;
    return state.items.filter((x) => x !== editingItem && (!editingItem.id || x.id !== editingItem.id));
  }

  // ---------- 渲染与交互 ----------

  const isDarkPage = () => XIRPage.isDarkPage();

  function slotDisplayLabel(slot) {
    return slot.late && !slot.occupied ? `${slot.label}+` : slot.label;
  }

  function slotTooltip(slot, editingItem = null, originSlotTs = null, earliestTs = 0, isNextDayInline = false) {
    const gapMin = XIRSchedule.resolveConfig(scheduleConfig).minGapMin;
    const prefix = !slot.occupied && slot.priority ? '重点档期 · ' : '';
    const slotName = isNextDayInline ? `次日 ${slot.label}` : slot.label;
    if (!slot.occupied && editingItem && originSlotTs === slot.ts) {
      return `${prefix}原定档期（${XIRSchedule.formatTime(editingItem.executeAt)}），点击可重选此档或改选其他档期`;
    }
    if (!slot.occupied && slot.late) {
      const targetHint = earliestTs ? XIRSchedule.formatTime(earliestTs) : '5 分钟后';
      return `${prefix}补发 ${slotName} 档（将顺延至 ${targetHint} 附近，仍归属本档且距相邻排期 ≥ ${gapMin} 分钟）`;
    }
    if (!slot.occupied) return `${prefix}点击填入 ${slotName} 附近时间（±1–3 分钟微调，且距相邻排期 ≥ ${gapMin} 分钟）`;
    if (slot.tooClose) {
      return slot.items
        .map((it) => `与 ${XIRSchedule.formatTime(it.executeAt)} 排期间隔不足 ${gapMin} 分钟${it.text ? `：${it.text}` : ''}`)
        .join('\n');
    }
    return slot.items
      .map((it) => `已排 ${XIRSchedule.formatTime(it.executeAt)}${it.text ? `：${it.text}` : ''}`)
      .join('\n');
  }

  async function pickSlot(slot, form, closeDrop, mode = 'slot') {
    if (!slot || slot.occupied || XIRRel.session()?.account !== account || !enabled) return;
    const nowTs = Date.now();
    const editingItem = getEditingItem(nowTs);
    const effectiveItems = getEffectiveScheduled(editingItem);
    const filledTs = XIRSchedule.pickJitteredTime(slot.ts, {
      nowTs,
      scheduled: effectiveItems,
      recentSent: state.recentSent,
      dayStart: slot.dayStart,
      windowMin: slot.windowMin,
      windowMax: slot.windowMax,
      lastPostAt: state.lastPostAt,
      mode,
      config: scheduleConfig,
    });
    if (!Number.isFinite(filledTs)) {
      lastPicked = null;
      XIRPage.showToast('该档位已过或与相邻排期不足安全间距，请重选', true);
      renderPanel((activeDialog && findScheduleForm(activeDialog)) || form);
      return;
    }
    const ok = await fillNativeForm(form, filledTs);
    if (ok === null || XIRRel.session()?.account !== account || !enabled) return;
    lastPicked = { slotTs: slot.ts, filledTs, label: slot.label, ok };
    if (closeDrop) dropOpen = false;
    renderPanel((activeDialog && findScheduleForm(activeDialog)) || form);
  }

  function makeSlotButton(slot, form, inDropdown, editingItem = null, originSlotTs = null, earliestTs = 0, isNextDayInline = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xir-sched-slot' + (slot.isHour ? ' is-hour' : '') + (slot.occupied ? ' is-busy' : '');
    if (!slot.occupied && slot.priority) btn.classList.add('is-priority');
    if (!slot.occupied && slot.late) btn.classList.add('is-late');
    if (!slot.occupied && editingItem && originSlotTs === slot.ts) btn.classList.add('is-origin');
    if (lastPicked && lastPicked.slotTs === slot.ts) btn.classList.add('is-picked');
    btn.textContent = slotDisplayLabel(slot);
    btn.title = slotTooltip(slot, editingItem, originSlotTs, earliestTs, isNextDayInline);
    if (slot.occupied) {
      btn.disabled = true;
    } else {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        pickSlot(slot, form, inDropdown, 'slot');
      });
    }
    return btn;
  }

  function statusSummary(nowTs, editingItem = null) {
    if (lastPicked && !lastPicked.ok) {
      const t = XIRSchedule.formatTime(lastPicked.filledTs);
      return { text: `未能自动填入，请手动选 ${t}`, tone: 'warn' };
    }
    if (editingItem) {
      const otherCount = getEffectiveScheduled(editingItem).filter((x) => x.executeAt > nowTs).length;
      return { text: `改期中（原 ${XIRSchedule.formatTime(editingItem.executeAt)}）· 其余 ${otherCount} 条待发`, tone: 'muted' };
    }
    const futureCount = state.items.filter((x) => x.executeAt > nowTs).length;
    if (state.syncedAt || futureCount > 0) return { text: `本地记录 · ${futureCount} 条待发`, tone: 'muted' };
    return { text: '点下方「已排期帖子」可同步已有排期', tone: 'muted' };
  }

  /** 构造单行三段式时间轴：上一条（或刚发/已发） — 间隔 — [现在/原定/本条] — 间隔 — 下一条。 */
  function buildTimelineEl(targetTs, nowTs, { isNow = false, isOrigin = false, scheduled = state.items } = {}) {
    const { prev, next } = XIRSchedule.neighborSummary(targetTs, {
      scheduled,
      recentSent: state.recentSent,
      lastPostAt: state.lastPostAt,
      nowTs,
    });
    const timeline = document.createElement('div');
    timeline.className = 'xir-sched-timeline';

    const makeNode = (label, val, extraClass = '') => {
      const node = document.createElement('span');
      node.className = `xir-sched-node${extraClass ? ` ${extraClass}` : ''}`;
      const l = document.createElement('span');
      l.className = 'xir-sched-node-label';
      l.textContent = label;
      const v = document.createElement('span');
      v.className = 'xir-sched-node-val';
      v.textContent = val;
      node.append(l, v);
      return node;
    };

    const makeGap = (info) => {
      const gap = document.createElement('span');
      gap.className = `xir-sched-gap${info ? '' : ' is-empty'}`;
      if (info) {
        const text = document.createElement('span');
        text.className = 'xir-sched-gap-text';
        text.textContent = XIRSchedule.formatGap(info.gapMs);
        gap.appendChild(text);
      }
      return gap;
    };

    const centerLabel = isNow ? '现在' : isOrigin ? '原定' : '本条';
    const centerVal = isOrigin ? XIRSchedule.formatRefTime(targetTs, nowTs) : XIRSchedule.formatTime(targetTs);
    const centerClass = isNow ? 'is-now' : isOrigin ? 'is-origin' : 'is-current';

    timeline.append(
      makeNode(
        prev?.kind === 'post' ? '刚发' : prev?.kind === 'sent' ? '已发' : '上一条',
        prev ? XIRSchedule.formatRefTime(prev.ts, targetTs) : '无',
        prev ? '' : 'is-empty',
      ),
      makeGap(prev),
      makeNode(centerLabel, centerVal, centerClass),
      makeGap(next),
      makeNode(
        '下一条',
        next ? XIRSchedule.formatRefTime(next.ts, targetTs) : '无',
        next ? 'is-right' : 'is-right is-empty',
      ),
    );
    return timeline;
  }

  function renderPanel(form) {
    if (!panel || !activeDialog) return;
    panel.dataset.xirTheme = isDarkPage() ? 'dark' : 'light';

    const nowTs = Date.now();
    panelRenderedMinute = Math.floor(nowTs / 60_000);
    if (!lastPicked && initialContext && !Number.isFinite(initialContext.initialTs)) {
      initialContext = captureDialogContext(activeDialog, form);
    }
    const editingItem = getEditingItem(nowTs);
    const effectiveItems = getEffectiveScheduled(editingItem);
    const cfg = XIRSchedule.resolveConfig(scheduleConfig);
    const earliestTs = XIRSchedule.earliestAllowedTs(nowTs, state.lastPostAt, state.recentSent, effectiveItems, cfg.postBufferMs);
    const plan = XIRSchedule.buildSchedulePlan({
      nowTs,
      days: DAYS_AHEAD,
      scheduled: effectiveItems,
      recentSent: state.recentSent,
      lastPostAt: state.lastPostAt,
      config: scheduleConfig,
    });
    let originSlotTs = null;
    if (editingItem) {
      for (const g of plan.groups) {
        const hit = g.slots.find((s) => XIRSchedule.conflictsFor(s.ts, [editingItem], cfg.conflictMs).length > 0);
        if (hit) {
          originSlotTs = hit.ts;
          break;
        }
      }
    }
    const primary = plan.primary;
    const inlineSlots = primary.slots.slice(0, INLINE_LIMIT);
    if (cfg.spansMidnight && inlineSlots.length < INLINE_LIMIT && plan.groups.length > 1) {
      const lastWinMin = inlineSlots[inlineSlots.length - 1]?.windowMin;
      for (const s of plan.groups[1].slots) {
        if (inlineSlots.length >= INLINE_LIMIT) break;
        if (Number.isFinite(lastWinMin) && s.windowMin !== lastWinMin) break;
        inlineSlots.push(s);
      }
    }
    const inlineTsSet = new Set(inlineSlots.map((s) => s.ts));
    const hasMore = plan.groups.some((g) => g.slots.some((s) => !inlineTsSet.has(s.ts)));
    const status = statusSummary(nowTs, editingItem);

    panel.innerHTML = '';

    // 顶行：标题 + 本地缓存状态（零主动请求）
    const head = document.createElement('div');
    head.className = 'xir-sched-head';
    const title = document.createElement('span');
    title.className = 'xir-sched-title';
    title.textContent = primary.dayOffset === 0 ? '快捷档期' : `快捷档期 · ${primary.title}`;
    const stat = document.createElement('span');
    stat.className = `xir-sched-stat is-${status.tone}`;
    stat.textContent = status.text;
    head.append(title, stat);
    panel.appendChild(head);

    // 默认常驻三段式时间轴：新建未选档时以「现在」为基准；改期未重选时以「原定」为基准；选定档期后切换为「本条」对应时间与间隔
    const picked = Boolean(lastPicked?.ok);
    const useOrigin = !picked && Boolean(editingItem);
    const targetTs = picked ? lastPicked.filledTs : useOrigin ? editingItem.executeAt : nowTs;
    panel.appendChild(buildTimelineEl(targetTs, nowTs, {
      isNow: !picked && !useOrigin,
      isOrigin: useOrigin,
      scheduled: effectiveItems,
    }));

    // 快捷上下空档切换：改期未选档时以原档位为锚点前后顺移，无上一档/下一档时自动置灰
    const freeSlots = XIRSchedule.availableSlots(plan);
    const anchorSlotTs = lastPicked ? lastPicked.slotTs : originSlotTs;
    const pickedIdx = anchorSlotTs != null ? freeSlots.findIndex((s) => s.ts === anchorSlotTs) : -1;
    const prevSlot = pickedIdx > 0 ? freeSlots[pickedIdx - 1] : null;
    const nextSlot = pickedIdx < 0 ? freeSlots[0] || null : freeSlots[pickedIdx + 1] || null;
    const nav = document.createElement('div');
    nav.className = 'xir-sched-nav';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'xir-sched-step';
    prevBtn.textContent = '← 上一档';
    prevBtn.disabled = !prevSlot;
    prevBtn.title = prevSlot ? `切到上一个可用空档（${slotDisplayLabel(prevSlot)}）` : '没有更早的可用空档';
    prevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pickSlot(prevSlot, form, false, 'next');
    });
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'xir-sched-step is-primary';
    nextBtn.textContent = '下一空档 →';
    nextBtn.disabled = !nextSlot;
    nextBtn.title = nextSlot ? `自动选择下一个安全空档（${slotDisplayLabel(nextSlot)} 附近）` : '今明两天已无可用空档';
    nextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pickSlot(nextSlot, form, false, 'next');
    });
    nav.append(prevBtn, nextBtn);
    panel.appendChild(nav);

    // 直接排列行：最近几个档位（跨午夜模式夜间自动顺接同班次的次日凌晨档）+ 「更多档期 ▾」下拉按钮
    const row = document.createElement('div');
    row.className = 'xir-sched-row';
    for (const slot of inlineSlots) {
      row.appendChild(makeSlotButton(slot, form, false, editingItem, originSlotTs, earliestTs, slot.dayStart !== primary.dayStart));
    }
    if (hasMore) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'xir-sched-more' + (dropOpen ? ' is-open' : '');
      more.textContent = dropOpen ? '收起 ▴' : '更多档期 ▾';
      more.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropOpen = !dropOpen;
        renderPanel(form);
      });
      row.appendChild(more);
    }
    panel.appendChild(row);

    // 下拉列表：按自然日分组展示未出现在上方横排中的其余档位，不与上方横排重复
    if (dropOpen && hasMore) {
      const drop = document.createElement('div');
      drop.className = 'xir-sched-drop';
      for (let i = 0; i < plan.groups.length; i++) {
        const group = plan.groups[i];
        const slots = group.slots.filter((s) => !inlineTsSet.has(s.ts));
        if (!slots.length) continue;
        const sec = document.createElement('div');
        sec.className = 'xir-sched-day';
        const dayTitle = document.createElement('div');
        dayTitle.className = 'xir-sched-day-title';
        dayTitle.textContent = slots.length < group.slots.length ? `${group.title} · 其余档期` : group.title;
        const grid = document.createElement('div');
        grid.className = 'xir-sched-grid';
        for (const slot of slots) grid.appendChild(makeSlotButton(slot, form, true, editingItem, originSlotTs, earliestTs, false));
        sec.append(dayTitle, grid);
        drop.appendChild(sec);
      }
      panel.appendChild(drop);
    }
  }

  function unmount() {
    fillToken++;
    clockOpenAt = 0;
    panel?.remove();
    panel = null;
    activeDialog = null;
    panelRenderedMinute = -1;
    dropOpen = false;
    lastPicked = null;
    initialContext = null;
  }

  function refreshTimeIfStale() {
    if (!enabled || XIRRel.session()?.account !== account) return;
    const curMin = Math.floor(Date.now() / 60_000);
    if (activeDialog && document.contains(activeDialog) && panel && !lastPicked?.ok && curMin !== panelRenderedMinute) {
      const form = findScheduleForm(activeDialog);
      if (form) renderPanel(form);
    }
  }

  function scanDialogs() {
    if (!enabled || XIRRel.session()?.account !== account) {
      if (panel) unmount();
      return;
    }
    if (activeDialog && !document.contains(activeDialog)) unmount();

    let schedDialog = null;
    let schedForm = null;
    for (const dialog of document.querySelectorAll(SEL.dialog)) {
      const form = findScheduleForm(dialog);
      if (form) {
        schedDialog = dialog;
        schedForm = form;
        break;
      }
    }

    if (!schedDialog) {
      if (activeDialog) unmount();
      return;
    }

    const curMin = Math.floor(Date.now() / 60_000);
    if (activeDialog === schedDialog && panel && schedDialog.contains(panel)) {
      if (!lastPicked?.ok && curMin !== panelRenderedMinute) renderPanel(schedForm);
      return;
    }

    if (activeDialog || panel) unmount();
    activeDialog = schedDialog;
    initialContext = captureDialogContext(schedDialog, schedForm);
    panel = document.createElement('div');
    panel.className = 'xir-sched';
    mountPanel(schedDialog, schedForm, panel);

    // 纯读本机排期缓存与近期已发记录，零主动请求
    loadLocalCache().then(() => {
      if (activeDialog === schedDialog && enabled && XIRRel.session()?.account === account) renderPanel(schedForm);
    });
  }

  async function loadLocalCache() {
    if (!account || !alive()) return;
    const session = XIRRel.session();
    const keys = [`scheduled:${account}`, `lastPostAt:${account}`];
    const r = await Promise.resolve().then(() => chrome.storage.local.get(keys)).catch(() => ({}));
    if (XIRRel.session() !== session) return;
    const cached = r[keys[0]];
    state.items = Array.isArray(cached?.items) ? cached.items : [];
    state.recentSent = Array.isArray(cached?.recentSent) ? cached.recentSent : [];
    state.syncedAt = cached?.syncedAt || 0;
    state.lastPostAt = r[keys[1]] || 0;
  }

  function syncObserver() {
    if (enabled && account && document.body) {
      XIRPage.watchDom('schedule', scanDialogs);
    } else {
      XIRPage.unwatchDom('schedule');
    }
  }

  function applySnap(snapVal, session) {
    const nextAcc = session?.account || null;
    if (nextAcc !== account) {
      if (account || activeDialog || panel) unmount();
      account = nextAcc;
      enabled = false;
      syncObserver();
      scheduleConfig = null;
      state = { items: [], recentSent: [], syncedAt: 0, lastPostAt: 0 };
    }
    if (!account || !alive()) {
      enabled = false;
      syncObserver();
      unmount();
      return;
    }
    const next = snapVal?.show?.schedule === true;
    const nextCfg = snapVal?.scheduleConfig || null;
    const cfgChanged = JSON.stringify(nextCfg) !== JSON.stringify(scheduleConfig);
    scheduleConfig = nextCfg;
    if (next !== enabled) {
      enabled = next;
      syncObserver();
      if (enabled) {
        loadLocalCache().then(() => {
          if (enabled && XIRRel.session()?.account === account) scanDialogs();
        });
      } else {
        unmount();
      }
    } else if (enabled && cfgChanged && activeDialog && document.contains(activeDialog)) {
      const form = findScheduleForm(activeDialog);
      if (form) renderPanel(form);
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !enabled || XIRRel.session()?.account !== account) return;
    if (account && (changes[`scheduled:${account}`] || changes[`lastPostAt:${account}`])) {
      if (changes[`scheduled:${account}`]) {
        const v = changes[`scheduled:${account}`].newValue || {};
        state.items = Array.isArray(v.items) ? v.items : [];
        state.recentSent = Array.isArray(v.recentSent) ? v.recentSent : [];
        state.syncedAt = v.syncedAt || 0;
      }
      if (changes[`lastPostAt:${account}`]) {
        state.lastPostAt = changes[`lastPostAt:${account}`].newValue || 0;
      }
      if (activeDialog && document.contains(activeDialog)) {
        const form = findScheduleForm(activeDialog);
        if (form) renderPanel(form);
      }
    }
  });

  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('focus', refreshTimeIfStale);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshTimeIfStale();
    });
  }

  XIRPage.onSnap(applySnap);

  globalThis.XIRScheduleUI = {
    findScheduleForm,
    findXWebForm,
    findClockSubDialog,
    readSelectedDateTime,
    isEditScheduleDialog,
    mountPanel,
    buildTimelineEl,
    fillNativeForm,
    parseYearMonth,
    parseDateLabel,
    parseTimeLabel,
  };
})();
