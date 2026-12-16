import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import '../src/content/rel.js';

const pageCoreCode = readFileSync(new URL('../src/content/page-core.js', import.meta.url), 'utf8');
const velocityCode = readFileSync(new URL('../src/content/velocity.js', import.meta.url), 'utf8');

function createVelocitySandbox(opts = {}) {
  let observeCount = 0;
  let disconnectCount = 0;
  let storageListener = null;
  const session = opts.session || { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const snapData = {
    'snap:uid-1': opts.snap || {
      show: { velocity: true },
    },
  };
  const sandbox = {
    location: { pathname: '/home' },
    document: opts.document || {
      body: null,
      createElement: () => ({}),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class {
      observe() { observeCount++; }
      disconnect() { disconnectCount++; }
    },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: { get: async (k) => ({ [k]: snapData[k] }) },
        onChanged: { addListener: (fn) => { storageListener = fn; } },
      },
    },
    XIRRel: opts.XIRRel || {
      session: () => session,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: () => null,
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(velocityCode, sandbox);
  return {
    api: sandbox.XIRVelocity,
    getCounts: () => ({ observeCount, disconnectCount }),
    triggerSnap: (newValue) => storageListener?.({ 'snap:uid-1': { newValue } }, 'local'),
  };
}

test('推文流速算法：15 分钟平滑、72 小时活跃窗、极简三档配色与回复帖过滤', () => {
  const { api } = createVelocitySandbox();
  const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
  const HOUR = 3_600_000;

  // 刚发 1 分钟拿到 300 浏览：按 15 分钟（0.25h）平滑后为 1200/h（≥1K/h 正在火 hot，非 18000/h 虚高）
  const fresh = api.computeVelocity({ views: 300, createdAt: NOW - 60_000, isReply: false }, NOW);
  assert.ok(fresh);
  assert.equal(Math.round(fresh.vph), 1200);
  assert.equal(fresh.label, '1.2K/h');
  assert.equal(fresh.tier, 'hot');

  // 低浏览活跃帖（<1K/h）走纯净无底色灰字 cool 档
  const low = api.computeVelocity({ views: 400, createdAt: NOW - 2 * HOUR, isReply: false }, NOW);
  assert.equal(low.label, '200/h');
  assert.equal(low.tier, 'cool');

  // 浏览不足 100、回复帖、超过 72 小时老帖均不显示
  assert.equal(api.computeVelocity({ views: 80, createdAt: NOW - 60_000, isReply: false }, NOW), null);
  assert.equal(api.computeVelocity({ views: 50_000, createdAt: NOW - HOUR, isReply: true }, NOW), null);
  assert.equal(api.computeVelocity({ views: 50_000, createdAt: NOW - 80 * HOUR, isReply: false }, NOW), null);

  // 2 小时 25000 浏览 -> 12.5K/h -> viral 实心红；2 小时 8000 浏览 -> 4.0K/h -> hot 轻红
  const viral = api.computeVelocity({ views: 25_000, createdAt: NOW - 2 * HOUR, isReply: false }, NOW);
  assert.equal(viral.tier, 'viral');
  assert.equal(viral.label, '13K/h');
  const hot = api.computeVelocity({ views: 8_000, createdAt: NOW - 2 * HOUR, isReply: false }, NOW);
  assert.equal(hot.tier, 'hot');
  assert.equal(hot.label, '4.0K/h');
});

test('rel.js 旁听提取 views.count 供流速模块零请求读取', () => {
  const got = globalThis.XIRRel.extract({
    data: {
      tweet: {
        rest_id: '5001',
        views: { count: '15000' },
        core: {
          user_results: {
            result: {
              rest_id: '701',
              core: { screen_name: 'creator', name: 'Creator' },
              legacy: { followers_count: 2500 },
            },
          },
        },
        legacy: {
          id_str: '5001',
          user_id_str: '701',
          conversation_id_str: '5001',
          created_at: 'Tue Dec 08 10:00:00 +0000 2026',
          full_text: '爆款测试帖',
        },
      },
    },
  });
  assert.equal(got.tweets[0].views, 15000);
  assert.ok(Number.isFinite(got.tweets[0].createdAt));
});

test('velocity.js 生命周期：关闭开关立刻 disconnect 观察器（零空转）', async () => {
  const removed = [];
  const doc = {
    body: {},
    querySelectorAll: (sel) => (sel === '.xir-vel' ? [{ remove: () => removed.push(1) }] : []),
  };
  const { getCounts, triggerSnap } = createVelocitySandbox({ document: doc });
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(getCounts().observeCount >= 1);

  const before = getCounts().disconnectCount;
  triggerSnap({ show: { velocity: false } });
  assert.ok(getCounts().disconnectCount > before);
  assert.equal(removed.length, 1);
});

test('velocity.js 挂载位置：跳过纵向 flex 容器与第三方占位节点，横向并列在右上角按钮最前面', async () => {
  const inserted = [];
  const makeNode = (name, attrs = {}, opts = {}) => ({
    name,
    children: [],
    dataset: {},
    parentElement: null,
    nextElementSibling: null,
    style: opts.style || { display: 'flex', flexDirection: 'row' },
    hasAttribute: (k) => k in attrs,
    matches: (sel) => Boolean(opts.isBtn && sel.includes('button')),
    append(...kids) {
      for (const k of kids) {
        k.parentElement = this;
        this.children.push(k);
      }
    },
    appendChild(k) {
      k.parentElement = this;
      this.children.push(k);
      return k;
    },
    insertBefore(node, ref) {
      node.parentElement = this;
      node.nextElementSibling = ref;
      inserted.push({ container: this.name, before: ref.name, node });
    },
    setAttribute() {},
    querySelector(sel) {
      if (sel === '.xir-vel-num') return this.children.find((c) => c.className === 'xir-vel-num') || null;
      if (sel.includes('button') && this.children.some((c) => c.matches?.('button'))) return this.children[0];
      return null;
    },
    querySelectorAll: () => [],
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
  });

  const article = makeNode('article');
  const headerRow = makeNode('headerRow');
  const nameEl = makeNode('userName');
  const rightGroup = makeNode('rightGroup');
  const plasmoGhost = makeNode('plasmoGhost', { 'data-plasmo-shadow-container': '' });
  const grokBtn = makeNode('grokBtn', {}, { isBtn: true });
  const caretColWrap = makeNode('caretColWrap', {}, { style: { display: 'flex', flexDirection: 'column' } });
  const caret = makeNode('caret', {}, { isBtn: true });
  const timeLink = {
    parentElement: nameEl,
    querySelector: (s) => (s === 'time' ? {} : null),
    getAttribute: () => '/alice/status/9001',
  };
  headerRow.parentElement = article;
  headerRow.append(nameEl, rightGroup);
  caretColWrap.append(caret);
  rightGroup.append(plasmoGhost, grokBtn, caretColWrap);
  article.querySelector = (s) => (s === '[data-testid="User-Name"]' ? nameEl : null);
  article.querySelectorAll = (s) => {
    if (s === '[data-testid="caret"]') return [caret];
    if (s === 'a[href*="/status/"]') return [timeLink];
    return [];
  };

  const NOW = Date.now();
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const doc = {
    body: { style: { backgroundColor: 'rgb(0, 0, 0)' } },
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: () => article,
    querySelectorAll: (s) => (s === 'article[data-testid="tweet"]' ? [article] : []),
  };
  const sandbox = {
    location: { pathname: '/home' },
    getComputedStyle: (el) => el?.style || { display: 'flex', flexDirection: 'row', backgroundColor: 'rgb(0, 0, 0)' },
    document: doc,
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: { get: async (k) => ({ [k]: { show: { velocity: true } } }) },
        onChanged: { addListener: () => {} },
      },
    },
    XIRRel: {
      session: () => session,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => (id === '9001' ? { id: '9001', views: 20_000, createdAt: NOW - 3_600_000, isReply: false } : null),
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(velocityCode, sandbox);
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].container, 'rightGroup');
  assert.equal(inserted[0].before, 'grokBtn');
  assert.equal(inserted[0].node.dataset.xirV, 'viral');
  assert.equal(inserted[0].node.dataset.xirTheme, 'dark');
});

