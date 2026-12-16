// 排期弹窗 UI 适配测试（src/content/schedule-ui.js）：覆盖新版 x-web Base UI 弹窗与 legacy <select> 双兼容。
// 运行：node --test test/schedule*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import '../src/content/schedule.js';

const pageCoreCode = readFileSync(new URL('../src/content/page-core.js', import.meta.url), 'utf8');
const scheduleUiCode = readFileSync(new URL('../src/content/schedule-ui.js', import.meta.url), 'utf8');

class MockElement {
  constructor(tagName, attrs = {}, text = '') {
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.disabled = false;
    this._text = text;
    this.listeners = new Map();
    this.classList = {
      _set: new Set(),
      add: (...cls) => {
        for (const c of cls) this.classList._set.add(c);
        this.className = [...this.classList._set].join(' ');
      },
      contains: (c) => this.classList._set.has(c),
    };
    this.className = '';
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'disabled') this.disabled = Boolean(v);
      else if (k === 'class') this.className = v;
      else this.setAttribute(k, v);
    }
  }

  get firstElementChild() { return this.children[0] || null; }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(v) {
    this._text = String(v ?? '');
    this.children = [];
  }

  set innerHTML(v) {
    if (v === '') {
      this._text = '';
      this.children = [];
    }
  }

  get previousElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx > 0 ? this.parentElement.children[idx - 1] : null;
  }

  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }

  appendChild(child) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }

  prepend(child) {
    return this.insertBefore(child, this.children[0] || null);
  }

  insertBefore(child, ref) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  contains(node) {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(evt) {
    for (const fn of this.listeners.get(evt.type) || []) fn(evt);
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  }

  matchesSimple(sel) {
    const m = sel.match(/^([a-zA-Z0-9_-]*)(.*)$/);
    if (!m) return false;
    const [, tag, rest] = m;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    let rem = rest;
    while (rem.length) {
      if (rem[0] === '.') {
        const cm = rem.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!cm) return false;
        const classes = String(this.className || '').split(/\s+/).filter(Boolean);
        if (!classes.includes(cm[1])) return false;
        rem = rem.slice(cm[0].length);
      } else if (rem[0] === '[') {
        const am = rem.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/);
        if (!am) return false;
        const [, attrName, attrVal] = am;
        if (attrVal === undefined) {
          if (!this.hasAttribute(attrName)) return false;
        } else if (this.getAttribute(attrName) !== attrVal) {
          return false;
        }
        rem = rem.slice(am[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  matchesChain(parts) {
    if (!this.matchesSimple(parts[parts.length - 1])) return false;
    let cur = this.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let matched = false;
      while (cur) {
        if (cur.matchesSimple(parts[i])) {
          matched = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!matched) return false;
    }
    return true;
  }

  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/);
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c.matchesChain(parts)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class MockSelect extends MockElement {
  constructor(attrs = {}, values = []) {
    super('select', attrs);
    this.options = values.map((v) => {
      const opt = new MockElement('option', { value: String(v) }, String(v));
      opt.value = String(v);
      return opt;
    });
    this.value = this.options[0]?.value || '';
  }
}

function createHarness() {
  const body = new MockElement('body');
  const document = {
    body,
    visibilityState: 'visible',
    createElement: (tag) => new MockElement(tag),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    contains: (node) => body.contains(node),
  };

  let observerCb = null;
  class FakeMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
  }

  const currentSession = { account: 'uid-1', userId: '1', activation: 1 };
  const ctx = {
    XIRSchedule: globalThis.XIRSchedule,
    XIRRel: {
      session: () => currentSession,
      onSession: () => {},
    },
    MutationObserver: FakeMutationObserver,
    HTMLSelectElement: { prototype: {} },
    Event: class Event { constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); } },
    document,
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: {
          get: async (keys) => {
            if (keys === 'snap:uid-1') return { 'snap:uid-1': { show: { schedule: true }, scheduleConfig: null } };
            return {};
          },
        },
        onChanged: { addListener: () => {} },
      },
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    performance: { now: () => Date.now() },
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    Promise,
    RegExp,
    setTimeout,
    clearTimeout,
  };
  ctx.globalThis = ctx;
  runInNewContext(pageCoreCode, ctx);
  runInNewContext(scheduleUiCode, ctx);
  return {
    ctx,
    body,
    document,
    ui: ctx.XIRScheduleUI,
    triggerDomMutation: () => observerCb?.(),
  };
}

