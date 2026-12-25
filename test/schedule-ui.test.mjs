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
    this._classSet = new Set();
    this.classList = {
      add: (...cls) => {
        for (const c of cls) if (c) this._classSet.add(c);
      },
      contains: (c) => this._classSet.has(c),
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'disabled') this.disabled = Boolean(v);
      else if (k === 'class') this.className = v;
      else this.setAttribute(k, v);
    }
  }

  get className() { return [...this._classSet].join(' '); }
  set className(v) {
    this._classSet = new Set(String(v || '').split(/\s+/).filter(Boolean));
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

function createHarness({ storageData = {}, nowTs = null, scheduleConfig = null } = {}) {
  const DateImpl = Number.isFinite(nowTs)
    ? class FakeDate extends Date {
      constructor(...args) { super(...(args.length ? args : [nowTs])); }
      static now() { return nowTs; }
    }
    : Date;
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
  let storageChangedCb = null;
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
            if (keys === 'snap:uid-1') return { 'snap:uid-1': { show: { schedule: true }, scheduleConfig } };
            if (Array.isArray(keys)) {
              const out = {};
              for (const k of keys) if (k in storageData) out[k] = storageData[k];
              return out;
            }
            return {};
          },
        },
        onChanged: { addListener: (fn) => { storageChangedCb = fn; } },
      },
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    performance: { now: () => DateImpl.now() },
    Date: DateImpl,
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
    triggerStorageChange: (changes) => storageChangedCb?.(changes, 'local'),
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
  clock12hOrder = null,
  clockOpenDelayMs = 0,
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

  // 时钟子弹窗（Base UI portal 到 body，不含 grid，含 24h 或 12h+AM/PM listbox）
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
    const apBox = clock12hOrder ? new MockElement('div', { role: 'listbox', 'aria-label': 'AM/PM' }) : null;

    const renderSub = () => {
      hBox.innerHTML = '';
      if (clock12hOrder) {
        const curH12 = state.selectedHour % 12 === 0 ? 12 : state.selectedHour % 12;
        for (const h12 of clock12hOrder) {
          const opt = new MockElement('button', {
            role: 'option',
            'aria-selected': curH12 === h12 ? 'true' : 'false',
          }, String(h12).padStart(2, '0'));
          opt.addEventListener('click', () => {
            const isPm = state.selectedHour >= 12;
            state.selectedHour = isPm ? (h12 === 12 ? 12 : h12 + 12) : (h12 === 12 ? 0 : h12);
            renderSub();
            renderTimeListbox();
          });
          hBox.appendChild(opt);
        }
      } else {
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
      if (apBox) {
        apBox.innerHTML = '';
        for (const ap of ['AM', 'PM']) {
          const isPm = state.selectedHour >= 12;
          const opt = new MockElement('button', {
            role: 'option',
            'aria-selected': (ap === 'PM') === isPm ? 'true' : 'false',
          }, ap);
          opt.addEventListener('click', () => {
            const h12 = state.selectedHour % 12;
            state.selectedHour = ap === 'PM' ? h12 + 12 : h12;
            renderSub();
            renderTimeListbox();
          });
          apBox.appendChild(opt);
        }
      }
    };
    renderSub();
    if (apBox) subDialog.append(hBox, mBox, apBox);
    else subDialog.append(hBox, mBox);
    body.appendChild(subDialog);
  };

  const clockBtn = new MockElement('button', { 'aria-label': locale === 'zh' ? '选择时间' : 'Pick time' });
  const clockSvg = new MockElement('svg', { 'data-icon': 'icon-clock' });
  clockBtn.appendChild(clockSvg);
  clockBtn.addEventListener('click', () => {
    state.clockClicks++;
    if (state.clockSubOpen) closeSubDialog();
    else if (clockOpenDelayMs > 0) setTimeout(() => openSubDialog(), clockOpenDelayMs);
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

test('P1-1: Emoji Picker 弹窗（含 grid + 时钟图标）不得误识别为排期弹窗', () => {
  const { body, ui } = createHarness();
  const emojiDialog = new MockElement('div', { role: 'dialog', 'data-open': '' });
  const recentBtn = new MockElement('button', { 'aria-label': 'Recent' });
  recentBtn.appendChild(new MockElement('svg', { 'data-icon': 'icon-clock' }));
  const emojiGrid = new MockElement('div', { role: 'grid' });
  for (let i = 0; i < 32; i++) {
    const cell = new MockElement('div', { role: 'gridcell' });
    cell.appendChild(new MockElement('button', { 'aria-label': `emoji-${i}` }, '😀'));
    emojiGrid.appendChild(cell);
  }
  emojiDialog.append(recentBtn, emojiGrid);
  body.appendChild(emojiDialog);
  assert.equal(ui.findScheduleForm(emojiDialog), null, '表情选择器弹窗绝不能被误识别为排期表单');

  // 含日历 grid + clockBtn 但无 timeListbox 且无合法年月 monthTrigger 时也不识别
  const halfDialog = new MockElement('div', { role: 'dialog' });
  const calGrid = new MockElement('div', { role: 'grid' });
  for (let d = 1; d <= 30; d++) {
    const cell = new MockElement('div', { role: 'gridcell' });
    cell.appendChild(new MockElement('button', {}, String(d)));
    calGrid.appendChild(cell);
  }
  const clk = new MockElement('button', {});
  clk.appendChild(new MockElement('svg', { 'data-icon': 'icon-clock' }));
  const fakeTrigger = new MockElement('button', { 'data-slot': 'xds-menu-trigger' }, 'Options');
  halfDialog.append(fakeTrigger, clk, calGrid);
  body.appendChild(halfDialog);
  assert.equal(ui.findScheduleForm(halfDialog), null, '无 timeListbox 且 monthTrigger 无法解析年月时不应误识别');
});

test('P1-5: 12h 时钟子弹窗 [12, 1..11] 排序，正确填写 00:05 (12:05 AM)、12:05 (12:05 PM) 与 13:07 (1:07 PM)', async () => {
  const { body, ui } = createHarness();
  const order12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const pop = buildXWebSchedulePopover(body, {
    locale: 'en',
    year: 2026,
    month: 12,
    selectedDay: 18,
    selectedHour: 14,
    selectedMinute: 30,
    use12h: true,
    clock12hOrder: order12,
  });
  const form = ui.findScheduleForm(pop.dialog);

  // 00:05 -> 12:05 AM
  assert.equal(await ui.fillNativeForm(form, new Date(2026, 11, 18, 0, 5, 0, 0).getTime()), true);
  assert.equal(pop.state.selectedHour, 0);
  assert.equal(pop.state.selectedMinute, 5);
  assert.equal(pop.state.clockSubOpen, false);

  // 12:05 -> 12:05 PM
  assert.equal(await ui.fillNativeForm(form, new Date(2026, 11, 18, 12, 5, 0, 0).getTime()), true);
  assert.equal(pop.state.selectedHour, 12);
  assert.equal(pop.state.selectedMinute, 5);
  assert.equal(pop.state.clockSubOpen, false);

  // 13:07 -> 1:07 PM
  assert.equal(await ui.fillNativeForm(form, new Date(2026, 11, 18, 13, 7, 0, 0).getTime()), true);
  assert.equal(pop.state.selectedHour, 13);
  assert.equal(pop.state.selectedMinute, 7);
  assert.equal(pop.state.clockSubOpen, false);
});

test('P1-3: 时钟子弹窗已打开时先关闭再填，快速连点不发生双击翻转', async () => {
  const { body, ui } = createHarness();
  const pop = buildXWebSchedulePopover(body, {
    locale: 'zh',
    year: 2026,
    month: 12,
    selectedDay: 18,
    selectedHour: 10,
    selectedMinute: 0,
    clockOpenDelayMs: 40,
  });
  const form = ui.findScheduleForm(pop.dialog);

  // 1) 预先打开时钟子弹窗，然后填写整 15 分钟档位 -> 应先关闭子弹窗再填，最终子弹窗关闭
  pop.openSubDialog();
  assert.equal(pop.state.clockSubOpen, true);
  const ok1 = await ui.fillNativeForm(form, new Date(2026, 11, 18, 14, 30, 0, 0).getTime());
  assert.equal(ok1, true);
  assert.equal(pop.state.clockSubOpen, false, '预打开的时钟子弹窗应被先关闭');
  assert.equal(pop.state.selectedHour, 14);
  assert.equal(pop.state.selectedMinute, 30);

  // 2) 连续快速发起两次非整 15 分钟填写，第一次被第二次抢占时不发生双击翻转
  const p1 = ui.fillNativeForm(form, new Date(2026, 11, 18, 15, 7, 0, 0).getTime());
  await new Promise((r) => setTimeout(r, 15));
  const p2 = ui.fillNativeForm(form, new Date(2026, 11, 18, 16, 23, 0, 0).getTime());
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, null, '被抢占的前一次填写应返回 null');
  assert.equal(r2, true, '后一次填写应成功');
  assert.equal(pop.state.selectedHour, 16);
  assert.equal(pop.state.selectedMinute, 23);
  assert.equal(pop.state.clockSubOpen, false, '完成后时钟子弹窗应保持关闭');
});

test('P2-6 & P2-7 & P2-9: 紧凑 AM/PM 解析、monthTrigger 优先年月、排除 .xir-sched 与 data-outside 日期', async () => {
  const { body, ui } = createHarness();

  // P2-6: 紧凑 AM/PM
  assert.deepEqual({ ...ui.parseTimeLabel('1:15PM') }, { hour: 13, minute: 15 });
  assert.deepEqual({ ...ui.parseTimeLabel('12:00AM') }, { hour: 0, minute: 0 });
  assert.deepEqual({ ...ui.parseTimeLabel('12:30PM') }, { hour: 12, minute: 30 });
  assert.deepEqual({ ...ui.parseTimeLabel('9:05am') }, { hour: 9, minute: 5 });

  // P2-7: 存在非年月 xds-menu-trigger 且面板内有含 prev/next aria-label 的按钮时，仍能正确选中年月 trigger 与翻月按钮
  const pop = buildXWebSchedulePopover(body, {
    locale: 'zh', year: 2026, month: 12, selectedDay: 18,
  });
  const decoyTrigger = new MockElement('button', { 'data-slot': 'xds-menu-trigger' }, '更多操作');
  pop.wrapper.prepend(decoyTrigger);
  const fakePanel = new MockElement('div', { class: 'xir-sched' });
  fakePanel.appendChild(new MockElement('button', { 'aria-label': 'previous slot' }, '← 上一档'));
  pop.wrapper.prepend(fakePanel);

  const form = ui.findScheduleForm(pop.dialog);
  assert.ok(form);
  assert.equal(form.monthTrigger.textContent, '2026年12月', '应优先选择可解析为年月的 xds-menu-trigger');
  assert.equal(fakePanel.contains(form.prevMonthBtn), false, 'findMonthNavButtons 不得误选 .xir-sched 内的按钮');

  // P2-9: 父 gridcell 带 data-outside 时应跳过，点击当月真正的日期按钮
  const pop2 = buildXWebSchedulePopover(body, {
    locale: 'zh', year: 2026, month: 12, selectedDay: 18, omitDayAriaLabel: true,
  });
  const form2 = ui.findScheduleForm(pop2.dialog);
  let outsideClicked = 0;
  const outsideCell = new MockElement('div', { role: 'gridcell', 'data-outside': '' });
  const outsideBtn = new MockElement('button', {}, '20');
  outsideBtn.addEventListener('click', () => { outsideClicked++; });
  outsideCell.appendChild(outsideBtn);
  form2.grid.prepend(outsideCell);

  const ok = await ui.fillNativeForm(form2, new Date(2026, 11, 20, 14, 30, 0, 0).getTime());
  assert.equal(ok, true);
  assert.equal(outsideClicked, 0, '不得误点 data-outside 跨月占位日期');
  assert.deepEqual(pop2.state.selectedDate, { year: 2026, month: 12, day: 20 });
});

test('排期弹窗默认常驻时间轴（未选档按「现在」展示，无记录显示「无」），且不注入普通发帖/评论弹窗', async () => {
  const now = Date.now();
  const prevPostTs = now - 20 * 60_000;
  const nextSchedTs = now + 45 * 60_000;
  const { body, triggerDomMutation, triggerStorageChange } = createHarness({
    storageData: {
      'scheduled:uid-1': { items: [{ id: 'n1', executeAt: nextSchedTs, text: '下一条' }], recentSent: [], syncedAt: now },
      'lastPostAt:uid-1': prevPostTs,
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  // 1) 打开普通发帖/评论弹窗 -> 不应注入任何排期面板或时间轴
  const compDialog = new MockElement('div', { role: 'dialog', 'data-slot': 'xds-modal-surface', 'data-open': '' });
  const compForm = new MockElement('form');
  compForm.appendChild(new MockElement('textarea', { placeholder: '发布你的回复' }));
  const schedBtn = new MockElement('button', { 'aria-label': '预排期帖子' });
  schedBtn.appendChild(new MockElement('svg', { 'data-icon': 'icon-calendar-schedule' }));
  compForm.appendChild(schedBtn);
  compDialog.appendChild(compForm);
  body.appendChild(compDialog);
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(compDialog.querySelector('.xir-sched'), null, '普通发帖/评论弹窗不应注入排期面板');
  assert.equal(compDialog.querySelector('.xir-sched-timeline'), null, '普通发帖/评论弹窗不应注入时间轴');

  // 2) 打开排期弹窗 -> 未选档期前默认常驻展示三段式时间轴（以「现在」为基准）
  const pop = buildXWebSchedulePopover(body);
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));

  const schedPanel = pop.dialog.querySelector('.xir-sched');
  assert.ok(schedPanel, '排期弹窗应正常挂载快捷档期面板');
  const schedTimeline = schedPanel.querySelector('.xir-sched-timeline');
  assert.ok(schedTimeline, '排期弹窗未选档期前应默认展示时间轴');
  assert.ok(schedTimeline.querySelector('.xir-sched-node.is-now'), '未选档期基准应使用 is-now 样式');
  const tText = schedTimeline.textContent;
  assert.ok(tText.includes('刚发') && tText.includes('20 分钟'), `应展示刚发与 20 分钟间隔: ${tText}`);
  assert.ok(tText.includes('现在'), `未选档期前应以「现在」展示: ${tText}`);
  assert.ok(tText.includes('下一条') && tText.includes('45 分钟'), `应展示下一条与 45 分钟间隔: ${tText}`);

  // 3) 排期缓存清空后 -> 上一条与下一条侧自动回退显示「无」
  triggerStorageChange({
    'scheduled:uid-1': { newValue: { items: [], recentSent: [], syncedAt: now } },
    'lastPostAt:uid-1': { newValue: 0 },
  });
  const schedEmptyText = pop.dialog.querySelector('.xir-sched-timeline').textContent;
  assert.ok(schedEmptyText.includes('上一条无') && schedEmptyText.includes('下一条无'), `排期弹窗无记录时两侧应显示「无」: ${schedEmptyText}`);
});

test('改期模式自动排除自身原档期：不把自己算作前一条、不误锁原档/相邻档，新建排期不受影响', async () => {
  const at = (h, m) => new Date(2026, 11, 20, h, m, 0, 0).getTime();
  const nowTs = at(13, 0);
  const { body, triggerDomMutation } = createHarness({
    nowTs,
    storageData: {
      'scheduled:uid-1': {
        items: [
          { id: 'self-1400', executeAt: at(14, 2), text: '原定两点发布的草稿' },
          { id: 'other-1600', executeAt: at(16, 1), text: '四点已有排期' },
        ],
        recentSent: [],
        syncedAt: nowTs,
      },
      'lastPostAt:uid-1': 0,
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  // 1) 编辑态排期弹窗（模拟草稿箱打开原定 14:02 的排期，含「清除」「更新」按钮与嵌套 role="dialog" 壳层）
  const outer = new MockElement('div', { role: 'dialog' });
  const leg = buildLegacyScheduleDialog(outer, { withTestId: false, use12h: false });
  leg.year.value = '2026';
  leg.month.value = '12';
  leg.day.value = '20';
  leg.hour.value = '14';
  leg.minute.value = '2';
  const headerBar = new MockElement('div');
  headerBar.append(new MockElement('button', {}, '清除'), new MockElement('button', {}, '更新'));
  leg.container.prepend(headerBar);
  body.appendChild(outer);
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));

  const panel = outer.querySelector('.xir-sched');
  assert.ok(panel, '编辑态排期弹窗应正常挂载快捷档期面板');
  assert.ok(panel.querySelector('.xir-sched-stat').textContent.includes('改期中（原 14:02）'), '顶栏应明确标出正在修改原定 14:02 的排期');

  // 未重选档期前：时间轴以「原定 14:02」为基准，且上一条为「无」（不把自己当上一条）、下一条为 16:01
  const beforeTl = panel.querySelector('.xir-sched-timeline').textContent;
  assert.ok(beforeTl.includes('上一条无'), `改期初始时间轴上一条应为无: ${beforeTl}`);
  assert.ok(beforeTl.includes('原定14:02'), `改期初始时间轴应以原定 14:02 展示: ${beforeTl}`);
  assert.ok(beforeTl.includes('下一条16:01'), `改期初始时间轴下一条应为 16:01: ${beforeTl}`);

  // 14:00 原档位标为 is-origin 且仍可点击（非 is-busy 置灰），16:00 其他排期仍置灰
  const slots = panel.querySelectorAll('.xir-sched-slot');
  const slot1400 = slots.find((b) => b.textContent === '14:00');
  const slot1500 = slots.find((b) => b.textContent === '15:00');
  const slot1600 = slots.find((b) => b.textContent === '16:00');
  assert.ok(slot1400 && !slot1400.disabled && slot1400.classList.contains('is-origin'), '原定 14:00 档应轻标 is-origin 且允许点回');
  assert.ok(slot1500 && !slot1500.disabled, '15:00 档应可用');
  assert.ok(slot1600 && slot1600.disabled, '其他帖子的 16:00 档仍应保持已占用置灰');

  // 点击 15:00 改期后：时间轴绝不把原 14:02 算作「距前面 1 小时」，上一条保持「无」，下一条为 16:01
  slot1500.click();
  await new Promise((r) => setTimeout(r, 380));
  const afterTl = panel.querySelector('.xir-sched-timeline').textContent;
  assert.ok(afterTl.includes('上一条无'), `改选 15:00 后不得把原 14:02 算作前一条: ${afterTl}`);
  assert.ok(!afterTl.includes('14:02'), `改选 15:00 后时间轴不得出现原 14:02: ${afterTl}`);
  assert.ok(afterTl.includes('下一条16:01'), `改选 15:00 后下一条应为 16:01: ${afterTl}`);

  // 2) 新建排期弹窗（无「清除」「更新」按钮）：即使 X 默认初始时间碰巧也是 14:02，绝不误排除已有排期
  outer.remove();
  triggerDomMutation();
  const newLeg = buildLegacyScheduleDialog(body, { withTestId: false, use12h: false });
  newLeg.year.value = '2026';
  newLeg.month.value = '12';
  newLeg.day.value = '20';
  newLeg.hour.value = '14';
  newLeg.minute.value = '2';
  newLeg.container.prepend(new MockElement('button', {}, '确认'));
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));

  const newPanel = newLeg.dialog.querySelector('.xir-sched');
  const newSlot1400 = newPanel.querySelectorAll('.xir-sched-slot').find((b) => b.textContent === '14:00');
  assert.equal(newSlot1400.disabled, true, '新建排期时 14:00 已有排期必须保持已占用置灰，绝不误排除');
  assert.ok(newPanel.querySelector('.xir-sched-timeline').textContent.includes('下一条14:02'), '新建排期时间轴仍应将 14:02 视为下一条');
});

test('过点补发当前档（方案 A）：15:04 打开半小时档显示 15:00+ 且点击后顺延填入 15:09–15:14', async () => {
  const at = (h, m) => new Date(2026, 11, 20, h, m, 0, 0).getTime();
  const nowTs = at(15, 4);
  const { body, triggerDomMutation } = createHarness({
    nowTs,
    storageData: {
      'scheduled:uid-1': { items: [], recentSent: [], syncedAt: nowTs },
      'lastPostAt:uid-1': at(14, 0),
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  const leg = buildLegacyScheduleDialog(body, { withTestId: false, use12h: false });
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));

  const panel = leg.dialog.querySelector('.xir-sched');
  const slots = panel.querySelectorAll('.xir-sched-slot');
  assert.equal(slots[0].textContent, '15:00+', '过点仍在归属宽限期内的首档应轻标为 15:00+');
  assert.ok(slots[0].classList.contains('is-late'), '过点补发首档应带 is-late 类');
  assert.ok(slots[0].title.includes('补发 15:00 档') && slots[0].title.includes('15:09'), `提示应说明顺延至 15:09 附近: ${slots[0].title}`);
  assert.equal(slots[1].textContent, '15:30');

  slots[0].click();
  await new Promise((r) => setTimeout(r, 380));
  const filledHour = Number(leg.hour.value);
  const filledMin = Number(leg.minute.value);
  assert.equal(filledHour, 15);
  assert.ok(filledMin >= 9 && filledMin <= 14, `点击 15:00+ 应顺延填入 15:09–15:14，实际 15:${filledMin}`);
});

test('重点窗口在排期弹窗中突出高亮：仅可用重点档挂 is-priority 与提示，已占用保持置灰', async () => {
  const at = (h, m) => new Date(2026, 11, 20, h, m, 0, 0).getTime();
  const nowTs = at(19, 0);
  const { body, triggerDomMutation } = createHarness({
    nowTs,
    scheduleConfig: {
      startHour: 7,
      endHour: 24,
      stepMin: 30,
      priorityWindows: [{ startMin: 20 * 60, endMin: 21 * 60 }],
    },
    storageData: {
      'scheduled:uid-1': {
        items: [{ id: 'busy-2030', executeAt: at(20, 31), text: '已排一条' }],
        recentSent: [],
        syncedAt: nowTs,
      },
      'lastPostAt:uid-1': 0,
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  const leg = buildLegacyScheduleDialog(body, { withTestId: false, use12h: false });
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));

  const panel = leg.dialog.querySelector('.xir-sched');
  const slots = panel.querySelectorAll('.xir-sched-slot');
  const slot1930 = slots.find((b) => b.textContent === '19:30');
  const slot2000 = slots.find((b) => b.textContent === '20:00');
  const slot2030 = slots.find((b) => b.textContent === '20:30');
  const slot2100 = slots.find((b) => b.textContent === '21:00');
  const slot2130 = slots.find((b) => b.textContent === '21:30');

  assert.equal(slot1930.classList.contains('is-priority'), false, '窗口外 19:30 不应高亮');
  assert.equal(slot2000.classList.contains('is-priority'), true, '重点窗口内可用 20:00 应挂 is-priority');
  assert.ok(slot2000.title.startsWith('重点档期 · '), `重点空档 tooltip 应标注重点档期: ${slot2000.title}`);
  assert.equal(slot2030.disabled, true, '已被占用的 20:30 应禁用');
  assert.equal(slot2030.classList.contains('is-priority'), false, '已被占用的重点档不应挂 is-priority 误导用户');
  assert.equal(slot2100.classList.contains('is-priority'), true, '重点窗口结束边界 21:00 应挂 is-priority');
  assert.equal(slot2130.classList.contains('is-priority'), false, '窗口外 21:30 不应高亮');
});

test('跨午夜窗口（17:00–次日 12:00）夜间打开：横排无缝续接次日凌晨档且下拉不重复', async () => {
  const at = (h, m, dayOffset = 0) => new Date(2026, 11, 20 + dayOffset, h, m, 0, 0).getTime();
  const nowTs = at(23, 0);
  const { body, triggerDomMutation } = createHarness({
    nowTs,
    scheduleConfig: {
      startHour: 17,
      endHour: 12,
      stepMin: 30,
      priorityWindows: [{ startMin: 23 * 60 + 30, endMin: 1 * 60 }], // 23:30–次日 01:00
    },
    storageData: {
      'scheduled:uid-1': { items: [], recentSent: [], syncedAt: nowTs },
      'lastPostAt:uid-1': 0,
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  const leg = buildLegacyScheduleDialog(body, { withTestId: false, use12h: false });
  triggerDomMutation();
  await new Promise((r) => setTimeout(r, 25));

  const panel = leg.dialog.querySelector('.xir-sched');
  const row = panel.querySelector('.xir-sched-row');
  const inlineBtns = row.querySelectorAll('.xir-sched-slot');
  assert.deepEqual(
    inlineBtns.map((b) => b.textContent),
    ['23:00+', '23:30', '00:00', '00:30', '01:00', '01:30', '02:00'],
    '23:00 打开跨午夜窗口，横排应自动顺接同班次的次日 00:00–02:00 档',
  );
  // 跨午夜重点窗口（23:30–次日 01:00）高亮验证 + 次日提示验证
  assert.equal(inlineBtns[0].classList.contains('is-priority'), false);
  assert.equal(inlineBtns[1].classList.contains('is-priority'), true);
  assert.equal(inlineBtns[2].classList.contains('is-priority'), true);
  assert.ok(inlineBtns[2].title.includes('次日 00:00'), `横排次日档 tooltip 应标明次日: ${inlineBtns[2].title}`);
  assert.equal(inlineBtns[4].classList.contains('is-priority'), true);
  assert.equal(inlineBtns[5].classList.contains('is-priority'), false);

  // 展开「更多档期」：不与上方横排重复，明天从 02:30 起且标题标为「其余档期」
  const moreBtn = row.querySelector('.xir-sched-more');
  moreBtn.click();
  const drop = panel.querySelector('.xir-sched-drop');
  const dropDays = drop.querySelectorAll('.xir-sched-day');
  assert.equal(dropDays.length, 1, '今天档位已全部在横排显示，下拉应仅显示明天其余档期');
  assert.ok(dropDays[0].querySelector('.xir-sched-day-title').textContent.includes('其余档期'));
  const dropFirst = dropDays[0].querySelectorAll('.xir-sched-slot')[0];
  assert.equal(dropFirst.textContent, '02:30', '下拉区首档应紧接横排 02:00 之后，不重复');
});