test('velocity.js 挂载位置（2026-12-15 实测无 Grok 单 ··· 按钮）：稳稳挂在右侧横向容器内，绝不漂移进 User-Name', async () => {
  const inserted = [];
  const makeNode = (id, { style = { display: 'flex', flexDirection: 'row' }, isBtn = false } = {}) => ({
    id,
    tagName: isBtn ? 'BUTTON' : 'DIV',
    style,
    children: [],
    dataset: {},
    parentElement: null,
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    matches: (s) => isBtn && s.includes('button'),
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    appendChild(k) {
      this.append(k);
      return k;
    },
    append(...kids) {
      for (const k of kids) {
        if (k && typeof k === 'object') k.parentElement = this;
        this.children.push(k);
      }
    },
    insertBefore(node, ref) {
      node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      inserted.push({ container: this.id, before: ref?.id || null, node });
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
  });

  // 复刻 2026-12-15 实测 X.com 推文头部：headerRow -> [nameWrap(User-Name), rightCol(col) -> rightRow(row) -> caretCol(col) -> caretRow(row) -> caret]
  const article = makeNode('article');
  const headerRow = makeNode('headerRow');
  const nameWrap = makeNode('nameWrap');
  const nameEl = makeNode('userName');
  const rightCol = makeNode('rightCol', { style: { display: 'flex', flexDirection: 'column' } });
  const rightRow = makeNode('rightRow', { style: { display: 'flex', flexDirection: 'row' } });
  const caretCol = makeNode('caretCol', { style: { display: 'flex', flexDirection: 'column' } });
  const caretRow = makeNode('caretRow', { style: { display: 'flex', flexDirection: 'row' } });
  const caret = makeNode('caret', { style: { display: 'flex', flexDirection: 'column' }, isBtn: true });
  const timeLink = {
    parentElement: nameEl,
    querySelector: (s) => (s === 'time' ? {} : null),
    getAttribute: () => '/alice/status/9002',
  };
  headerRow.parentElement = article;
  nameWrap.append(nameEl);
  caretRow.append(caret);
  caretCol.append(caretRow);
  rightRow.append(caretCol);
  rightCol.append(rightRow);
  headerRow.append(nameWrap, rightCol);
  article.querySelector = (s) => (s === '[data-testid="User-Name"]' ? nameEl : null);
  article.querySelectorAll = (s) => {
    if (s === '[data-testid="caret"]') return [caret];
    if (s === 'a[href*="/status/"]') return [timeLink];
    return [];
  };

  const NOW = Date.now();
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const doc = {
    body: { style: { backgroundColor: 'rgb(255, 255, 255)' } },
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: () => article,
    querySelectorAll: (s) => (s === 'article[data-testid="tweet"]' ? [article] : []),
  };
  const sandbox = {
    location: { pathname: '/home' },
    getComputedStyle: (el) => el?.style || { display: 'flex', flexDirection: 'row', backgroundColor: 'rgb(255, 255, 255)' },
    document: doc,
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: { get: async (k) => ({ [k]: { show: { velocity: true } } }) },
        onChanged: { addListener: () => {} },
      },
    },
    XIRRel: {
      session: () => session,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => (id === '9002' ? { id: '9002', views: 500, createdAt: NOW - 3_600_000, isReply: false } : null),
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(velocityCode, sandbox);
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].container, 'rightRow', '应挂载在右侧 ··· 横向容器内而非 User-Name');
  assert.equal(inserted[0].before, 'caretCol');
  assert.equal(nameEl.contains(inserted[0].node), false, '绝不应落进 User-Name 内部');
});