/** 构造贴合 live x-web 实测结构的 Base UI 排期弹窗（支持翻月、点日、15 分钟列表、时钟子弹窗）。 */
function buildXWebSchedulePopover(body, {
  locale = 'zh',
  year = 2026,
  month = 12,
  selectedDay = 18,
  selectedHour = 14,
  selectedMinute = 30,
  use12h = false,
  omitDayAriaLabel = false,
  freezeMonthNav = false,
} = {}) {
  const state = {
    year,
    month,
    selectedDate: { year, month, day: selectedDay },
    selectedHour,
    selectedMinute,
    clockSubOpen: false,
    confirmClicked: 0,
    viewScheduledClicked: 0,
    monthNavClicks: 0,
    clockClicks: 0,
  };

  const monthNamesEn = [
    '', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const formatMonthLabel = (y, m) => (locale === 'zh' ? `${y}年${m}月` : `${monthNamesEn[m]} ${y}`);
  const formatDayAria = (y, m, d) => (locale === 'zh' ? `${y}年${m}月${d}日星期五` : `Friday, ${monthNamesEn[m]} ${d}, ${y}`);
  const formatTimeOpt = (h, m) => {
    const mm = String(m).padStart(2, '0');
    if (!use12h) return `${h}:${mm}`;
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${mm} ${suffix}`;
  };

  const dialog = new MockElement('div', { role: 'dialog', 'data-open': '' });
  const wrapper = new MockElement('div', { class: 'flex flex-col' });
  const bodyRow = new MockElement('div', { class: 'flex flex-col sm:flex-row' });

  // 左侧日历
  const calWrap = new MockElement('div', { class: 'cal-wrap' });
  const calHeader = new MockElement('div', { class: 'cal-header' });
  const prevBtn = new MockElement('button', { 'aria-label': locale === 'zh' ? '上个月' : 'Previous month' }, '<');
  const monthTrigger = new MockElement('button', { 'data-slot': 'xds-menu-trigger' }, formatMonthLabel(state.year, state.month));
  const nextBtn = new MockElement('button', { 'aria-label': locale === 'zh' ? '下个月' : 'Next month' }, '>');
  calHeader.append(prevBtn, monthTrigger, nextBtn);

  const grid = new MockElement('div', { role: 'grid' });
  const renderGrid = () => {
    monthTrigger.textContent = formatMonthLabel(state.year, state.month);
    grid.innerHTML = '';
    const daysInMonth = new Date(state.year, state.month, 0).getDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const isSel = state.selectedDate.year === state.year
        && state.selectedDate.month === state.month
        && state.selectedDate.day === d;
      const cell = new MockElement('div', {
        role: 'gridcell',
        'aria-selected': isSel ? 'true' : 'false',
      });
      const btnAttrs = omitDayAriaLabel ? {} : { 'aria-label': formatDayAria(state.year, state.month, d) };
      const btn = new MockElement('button', btnAttrs, String(d));
      btn.addEventListener('click', () => {
        state.selectedDate = { year: state.year, month: state.month, day: d };
        renderGrid();
      });
      cell.appendChild(btn);
      grid.appendChild(cell);
    }
  };
  renderGrid();

  prevBtn.addEventListener('click', () => {
    state.monthNavClicks++;
    if (freezeMonthNav) return;
    state.month--;
    if (state.month < 1) { state.month = 12; state.year--; }
    renderGrid();
  });
  nextBtn.addEventListener('click', () => {
    state.monthNavClicks++;
    if (freezeMonthNav) return;
    state.month++;
    if (state.month > 12) { state.month = 1; state.year++; }
    renderGrid();
  });
  calWrap.append(calHeader, grid);

  // 右侧 15 分钟时间列表 + 时钟按钮
  const timeWrap = new MockElement('div', { class: 'time-wrap' });
  const timeListbox = new MockElement('div', { role: 'listbox', 'aria-label': locale === 'zh' ? '时间' : 'Time' });
  const renderTimeListbox = () => {
    timeListbox.innerHTML = '';
    for (let h = 0; h < 24; h++) {
      for (let m = 0; m < 60; m += 15) {
        const isSel = state.selectedHour === h && state.selectedMinute === m;
        const opt = new MockElement('button', {
          role: 'option',
          'aria-selected': isSel ? 'true' : 'false',
        }, formatTimeOpt(h, m));
        opt.addEventListener('click', () => {
          state.selectedHour = h;
          state.selectedMinute = m;
          renderTimeListbox();
        });
        timeListbox.appendChild(opt);
      }
    }
  };
  renderTimeListbox();

  // 时钟子弹窗（Base UI portal 到 body，不含 grid，含 2 个 listbox：时 00..23 + 分 00..59）
  let subDialog = null;
  const closeSubDialog = () => {
    subDialog?.remove();
    subDialog = null;
    state.clockSubOpen = false;
  };
  const openSubDialog = () => {
    closeSubDialog();
    state.clockSubOpen = true;
    subDialog = new MockElement('div', { role: 'dialog', 'data-open': '' });
    const hBox = new MockElement('div', { role: 'listbox', 'aria-label': locale === 'zh' ? '时' : 'Hour' });
    const mBox = new MockElement('div', { role: 'listbox', 'aria-label': locale === 'zh' ? '分' : 'Minute' });

    const renderSub = () => {
      hBox.innerHTML = '';
      for (let h = 0; h < 24; h++) {
        const opt = new MockElement('button', {
          role: 'option',
          'aria-selected': state.selectedHour === h ? 'true' : 'false',
        }, String(h).padStart(2, '0'));
        opt.addEventListener('click', () => {
          state.selectedHour = h;
          renderSub();
          renderTimeListbox();
        });
        hBox.appendChild(opt);
      }
      mBox.innerHTML = '';
      for (let m = 0; m < 60; m++) {
        const opt = new MockElement('button', {
          role: 'option',
          'aria-selected': state.selectedMinute === m ? 'true' : 'false',
        }, String(m).padStart(2, '0'));
        opt.addEventListener('click', () => {
          state.selectedMinute = m;
          renderSub();
          renderTimeListbox();
        });
        mBox.appendChild(opt);
      }
    };
    renderSub();
    subDialog.append(hBox, mBox);
    body.appendChild(subDialog);
  };

  const clockBtn = new MockElement('button', { 'aria-label': locale === 'zh' ? '选择时间' : 'Pick time' });
  const clockSvg = new MockElement('svg', { 'data-icon': 'icon-clock' });
  clockBtn.appendChild(clockSvg);
  clockBtn.addEventListener('click', () => {
    state.clockClicks++;
    if (state.clockSubOpen) closeSubDialog();
    else openSubDialog();
  });
  timeWrap.append(timeListbox, clockBtn);
  bodyRow.append(calWrap, timeWrap);

  // 底部 Footer：查看预排期帖子 + 安排表确认按钮（绝不可被插件点击）
  const footer = new MockElement('div', { class: 'border-t px-4 py-3' });
  const viewBtn = new MockElement('button', {}, locale === 'zh' ? '查看预排期帖子' : 'Scheduled posts');
  viewBtn.addEventListener('click', () => { state.viewScheduledClicked++; });
  const confirmBtn = new MockElement('button', {}, locale === 'zh' ? '安排表' : 'Schedule');
  confirmBtn.addEventListener('click', () => { state.confirmClicked++; });
  footer.append(viewBtn, confirmBtn);

  wrapper.append(bodyRow, footer);
  dialog.appendChild(wrapper);
  body.appendChild(dialog);

  return { dialog, wrapper, bodyRow, footer, clockBtn, confirmBtn, state, openSubDialog, closeSubDialog };
}

function buildLegacyScheduleDialog(body, { withTestId = true, use12h = false } = {}) {
  const dialog = new MockElement('div', { role: 'dialog' });
  const container = new MockElement('div', { class: 'legacy-container' });
  const dateRow = new MockElement('div', { class: 'date-row' });
  const timeRow = new MockElement('div', { class: 'time-row' });

  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
  const month = new MockSelect(withTestId ? { 'data-testid': 'scheduledDateSelectMonth' } : { 'aria-label': 'Month' }, range(1, 12));
  const day = new MockSelect(withTestId ? { 'data-testid': 'scheduledDateSelectDay' } : { 'aria-label': 'Day' }, range(1, 31));
  const year = new MockSelect(withTestId ? { 'data-testid': 'scheduledDateSelectYear' } : { 'aria-label': 'Year' }, ['2026', '2027', '2028']);
  const hour = new MockSelect(
    withTestId ? { 'data-testid': 'scheduledDateSelectHour' } : { 'aria-label': 'Hour' },
    use12h ? range(1, 12) : range(0, 23),
  );
  const minute = new MockSelect(withTestId ? { 'data-testid': 'scheduledDateSelectMinute' } : { 'aria-label': 'Minute' }, range(0, 59));
  const ampm = use12h
    ? new MockSelect(withTestId ? { 'data-testid': 'scheduledDateSelectAmPm' } : { 'aria-label': 'AM/PM' }, ['am', 'pm'])
    : null;

  month.value = '12';
  day.value = '18';
  year.value = '2026';
  hour.value = use12h ? '2' : '14';
  minute.value = '30';
  if (ampm) ampm.value = 'pm';

  dateRow.append(month, day, year);
  timeRow.append(hour, minute);
  if (ampm) timeRow.appendChild(ampm);
  container.append(dateRow, timeRow);
  dialog.appendChild(container);
  body.appendChild(dialog);
  return { dialog, container, dateRow, month, day, year, hour, minute, ampm };
}

test('x-web 排期弹窗识别与挂载：语言无关识别主弹窗、排除时钟子弹窗、挂载在 firstElementChild 顶部', () => {
  const { body, ui } = createHarness();
  const pop = buildXWebSchedulePopover(body, { locale: 'en', use12h: true });

  const form = ui.findScheduleForm(pop.dialog);
  assert.ok(form, '应识别新版 x-web 排期弹窗');
  assert.equal(form.kind, 'xweb');
  assert.ok(form.grid && form.timeListbox && form.clockBtn && form.monthTrigger && form.prevMonthBtn && form.nextMonthBtn);

  // 打开时钟子弹窗：findScheduleForm 必须排除子弹窗（仅含 2 个 listbox、无 grid）
  pop.openSubDialog();
  const dialogs = body.querySelectorAll('[role="dialog"]');
  assert.equal(dialogs.length, 2);
  const subDialog = dialogs.find((d) => d !== pop.dialog);
  assert.equal(ui.findScheduleForm(subDialog), null, '时钟子弹窗不应被误识别为主排期弹窗');

  // 无关弹窗也被排除
  const otherDialog = new MockElement('div', { role: 'dialog' }, 'Confirm delete?');
  body.appendChild(otherDialog);
  assert.equal(ui.findScheduleForm(otherDialog), null);

  // 挂载位置：位于 dlg.firstElementChild 最顶部（bodyRow 和 footer 之前）
  const panel = new MockElement('div', { class: 'xir-sched' });
  ui.mountPanel(pop.dialog, form, panel);
  assert.equal(pop.dialog.firstElementChild.firstElementChild, panel);
  assert.equal(pop.dialog.firstElementChild.children[1], pop.bodyRow);
  assert.equal(pop.dialog.firstElementChild.children[2], pop.footer);
});

test('x-web 读取当前选中日期与时间：支持中文/英文、12h/24h 与时钟子弹窗精确分钟', () => {
  const { body, ui } = createHarness();

  // 中文 24h
  const zh = buildXWebSchedulePopover(body, {
    locale: 'zh', year: 2026, month: 12, selectedDay: 18, selectedHour: 14, selectedMinute: 30,
  });
  const zhSel = ui.readSelectedDateTime(ui.findScheduleForm(zh.dialog));
  assert.equal(zhSel.year, 2026);
  assert.equal(zhSel.month, 12);
  assert.equal(zhSel.day, 18);
  assert.equal(zhSel.hour, 14);
  assert.equal(zhSel.minute, 30);

  // 英文 12h + 无 aria-label 回退解析 monthTrigger + day text
  zh.dialog.remove();
  const en = buildXWebSchedulePopover(body, {
    locale: 'en', year: 2026, month: 12, selectedDay: 20, selectedHour: 14, selectedMinute: 45, use12h: true, omitDayAriaLabel: true,
  });
  const enSel = ui.readSelectedDateTime(ui.findScheduleForm(en.dialog));
  assert.equal(enSel.year, 2026);
  assert.equal(enSel.month, 12);
  assert.equal(enSel.day, 20);
  assert.equal(enSel.hour, 14);
  assert.equal(enSel.minute, 45);

  // 精确非 15 分钟时间：从打开的时钟子弹窗读取
  en.state.selectedHour = 9;
  en.state.selectedMinute = 37;
  en.openSubDialog();
  const exactSel = ui.readSelectedDateTime(ui.findScheduleForm(en.dialog));
  assert.equal(exactSel.hour, 9);
  assert.equal(exactSel.minute, 37);
});

test('x-web 填写日期与整 15 分钟档位：直接点日历与主列表，不打开时钟子弹窗，绝不点确认按钮', async () => {
  const { body, ui } = createHarness();
  const pop = buildXWebSchedulePopover(body, {
    locale: 'en', year: 2026, month: 12, selectedDay: 18, selectedHour: 10, selectedMinute: 0, use12h: true,
  });
  const form = ui.findScheduleForm(pop.dialog);
  const targetTs = new Date(2026, 11, 21, 14, 30, 0, 0).getTime();

  const ok = await ui.fillNativeForm(form, targetTs);
  assert.equal(ok, true);
  assert.deepEqual(pop.state.selectedDate, { year: 2026, month: 12, day: 21 });
  assert.equal(pop.state.selectedHour, 14);
  assert.equal(pop.state.selectedMinute, 30);
  assert.equal(pop.state.clockClicks, 0, '整 15 分钟无需打开时钟子弹窗');
  assert.equal(pop.state.confirmClicked, 0, '绝不可点击确认/安排表按钮');
  assert.equal(pop.state.viewScheduledClicked, 0, '绝不可点击查看预排期帖子按钮');
});

test('x-web 跨月导航与精确任意分钟（±1–3 分钟微调）：翻月 -> 点日期 -> 打开时钟子弹窗选时分 -> 仅关闭子弹窗', async () => {
  const { body, ui } = createHarness();
  const pop = buildXWebSchedulePopover(body, {
    locale: 'zh', year: 2026, month: 12, selectedDay: 30, selectedHour: 10, selectedMinute: 0,
  });
  const form = ui.findScheduleForm(pop.dialog);
  // 跨年翻到 2027-01-02 15:37
  const targetTs = new Date(2027, 0, 2, 15, 37, 0, 0).getTime();

  const ok = await ui.fillNativeForm(form, targetTs);
  assert.equal(ok, true);
  assert.equal(pop.state.year, 2027);
  assert.equal(pop.state.month, 1);
  assert.deepEqual(pop.state.selectedDate, { year: 2027, month: 1, day: 2 });
  assert.equal(pop.state.selectedHour, 15);
  assert.equal(pop.state.selectedMinute, 37);
  assert.equal(pop.state.clockSubOpen, false, '填完精确分钟后应再点时钟按钮仅关闭子弹窗');
  assert.equal(pop.state.clockClicks, 2, '打开 + 关闭时钟子弹窗共点两次');
  assert.equal(body.contains(pop.dialog), true, '主排期弹窗必须保持打开');
  assert.equal(pop.state.confirmClicked, 0, '绝不可点击确认/安排表按钮');
});

test('x-web 翻月步数上限保护：月份卡死不变化时有步数上限，不会死循环', async () => {
  const { body, ui } = createHarness();
  const pop = buildXWebSchedulePopover(body, {
    locale: 'zh', year: 2026, month: 12, selectedDay: 18, freezeMonthNav: true,
  });
  const form = ui.findScheduleForm(pop.dialog);
  const targetTs = new Date(2027, 2, 10, 12, 0, 0, 0).getTime();

  const ok = await ui.fillNativeForm(form, targetTs);
  assert.equal(ok, false);
  assert.equal(pop.state.monthNavClicks, 24, '翻月最多尝试 24 步即退出防死循环');
  assert.equal(pop.state.confirmClicked, 0);
});

test('legacy <select> 排期弹窗保持 100% 向后兼容（data-testid 与语义兜底、12h/24h）', async () => {
  const { body, ui } = createHarness();

  // 1) data-testid + 12h AM/PM
  const leg1 = buildLegacyScheduleDialog(body, { withTestId: true, use12h: true });
  const form1 = ui.findScheduleForm(leg1.dialog);
  assert.ok(form1);
  assert.equal(form1.kind, 'legacy');
  const read1 = ui.readSelectedDateTime(form1);
  assert.equal(read1.year, 2026);
  assert.equal(read1.month, 12);
  assert.equal(read1.day, 18);
  assert.equal(read1.hour, 14);
  assert.equal(read1.minute, 30);

  const ok1 = await ui.fillNativeForm(form1, new Date(2027, 0, 5, 21, 17, 0, 0).getTime());
  assert.equal(ok1, true);
  assert.equal(leg1.year.value, '2027');
  assert.equal(leg1.month.value, '1');
  assert.equal(leg1.day.value, '5');
  assert.equal(leg1.ampm.value, 'pm');
  assert.equal(leg1.hour.value, '9');
  assert.equal(leg1.minute.value, '17');

  // 2) 语义兜底（无 data-testid）+ 24h
  leg1.dialog.remove();
  const leg2 = buildLegacyScheduleDialog(body, { withTestId: false, use12h: false });
  const form2 = ui.findScheduleForm(leg2.dialog);
  assert.ok(form2);
  assert.equal(form2.kind, 'legacy');

  const ok2 = await ui.fillNativeForm(form2, new Date(2026, 11, 25, 8, 42, 0, 0).getTime());
  assert.equal(ok2, true);
  assert.equal(leg2.year.value, '2026');
  assert.equal(leg2.month.value, '12');
  assert.equal(leg2.day.value, '25');
  assert.equal(leg2.hour.value, '8');
  assert.equal(leg2.minute.value, '42');
});