test('velocity.js 新版 x-web DOM：支持 [id$="-author"]、无 <time> 与 xds-menu-trigger (use#icon-more-dots-hor)', async () => {
  const inserted = [];
  const makeNode = (tag, attrs = {}, { style = { display: 'flex', flexDirection: 'row' } } = {}) => ({
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    style,
    children: [],
    dataset: {},
    parentElement: null,
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    getAttribute(k) { return this.attrs[k] ?? null; },
    hasAttribute(k) { return k in this.attrs; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    matches(sel) {
      return sel.split(',').some((part) => {
        const s = part.trim();
        if (s === 'article') return this.tagName === 'ARTICLE';
        if (s === 'button') return this.tagName === 'BUTTON';
        if (s === '[role="button"]') return this.attrs.role === 'button';
        if (s === '[id$="-author"]') return String(this.attrs.id || '').endsWith('-author');
        if (s === '[role="group"]') return this.attrs.role === 'group';
        if (s === 'a[href*="/status/"]') return this.tagName === 'A' && String(this.attrs.href || '').includes('/status/');
        if (s === 'button[data-slot="xds-menu-trigger"]') return this.tagName === 'BUTTON' && this.attrs['data-slot'] === 'xds-menu-trigger';
        if (s === 'use[href="#icon-more-dots-hor"]') return this.tagName === 'USE' && this.attrs.href === '#icon-more-dots-hor';
        return false;
      });
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    append(...kids) {
      for (const k of kids) {
        if (k && typeof k === 'object') k.parentElement = this;
        this.children.push(k);
      }
    },
    appendChild(k) { this.append(k); return k; },
    insertBefore(node, ref) {
      node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      inserted.push({ container: this.attrs.id || this.tagName, before: ref?.attrs?.id || ref?.tagName || null, node });
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
  });

  const body = makeNode('body', { id: 'body' });
  const article = makeNode('article', { id: 'art-1' });
  const header = makeNode('div', { id: 'header' });
  const author = makeNode('div', { id: 't-9003-author' });
  author.append(makeNode('a', { href: '/creator' }));
  const timeLink = makeNode('a', { id: 't-9003-time', href: '/creator/status/9003' });
  const rightBtns = makeNode('div', { id: 'rightBtns' });
  const grokBtn = makeNode('button', { id: 'grokBtn' });
  const moreBtn = makeNode('button', { id: 'moreBtn', 'data-slot': 'xds-menu-trigger' });
  const moreSvg = makeNode('svg');
  moreSvg.append(makeNode('use', { href: '#icon-more-dots-hor' }));
  moreBtn.append(moreSvg);
  rightBtns.append(grokBtn, moreBtn);
  header.append(author, timeLink, rightBtns);
  article.append(header);
  body.append(article);

  const NOW = Date.now();
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const doc = {
    body,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
  };
  const sandbox = {
    location: { pathname: '/home' },
    getComputedStyle: (el) => el?.style || { display: 'flex', flexDirection: 'row', backgroundColor: 'rgb(255, 255, 255)' },
    document: doc,
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: { get: async (k) => ({ [k]: { show: { velocity: true } } }) },
        onChanged: { addListener: () => {} },
      },
    },
    XIRRel: {
      session: () => session,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => (id === '9003' ? { id: '9003', views: 5000, createdAt: NOW - 3_600_000, isReply: false } : null),
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(velocityCode, sandbox);
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].container, 'rightBtns', '应挂在 x-web 右上角按钮组容器内');
  assert.equal(inserted[0].before, 'grokBtn', '应插在 Grok / ··· 左侧');
  assert.equal(inserted[0].node.dataset.xirV, 'hot');
});

test('P2-10：velocity.js isRowFlex 跳过 display:block 包裹层，仅挂载到 flex / inline-flex 横向行', async () => {
  const inserted = [];
  const makeNode = (id, { style = { display: 'flex', flexDirection: 'row' }, isBtn = false } = {}) => ({
    id,
    tagName: isBtn ? 'BUTTON' : 'DIV',
    style,
    children: [],
    dataset: {},
    parentElement: null,
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children[this.children.length - 1] || null; },
    matches: (s) => isBtn && s.includes('button'),
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    appendChild(k) { this.append(k); return k; },
    append(...kids) {
      for (const k of kids) {
        if (k && typeof k === 'object') k.parentElement = this;
        this.children.push(k);
      }
    },
    insertBefore(node, ref) {
      node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      inserted.push({ container: this.id, before: ref?.id || null, node });
    },
    contains(target) {
      let cur = target;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    },
  });

  const article = makeNode('article');
  const headerRow = makeNode('headerRow', { style: { display: 'flex', flexDirection: 'row' } });
  const nameEl = makeNode('userName');
  const inlineFlexRow = makeNode('inlineFlexRow', { style: { display: 'inline-flex', flexDirection: 'row' } });
  const blockWrap = makeNode('blockWrap', { style: { display: 'block', flexDirection: 'row' } });
  const caret = makeNode('caret', { style: { display: 'block' }, isBtn: true });
  const timeLink = {
    parentElement: nameEl,
    querySelector: (s) => (s === 'time' ? {} : null),
    getAttribute: () => '/alice/status/9004',
  };
  headerRow.parentElement = article;
  blockWrap.append(caret);
  inlineFlexRow.append(blockWrap);
  headerRow.append(nameEl, inlineFlexRow);
  article.querySelector = (s) => (s === '[data-testid="User-Name"]' ? nameEl : null);
  article.querySelectorAll = (s) => {
    if (s === '[data-testid="caret"]') return [caret];
    if (s === 'a[href*="/status/"]') return [timeLink];
    return [];
  };

  const NOW = Date.now();
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const doc = {
    body: { style: { backgroundColor: 'rgb(255, 255, 255)' } },
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: () => article,
    querySelectorAll: (s) => (s === 'article[data-testid="tweet"]' ? [article] : []),
  };
  const sandbox = {
    location: { pathname: '/home' },
    getComputedStyle: (el) => el?.style || { display: 'block', flexDirection: 'row', backgroundColor: 'rgb(255, 255, 255)' },
    document: doc,
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: { get: async (k) => ({ [k]: { show: { velocity: true } } }) },
        onChanged: { addListener: () => {} },
      },
    },
    XIRRel: {
      session: () => session,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => (id === '9004' ? { id: '9004', views: 2000, createdAt: NOW - 3_600_000, isReply: false } : null),
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(velocityCode, sandbox);
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].container, 'inlineFlexRow', '应跳过 display:block 包裹层，挂载到 inline-flex 横向行');
  assert.equal(inserted[0].before, 'blockWrap');
});
