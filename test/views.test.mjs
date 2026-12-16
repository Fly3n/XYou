import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const pageCoreCode = readFileSync(new URL('../src/content/page-core.js', import.meta.url), 'utf8');
const viewsCode = readFileSync(new URL('../src/content/views.js', import.meta.url), 'utf8');

function createEl(tag, attrs = {}) {
  const el = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    className: attrs.className || '',
    textContent: attrs.textContent || '',
    dataset: {},
    attrs: { ...attrs },
    children: [],
    parentElement: null,
    title: '',
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
    },
    getAttribute(k) { return this.attrs[k] ?? null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(n) {
      this.append(n);
      return n;
    },
    append(...nodes) {
      for (const n of nodes) {
        n.parentElement = this;
        this.children.push(n);
      }
    },
    insertBefore(node, ref) {
      if (node.parentElement) {
        const oldIdx = node.parentElement.children.indexOf(node);
        if (oldIdx >= 0) node.parentElement.children.splice(oldIdx, 1);
      }
      node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    matches(sel) {
      return sel.split(',').some((part) => {
        const s = part.trim();
        if (s === '.xir-views') return this.className.split(/\s+/).includes('xir-views');
        if (s === '.xir-views-num') return this.className.split(/\s+/).includes('xir-views-num');
        if (s === '.xir-views-tip') return this.className.split(/\s+/).includes('xir-views-tip');
        if (s === 'article') return this.tagName === 'ARTICLE';
        if (s === 'article[data-testid="tweet"]') return this.tagName === 'ARTICLE' && this.attrs['data-testid'] === 'tweet';
        if (s === '[data-testid="User-Name"]') return this.attrs['data-testid'] === 'User-Name';
        if (s === '[id$="-author"]') return String(this.attrs.id || '').endsWith('-author');
        if (s === '[data-post-avatar]') return 'data-post-avatar' in this.attrs;
        if (s === '[data-engagement-action]') return 'data-engagement-action' in this.attrs;
        if (s === '[data-engagement-action="like"]') return this.attrs['data-engagement-action'] === 'like';
        if (s === '[data-engagement-action="reply"]') return this.attrs['data-engagement-action'] === 'reply';
        if (s === '[data-engagement-action="bookmark"]') return this.attrs['data-engagement-action'] === 'bookmark';
        if (s === 'use[href="#icon-heart"]') return this.tagName === 'USE' && this.attrs.href === '#icon-heart';
        if (s === 'use[href="#icon-reply"]') return this.tagName === 'USE' && this.attrs.href === '#icon-reply';
        if (s === 'use[href="#icon-bookmark"]') return this.tagName === 'USE' && this.attrs.href === '#icon-bookmark';
        if (s === 'button') return this.tagName === 'BUTTON';
        if (s === 'a') return this.tagName === 'A';
        if (s === '[role="button"]') return this.attrs.role === 'button';
        if (s === '[data-testid="like"]') return this.attrs['data-testid'] === 'like';
        if (s === '[data-testid="unlike"]') return this.attrs['data-testid'] === 'unlike';
        if (s === '[data-testid="reply"]') return this.attrs['data-testid'] === 'reply';
        if (s === '[data-testid="bookmark"]') return this.attrs['data-testid'] === 'bookmark';
        if (s === '[data-testid="removeBookmark"]') return this.attrs['data-testid'] === 'removeBookmark';
        if (s === '[role="group"]') return this.attrs.role === 'group';
        if (s === 'a[href*="/status/"]') return this.tagName === 'A' && String(this.attrs.href || '').includes('/status/');
        if (s === 'a[href*="/analytics"]') return this.tagName === 'A' && String(this.attrs.href || '').includes('/analytics');
        if (s === 'time') return this.tagName === 'TIME';
        if (s === 'svg path') return this.tagName === 'PATH' && this.parentElement?.tagName === 'SVG';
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
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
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
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
  };
  return el;
}

function createViewsSandbox(opts = {}) {
  let observeCount = 0;
  let disconnectCount = 0;
  let storageListener = null;
  const session = opts.session || { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const snapData = {
    'snap:uid-1': opts.snap || {
      show: { views: true },
    },
  };
  const body = opts.body ?? createEl('body');
  const doc = {
    documentElement: { lang: opts.lang || 'zh-CN' },
    visibilityState: 'visible',
    body,
    createElement: (tag) => createEl(tag),
    createElementNS: (_ns, tag) => createEl(tag),
    querySelector: (sel) => body?.querySelector(sel) || null,
    querySelectorAll: (sel) => body?.querySelectorAll(sel) || [],
    addEventListener: () => {},
  };
  const sandbox = {
    location: { pathname: opts.pathname || '/home' },
    document: doc,
    getComputedStyle: () => ({ backgroundColor: opts.dark ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)' }),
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
  runInNewContext(viewsCode, sandbox);
  return {
    api: sandbox.XIRViews,
    body,
    getCounts: () => ({ observeCount, disconnectCount }),
    triggerSnap: (newValue) => storageListener?.({ 'snap:uid-1': { newValue } }, 'local'),
  };
}

function makeTweetArticle(tid, { withNativeAnalytics = false } = {}) {
  const article = createEl('article', { 'data-testid': 'tweet' });
  const nameEl = createEl('div', { 'data-testid': 'User-Name' });
  const statusLink = createEl('a', { href: `/alice/status/${tid}` });
  statusLink.append(createEl('time'));
  const group = createEl('div', { role: 'group' });

  const replySlot = createEl('div');
  replySlot.append(createEl('button', { 'data-testid': 'reply' }));
  const likeSlot = createEl('div');
  likeSlot.append(createEl('button', { 'data-testid': 'like' }));
  const bmSlot = createEl('div');
  bmSlot.append(createEl('button', { 'data-testid': 'bookmark' }));

  group.append(replySlot, likeSlot);
  if (withNativeAnalytics) {
    const nativeSlot = createEl('div');
    nativeSlot.append(createEl('a', { href: `/alice/status/${tid}/analytics` }));
    group.append(nativeSlot);
  }
  group.append(bmSlot);
  article.append(nameEl, statusLink, group);
  return { article, group, likeSlot, bmSlot };
}

test('formatViews：支持中文默认（1.7万/1.2亿）与英文可选（17.4K/1.2M）两种官方格式，并带精确查看数提示', () => {
  const { api } = createViewsSandbox();
  // 中文版（默认）
  assert.deepEqual({ ...api.formatViews(0, 'zh') }, { label: '0', title: '0 次查看' });
  assert.deepEqual({ ...api.formatViews(426, 'zh') }, { label: '426', title: '426 次查看' });
  assert.deepEqual({ ...api.formatViews(7899, 'zh') }, { label: '7,899', title: '7,899 次查看' });
  assert.deepEqual({ ...api.formatViews(9999, 'zh') }, { label: '9,999', title: '9,999 次查看' });
  assert.deepEqual({ ...api.formatViews(10000, 'zh') }, { label: '1万', title: '10,000 次查看' });
  assert.deepEqual({ ...api.formatViews(17420, 'zh') }, { label: '1.7万', title: '17,420 次查看' });
  assert.deepEqual({ ...api.formatViews(125000, 'zh') }, { label: '12.5万', title: '125,000 次查看' });
  assert.deepEqual({ ...api.formatViews(1250000, 'zh') }, { label: '125万', title: '1,250,000 次查看' });
  assert.deepEqual({ ...api.formatViews(120000000, 'zh') }, { label: '1.2亿', title: '120,000,000 次查看' });
  // 英文版（可选）
  assert.deepEqual({ ...api.formatViews(1500, 'en') }, { label: '1,500', title: '1,500 views' });
  assert.deepEqual({ ...api.formatViews(10000, 'en') }, { label: '10K', title: '10,000 views' });
  assert.deepEqual({ ...api.formatViews(17420, 'en') }, { label: '17.4K', title: '17,420 views' });
  assert.deepEqual({ ...api.formatViews(125600, 'en') }, { label: '126K', title: '125,600 views' });
  assert.deepEqual({ ...api.formatViews(999600, 'en') }, { label: '1M', title: '999,600 views' });
  assert.deepEqual({ ...api.formatViews(2400000, 'en') }, { label: '2.4M', title: '2,400,000 views' });
  assert.deepEqual({ ...api.formatViews(12450000, 'en') }, { label: '12.5M', title: '12,450,000 views' });
  assert.equal(api.formatViews(null, 'zh'), null);
  assert.equal(api.formatViews(-1, 'zh'), null);
});

test('views.js 挂载位置与防重复：插在点赞右侧、书签左侧，原生已有浏览量则跳过', async () => {
  const metrics = {
    '1001': { id: '1001', views: 12345 },
    '1002': { id: '1002', views: 888 },
  };
  const body = createEl('body');
  const t1 = makeTweetArticle('1001');
  const t2 = makeTweetArticle('1002', { withNativeAnalytics: true });
  body.append(t1.article, t2.article);

  const stableSession = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const { api, triggerSnap, getCounts } = createViewsSandbox({
    body,
    dark: true,
    session: stableSession,
    XIRRel: {
      session: () => stableSession,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => metrics[id] || null,
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  api.scanPage();

  // t1：插在 likeSlot 之后、bmSlot 之前
  const idxLike = t1.group.children.indexOf(t1.likeSlot);
  const idxBm = t1.group.children.indexOf(t1.bmSlot);
  const viewsEl = t1.group.querySelector('.xir-views');
  assert.ok(viewsEl, '正常推文应插入 .xir-views');
  assert.equal(t1.group.children.indexOf(viewsEl), idxLike + 1, '应紧跟点赞槽位之后');
  assert.equal(idxBm, idxLike + 2, '应在书签槽位之前');
  assert.equal(viewsEl.querySelector('.xir-views-num').textContent, '1.2万');
  assert.equal(viewsEl.querySelector('.xir-views-tip').textContent, '12,345 次查看');
  assert.equal(viewsEl.getAttribute('aria-label'), '12,345 次查看');
  assert.equal(viewsEl.title, '', '改用即时 CSS 浮层，不挂延迟原生 title');
  assert.equal(viewsEl.dataset.xirTheme, 'dark');

  // 切换为英文格式：实时刷新为 12.3K
  triggerSnap({ show: { views: true, viewsFormat: 'en' } });
  api.scanPage();
  assert.equal(viewsEl.querySelector('.xir-views-num').textContent, '12.3K');
  assert.equal(viewsEl.querySelector('.xir-views-tip').textContent, '12,345 views');

  // t2：原生已有 /analytics 入口，绝不重复插入
  assert.equal(t2.group.querySelector('.xir-views'), null, '原生已显示浏览量时应跳过');

  // 关闭开关后立刻 disconnect 观察器并清理 DOM
  const beforeDis = getCounts().disconnectCount;
  triggerSnap({ show: { views: false } });
  assert.ok(getCounts().disconnectCount > beforeDis, '关闭开关应断开观察器');
  assert.equal(t1.group.querySelector('.xir-views'), null, '关闭开关应清理已注入节点');
});

test('views.js 帖子详情页焦点主帖跳过：官方时间行自带查看数，不在主帖底部重复添加，但评论区回复仍正常显示', async () => {
  const metrics = {
    '2001': { id: '2001', views: 10500 },
    '2002': { id: '2002', views: 320 },
  };
  const body = createEl('body');
  const focal = makeTweetArticle('2001'); // 详情页焦点主帖（不含 group 内 analytics）
  const reply = makeTweetArticle('2002'); // 评论区回复
  body.append(focal.article, reply.article);

  const stableSession = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const { api } = createViewsSandbox({
    body,
    pathname: '/alice/status/2001',
    session: stableSession,
    XIRRel: {
      session: () => stableSession,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => metrics[id] || null,
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  api.scanPage();

  assert.equal(focal.group.querySelector('.xir-views'), null, '帖子详情页焦点主帖不应重复插入浏览量');
  const replyViews = reply.group.querySelector('.xir-views');
  assert.ok(replyViews, '详情页下方评论仍应正常显示浏览量');
  assert.equal(replyViews.querySelector('.xir-views-num').textContent, '320');
});

test('page-core.js：后台页收到快照切回前台自动恢复观察器、onlyOurs 不吞 href 变化、closeMenu 不误点无关兄弟节点', async () => {
  const listeners = new Map();
  let observeCount = 0;
  let disconnectCount = 0;
  let visibilityState = 'hidden';
  let siblingClicked = 0;
  let escDispatched = 0;

  const layers = {
    children: [],
    contains(n) { return n === menu || n === wrapper; },
  };
  const unrelatedBtn = {
    contains: () => false,
    getBoundingClientRect: () => ({ width: 80, height: 32 }),
    dispatchEvent: () => { siblingClicked++; return true; },
  };
  const menu = {
    closest: () => menu,
    contains: (n) => n === menu,
    parentElement: null,
  };
  const wrapper = {
    children: [unrelatedBtn, menu],
    parentElement: layers,
  };
  menu.parentElement = wrapper;
  layers.children = [wrapper];

  const doc = {
    body: createEl('body'),
    get visibilityState() { return visibilityState; },
    getElementById: (id) => (id === 'layers' ? layers : null),
    activeElement: { dispatchEvent: (e) => { if (e.key === 'Escape') escDispatched++; return true; } },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
  };

  let snapCb = null;
  const stableSession = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const ctx = {
    console,
    document: doc,
    window: { innerWidth: 1280, innerHeight: 800, getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }) },
    location: { pathname: '/home' },
    KeyboardEvent: class KeyboardEvent { constructor(t, opts = {}) { this.type = t; Object.assign(this, opts); } },
    MouseEvent: class MouseEvent { constructor(t, opts = {}) { this.type = t; Object.assign(this, opts); } },
    PointerEvent: class PointerEvent { constructor(t, opts = {}) { this.type = t; Object.assign(this, opts); } },
    requestAnimationFrame: (fn) => fn(),
    MutationObserver: class MutationObserver {
      observe() { observeCount++; }
      disconnect() { disconnectCount++; }
    },
    chrome: {
      runtime: { id: 'test-ext' },
      storage: {
        local: { get: async () => ({ 'snap:uid-1': { show: { views: true } } }) },
        onChanged: { addListener: (fn) => { snapCb = fn; } },
      },
    },
    XIRRel: {
      session: () => stableSession,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: () => null,
    },
  };
  ctx.globalThis = ctx;
  runInNewContext(pageCoreCode, ctx);
  runInNewContext(viewsCode, ctx);
  await new Promise((r) => setTimeout(r, 10));

  // 1) 后台态收到新快照：当前不应启动观察器，但 views watcher 保持登记；切回前台后必须自动恢复 observe
  snapCb({ 'snap:uid-1': { newValue: { show: { views: true, viewsFormat: 'en' } } } }, 'local');
  assert.equal(observeCount, 0, '后台标签页不应启动观察器');
  visibilityState = 'visible';
  for (const fn of listeners.get('visibilitychange') || []) fn();
  assert.equal(observeCount, 1, '切回前台后应自动恢复观察器');

  // 2) onlyOurs 不得把非插件节点的 href 属性变更误判为插件自身变更
  const externalLink = { closest: () => null };
  assert.equal(ctx.XIRPage.onlyOurs({ type: 'attributes', target: externalLink, addedNodes: [], removedNodes: [] }), false);

  // 3) closeMenu 找不到全屏遮罩时绝不能点击无关兄弟按钮，应安全走 Escape
  ctx.XIRPage.closeMenu(menu);
  assert.equal(siblingClicked, 0, '无遮罩时不得误触无关兄弟按钮');
  assert.equal(escDispatched, 1, '无遮罩时应回退发送 Escape');
});

test('views.js + page-core.js 新版 x-web DOM：无 data-testid / 无 <time>、svg use 图标识别与嵌套引用帖隔离', async () => {
  const metrics = {
    '3001': { id: '3001', views: 25600 },
    '3002': { id: '3002', views: 500 },
  };
  const body = createEl('body');

  // 新版 x-web 主帖（无 data-testid、无 <time>、按钮用 data-engagement-action / use[href]）
  const article = createEl('article');
  const author = createEl('div', { id: 'post-3001-author' });
  author.append(createEl('a', { href: '/alice', textContent: '@alice' }));
  const timeLink = createEl('a', { id: 'post-3001-time', href: '/alice/status/3001', textContent: '5m' });
  const quoteArticle = createEl('article');
  const quoteAuthor = createEl('div', { id: 'post-3002-author' });
  quoteAuthor.append(createEl('span', { textContent: '@quoted_user' }));
  const quoteLink = createEl('a', { id: 'post-3002-time', href: '/quoted_user/status/3002' });
  quoteArticle.append(quoteAuthor, quoteLink);

  const group = createEl('div', { role: 'group' });
  const replySlot = createEl('div');
  const replyBtn = createEl('button');
  const replySvg = createEl('svg');
  replySvg.append(createEl('use', { href: '#icon-reply' }));
  replyBtn.append(replySvg);
  replySlot.append(replyBtn);

  const likeSlot = createEl('div');
  const likeBtn = createEl('button', { 'data-engagement-action': 'like' });
  const likeSvg = createEl('svg');
  likeSvg.append(createEl('use', { href: '#icon-heart' }));
  likeBtn.append(likeSvg);
  likeSlot.append(likeBtn);

  const bmSlot = createEl('div');
  bmSlot.append(createEl('button', { 'data-engagement-action': 'bookmark' }));
  group.append(replySlot, likeSlot, bmSlot);
  article.append(author, timeLink, quoteArticle, group);

  // 非推文通知卡片（无操作栏/无作者/无 avatar 标记，应被 tweetsOf 排除）
  const notifLikeCard = createEl('article', { 'aria-labelledby': 'notif-1' });
  body.append(article, notifLikeCard);

  const stableSession = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const { api } = createViewsSandbox({
    body,
    session: stableSession,
    XIRRel: {
      session: () => stableSession,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => metrics[id] || null,
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  api.scanPage();

  const viewsEl = group.querySelector('.xir-views');
  assert.ok(viewsEl, 'x-web 推文应正确挂载 .xir-views');
  assert.equal(group.children.indexOf(viewsEl), group.children.indexOf(likeSlot) + 1, '应紧跟 x-web 点赞槽位之后');
  assert.equal(viewsEl.querySelector('.xir-views-num').textContent, '2.6万');
  assert.equal(notifLikeCard.querySelector('.xir-views'), null, '非推文通知卡不应被误处理');
});

test('P1-1/P1-2/P1-5/P1-6/P2-8/P2-11：page-core.js + content.js + views.js DOM 审计修复全覆盖', async () => {
  const contentCode = readFileSync(new URL('../src/content/content.js', import.meta.url), 'utf8');

  function makeDomEl(tag, attrs = {}) {
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      attrs: { ...attrs },
      dataset: {},
      children: [],
      parentElement: null,
      _text: attrs.textContent || '',
      get className() { return this.attrs.class || ''; },
      set className(v) { this.attrs.class = String(v || ''); },
      get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; },
      set textContent(v) { this.children = []; this._text = String(v ?? ''); },
      get lastElementChild() { return this.children[this.children.length - 1] || null; },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
      },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      hasAttribute(k) { return k in this.attrs; },
      append(...nodes) {
        for (const n of nodes) {
          n.parentElement = this;
          this.children.push(n);
        }
      },
      appendChild(n) { this.append(n); return n; },
      insertBefore(node, ref) {
        if (node.parentElement) {
          const i = node.parentElement.children.indexOf(node);
          if (i >= 0) node.parentElement.children.splice(i, 1);
        }
        node.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
      },
      remove() {
        if (!this.parentElement) return;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      },
      contains(other) {
        let cur = other;
        while (cur) { if (cur === this) return true; cur = cur.parentElement; }
        return false;
      },
      matchesSimple(part) {
        let rest = part.trim();
        const tagM = rest.match(/^[a-zA-Z0-9_-]+/);
        if (tagM) {
          if (this.tagName !== tagM[0].toUpperCase()) return false;
          rest = rest.slice(tagM[0].length);
        }
        for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
          if (!this.className.split(/\s+/).includes(m[1])) return false;
        }
        for (const m of rest.matchAll(/\[([^\]=*^$]+)(?:([*^$]?=)"([^"]*)")?\]/g)) {
          const [, attr, op, val] = m;
          const actual = this.getAttribute(attr);
          if (actual === null) return false;
          if (op === '=' && actual !== val) return false;
          if (op === '*=' && !actual.includes(val)) return false;
          if (op === '^=' && !actual.startsWith(val)) return false;
          if (op === '$=' && !actual.endsWith(val)) return false;
        }
        return true;
      },
      matches(sel) {
        return sel.split(',').some((branch) => {
          const tokens = branch.trim().split(/\s+/).filter(Boolean);
          if (!tokens.length || !this.matchesSimple(tokens[tokens.length - 1])) return false;
          let cur = this.parentElement;
          for (let i = tokens.length - 2; i >= 0; i--) {
            let ok = false;
            while (cur) {
              if (cur.matchesSimple(tokens[i])) { ok = true; cur = cur.parentElement; break; }
              cur = cur.parentElement;
            }
            if (!ok) return false;
          }
          return true;
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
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
    };
    return el;
  }

  // ---- P1-1: detectHandle & RESERVED ----
  const body = makeDomEl('body');
  const htmlEl = makeDomEl('html');
  htmlEl.append(body);

  // <main> nav 中的其他用户链接绝不能被 detectHandle 误认
  const mainEl = makeDomEl('main');
  const mainNav = makeDomEl('nav');
  mainNav.append(makeDomEl('a', { href: '/stranger_in_main' }));
  mainEl.append(mainNav);

  // <header> nav 包含保留路由（/money, /creator-studio）和带 icon-person 的个人资料链接
  const headerEl = makeDomEl('header');
  const headerNav = makeDomEl('nav');
  headerNav.append(
    makeDomEl('a', { href: '/home' }),
    makeDomEl('a', { href: '/money' }),
    makeDomEl('a', { href: '/creator-studio' }),
    makeDomEl('a', { href: '/some_other_link' }),
  );
  const profileA = makeDomEl('a', { href: '/real_me' });
  const profileSvg = makeDomEl('svg');
  profileSvg.append(makeDomEl('use', { href: '#icon-person' }));
  profileA.append(profileSvg);
  headerNav.append(profileA);
  headerEl.append(headerNav);
  body.append(mainEl, headerEl);

  let msgListener = null;
  let bodyBg = 'rgba(0, 0, 0, 0)';
  let htmlBg = 'rgb(21, 32, 43)'; // dim
  const stableSession = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'real_me' };
  const doc = {
    documentElement: htmlEl,
    body,
    visibilityState: 'visible',
    createElement: (t) => makeDomEl(t),
    createElementNS: (_ns, t) => makeDomEl(t),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener: () => {},
  };
  const sandbox = {
    location: { pathname: '/alice/status/5000' },
    document: doc,
    window: { addEventListener: () => {} },
    getComputedStyle: (el) => ({ backgroundColor: el === htmlEl ? htmlBg : bodyBg }),
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: {
        id: 'test-ext',
        getManifest: () => ({ version: '0.47.0' }),
        onMessage: { addListener: (fn) => { msgListener = fn; } },
        sendMessage: async () => null,
      },
      storage: {
        local: { get: async () => ({ 'snap:uid-1': { show: { views: true } } }) },
        onChanged: { addListener: () => {} },
      },
    },
    XIRRel: {
      session: () => stableSession,
      sessionUserId: () => '1',
      onSession: () => {},
      onDataChange: () => {},
      notificationsTaps: [],
      repliesTaps: [],
      postsTaps: [],
      rel: new Map(),
      tweets: new Map(),
      convOwners: new Map(),
      tweetMetric: (id) => (id === '7001' ? { id: '7001', views: 500 } : null),
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(contentCode, sandbox);
  runInNewContext(viewsCode, sandbox);
  await new Promise((r) => setTimeout(r, 10));

  const { XIRPage, XIRViews } = sandbox;
  assert.ok(XIRPage.RESERVED.has('money') && XIRPage.RESERVED.has('creator-studio') && XIRPage.RESERVED.has('articles'));

  let pingRes = null;
  msgListener({ type: 'xir:ping' }, {}, (r) => { pingRes = r; });
  assert.equal(pingRes.handle, 'real_me', '应优先匹配 header nav 中带 icon-person 的个人资料链接，跳过 /money 与 <main> nav');

  // 移除 profileA 的 icon，改用 aria-label="个人资料"
  profileA.children = [];
  profileA.setAttribute('aria-label', '个人资料');
  msgListener({ type: 'xir:ping' }, {}, (r) => { pingRes = r; });
  assert.equal(pingRes.handle, 'real_me', '应匹配 aria-label="个人资料"');

  // 移除 profileA，验证绝不拾取 <main> nav
  profileA.remove();
  headerNav.children = [makeDomEl('a', { href: '/money' }), makeDomEl('a', { href: '/articles' })];
  msgListener({ type: 'xir:ping' }, {}, (r) => { pingRes = r; });
  assert.equal(pingRes.handle, null, 'header nav 只有保留路由时绝不越界拾取 <main> nav');

  // ---- P1-6: transparent body alpha -> fallback to documentElement, then light ----
  assert.equal(XIRPage.isDarkPage(), true, 'body rgba(0,0,0,0) 应回退检查 html rgb(21,32,43) 识别为暗色');
  const dimTweet = makeDomEl('article', { 'data-testid': 'tweet' });
  dimTweet.append(
    makeDomEl('div', { 'data-testid': 'User-Name' }),
    makeDomEl('a', { href: '/u/status/7001' }),
  );
  const dimGroup = makeDomEl('div', { role: 'group' });
  const dimLikeSlot = makeDomEl('div');
  dimLikeSlot.append(makeDomEl('button', { 'data-testid': 'like' }));
  dimGroup.append(dimLikeSlot);
  dimTweet.append(dimGroup);
  body.append(dimTweet);
  XIRViews.scanPage();
  assert.equal(dimGroup.querySelector('.xir-views')?.dataset.xirTheme, 'dim', 'views.js 应识别 html 的 dim 主题');

  htmlBg = 'rgba(0, 0, 0, 0)';
  assert.equal(XIRPage.isDarkPage(), false, 'body 与 html 均透明时应默认浅色');
  XIRViews.scanPage();
  assert.equal(dimGroup.querySelector('.xir-views')?.dataset.xirTheme, 'light', 'views.js 均透明时应默认 light');
  dimTweet.remove();

  // ---- P1-2: tweetIdOf excludes text links, prioritizes data-href over links[0], focal detail fallback ----
  const notifWrap = makeDomEl('div', { 'data-href': '/alice/status/4001' });
  const notifArt = makeDomEl('article');
  const notifAuthor = makeDomEl('div', { id: 'p4001-author' });
  notifAuthor.append(makeDomEl('a', { href: '/alice', textContent: '@alice' }));
  const notifText = makeDomEl('div', { id: 'p4001-text' });
  notifText.append(makeDomEl('a', { href: '/other/status/9999' })); // 正文内引用链接应被排除
  const mediaLink = makeDomEl('a', { href: '/alice/status/8888/photo/1' }); // 非精确 links[0]
  notifArt.append(notifAuthor, notifText, mediaLink);
  notifWrap.append(notifArt);
  body.append(notifWrap);
  assert.equal(XIRPage.tweetIdOf(notifArt), '4001', '应排除正文内 status 链接并优先使用 closest([data-href]) 而非非精确 links[0]');
  notifWrap.remove();

  // 详情页 /alice/status/5000：上方父帖无 status 链接也不应抢占 pathId，焦点主帖含 xwebDetailAuthor 才回退 pathId
  const parentArt = makeDomEl('article');
  const parentAuthor = makeDomEl('div', { id: 'parent-author' });
  parentAuthor.append(makeDomEl('a', { href: '/bob', textContent: '@bob' }));
  parentArt.append(parentAuthor);

  const focalArt = makeDomEl('article');
  const outerCol = makeDomEl('div', { class: 'flex flex-col items-start' });
  const innerAuthor = makeDomEl('div', { class: 'flex flex-col items-start' });
  const focalLink = makeDomEl('a', { href: '/alice', textContent: '@alice' });
  innerAuthor.append(focalLink);
  const focalText = makeDomEl('div', { id: 'p5000-text', textContent: '正文' });
  outerCol.append(innerAuthor, focalText);
  focalArt.append(outerCol);
  body.append(parentArt, focalArt);

  assert.equal(XIRPage.tweetIdOf(parentArt), null, '详情页上方父帖不应盲目回退为 pathId');
  assert.equal(XIRPage.tweetIdOf(focalArt), '5000', '详情页焦点主帖（含 detailAuthor）应回退为 pathId');

  // ---- P1-5: mainAuthorOf innermost xwebDetailAuthor & badgeHostOf never returns <a> or inside <a> ----
  assert.equal(XIRPage.mainAuthorOf(focalArt), innerAuthor, 'mainAuthorOf 应选不含 [id$="-text"] 的最内层 flex-col');
  assert.equal(XIRPage.badgeHostOf(innerAuthor), innerAuthor, '子元素是 <a> 时 badgeHostOf 应返回父容器而非 <a>');
  assert.equal(XIRPage.badgeHostOf(focalLink), innerAuthor, '传入 <a> 本身时 badgeHostOf 应返回其父容器');
  const spanInA = makeDomEl('span', { textContent: '@alice' });
  focalLink.append(spanInA);
  assert.equal(XIRPage.badgeHostOf(spanInA), innerAuthor, '传入 <a> 内部节点时 badgeHostOf 应跳出 <a> 返回外部父容器');
  parentArt.remove();
  focalArt.remove();

  // ---- P2-8: isTweetArticle direct-article marker check ----
  const notifOuter = makeDomEl('article');
  const embeddedQuote = makeDomEl('article');
  embeddedQuote.append(makeDomEl('div', { id: 'q1-author' }), makeDomEl('div', { role: 'group' }));
  notifOuter.append(embeddedQuote);
  body.append(notifOuter);
  assert.equal(XIRPage.tweetsOf(body).includes(notifOuter), false, '仅靠嵌套引用帖标记的通知卡不得被误判为推文');
  notifOuter.remove();

  // ---- P2-11: merge legacy & x-web in tweetsOf / authorsOf ----
  const legacyArt = makeDomEl('article', { 'data-testid': 'tweet' });
  const legacyName = makeDomEl('div', { 'data-testid': 'User-Name' });
  legacyArt.append(legacyName);
  const xwebArt = makeDomEl('article');
  const xwebName = makeDomEl('div', { id: 'x1-author' });
  xwebArt.append(xwebName);
  body.append(legacyArt, xwebArt);
  const mergedTweets = XIRPage.tweetsOf(body);
  assert.ok(mergedTweets.includes(legacyArt) && mergedTweets.includes(xwebArt), 'tweetsOf 应合并旧版与 x-web 推文');
  const mergedAuthors = XIRPage.authorsOf(body);
  assert.ok(mergedAuthors.includes(legacyName) && mergedAuthors.includes(xwebName), 'authorsOf 应合并旧版与 x-web 作者');

  // ---- 0 互动回复无 role="group" 时 views.js 仍能挂载在 like 槽位之后 ----
  const zeroReply = makeDomEl('article');
  const zeroAuthor = makeDomEl('div', { id: 'z1-author' });
  zeroAuthor.append(makeDomEl('a', { href: '/bob', textContent: '@bob' }));
  const zeroTime = makeDomEl('a', { id: 'z1-time', href: '/bob/status/7001' });
  const zeroBar = makeDomEl('div'); // 无 role="group"
  const zReply = makeDomEl('div', { 'data-engagement-action': 'reply' });
  const zRt = makeDomEl('div', { 'data-engagement-action': 'retweet' });
  const zLike = makeDomEl('div', { 'data-engagement-action': 'like' });
  const zBm = makeDomEl('div', { 'data-engagement-action': 'bookmark' });
  zeroBar.append(zReply, zRt, zLike, zBm);
  zeroReply.append(zeroAuthor, zeroTime, zeroBar);
  body.append(zeroReply);
  XIRViews.scanPage();
  const zViews = zeroBar.querySelector('.xir-views');
  assert.ok(zViews, '0 互动回复无 role="group" 时也应渲染 .xir-views');
  assert.equal(zeroBar.children.indexOf(zViews), zeroBar.children.indexOf(zLike) + 1, '应插在 like 槽位之后');
  assert.equal(zeroBar.children.indexOf(zViews) + 1, zeroBar.children.indexOf(zBm), '应插在 bookmark 槽位之前');

  // ---- 详情页焦点主帖含 -ms-12 头像与展开的「回复 @xxx」提示时，绝不误标头像或回复提示 ----
  const focalDup = makeDomEl('article');
  const avatarWrap = makeDomEl('div', { class: 'relative z-10 shrink-0' });
  const avatarLink = makeDomEl('a', { href: '/skynet_tiantian' });
  const avatarDiv = makeDomEl('div', { class: 'x-avatar' });
  avatarDiv.append(makeDomEl('img', { alt: '@skynet_tiantian' }));
  avatarLink.append(avatarDiv);
  avatarWrap.append(avatarLink);

  const realAuthor = makeDomEl('div', { class: 'flex flex-col items-start min-w-0' });
  const nameRow = makeDomEl('span');
  nameRow.append(makeDomEl('a', { href: '/skynet_tiantian', textContent: '冻梨dlidex' }));
  const handleRow = makeDomEl('span');
  handleRow.append(makeDomEl('a', { href: '/skynet_tiantian', textContent: '@skynet_tiantian' }));
  realAuthor.append(nameRow, handleRow);

  const replyHint = makeDomEl('div', { class: 'flex flex-col items-start gap-2' });
  const replyHintInner = makeDomEl('div', { textContent: '回复 ' });
  replyHintInner.append(makeDomEl('a', { href: '/skynet_tiantian', textContent: '@skynet_tiantian' }));
  replyHint.append(replyHintInner);

  focalDup.append(avatarWrap, realAuthor, replyHint);
  body.append(focalDup);
  assert.equal(XIRPage.mainAuthorOf(focalDup), realAuthor, '应只命中真实作者块，绝不命中头像或「回复 @xxx」提示');
  const dupAuthors = XIRPage.authorsOf(focalDup);
  assert.equal(dupAuthors.length, 1, '焦点主帖只应返回 1 个作者容器，绝不重复');
  assert.equal(dupAuthors[0], realAuthor);
  assert.equal(XIRPage.badgeHostOf(realAuthor), nameRow, '焦点主帖标签应挂在第一行昵称（蓝V 后），与右侧流速角标同一水平线');

  // ---- 焦点主帖昵称含 emoji <img>、蓝标 <div> 时，始终钉死在第一行昵称行末尾绝不钻进蓝标 div ----
  const focalEmoji = makeDomEl('article');
  const emojiAuthor = makeDomEl('div', { class: 'flex flex-col items-start min-w-0' });
  const emojiNameRow = makeDomEl('span', { class: 'flex shrink-0 items-center gap-1' });
  const emojiNameLink = makeDomEl('a', { href: '/evanpunk2077', textContent: '画师@伪装' });
  emojiNameLink.append(makeDomEl('img', { alt: '🎨' }));
  const verifiedDiv = makeDomEl('div', { class: 'flex shrink-0 items-center gap-1' });
  verifiedDiv.append(makeDomEl('span', { 'aria-label': '认证账号' }));
  emojiNameRow.append(emojiNameLink, verifiedDiv);
  const emojiHandleRow = makeDomEl('span', { class: 'flex items-center gap-2' });
  emojiHandleRow.append(makeDomEl('a', { href: '/evanpunk2077', textContent: '@evanpunk2077' }));
  emojiAuthor.append(emojiNameRow, emojiHandleRow);
  focalEmoji.append(emojiAuthor);
  body.append(focalEmoji);

  assert.equal(XIRPage.mainAuthorOf(focalEmoji), emojiAuthor, '昵称含 twemoji <img> 时 findDetailAuthor 不得拒判');
  assert.equal(XIRPage.badgeHostOf(emojiAuthor), emojiNameRow, '即使昵称含 @ 与蓝标 div，badgeHostOf 应钉在第一行昵称行末尾（蓝V 后）');
  assert.equal(XIRPage.badgeHostOf(emojiNameRow), emojiNameRow, '传入昵称行时 badgeHostOf 绝不得钻进蓝标 <div> 内部');

  // 核心回归（evanpunk2077 实测往返跳动）：.xir-badge（2860）与 .xir-rel（互）挂入昵称行后，
  // 再次扫描时必须靠 ownTextOf 免疫，绝不漂移或回退
  const mountedBadge = makeDomEl('span', { class: 'xir-badge', textContent: '2860' });
  const mountedRel = makeDomEl('span', { class: 'xir-chip xir-rel', textContent: '互' });
  emojiNameRow.append(mountedBadge, mountedRel);
  assert.equal(XIRPage.mainAuthorOf(focalEmoji), emojiAuthor, '已挂 .xir-badge 后 findDetailAuthor 仍须命中原容器');
  assert.equal(XIRPage.badgeHostOf(emojiAuthor), emojiNameRow, '已挂 .xir-badge 后 badgeHostOf 仍须钉在第一行昵称行，绝不上下跳动');
  assert.equal(XIRPage.handleOf(emojiAuthor), 'evanpunk2077', 'handleOf 必须忽略 .xir-badge 文本');

  // 短 handle + 徽章数字（如 @lingo24 + 17919 -> @lingo2417919 <= 15 位）在无 <a> 容器中也绝不得误拼 handle
  const shortAuthor = makeDomEl('div');
  shortAuthor.append(
    makeDomEl('span', { textContent: '@lingo24' }),
    makeDomEl('span', { class: 'xir-badge', textContent: '17919' }),
  );
  assert.equal(XIRPage.handleOf(shortAuthor), 'lingo24', '短 handle 旁挂数字徽章时 handleOf 不得拼出错误 handle');

  // 退化兜底（无 flex-col 类名）：必须优先命中 @handle 链接所在行而非昵称行
  emojiAuthor.setAttribute('class', 'min-w-0');
  assert.equal(XIRPage.mainAuthorOf(focalEmoji), emojiHandleRow, '兜底扫描应优先返回 @handle 行而非昵称行，防止加载期上下跳动');
  focalEmoji.remove();

  // x-web 引用帖（嵌套 <article>）：无 author <a>，且含附属组织纯图徽标 <a href="/anomalyco"><img alt="Anomaly"></a>
  const outerArt = makeDomEl('article');
  const outerAuthor = makeDomEl('div', { id: 'p500-author' });
  outerAuthor.append(makeDomEl('a', { href: '/outer_user', textContent: '@outer_user' }));
  const nestedQuote = makeDomEl('article');
  const qHeader = makeDomEl('div', { class: 'flex min-w-0 items-center gap-1' });
  const qAvatar = makeDomEl('div', { class: 'x-avatar' });
  qAvatar.append(makeDomEl('img', { alt: '@opencode' }));
  const qAuthorBox = makeDomEl('div', { class: 'flex items-center gap-1 min-w-0' });
  const qNameSpan = makeDomEl('span', { class: 'flex shrink-0 items-center gap-1' });
  const qAffLink = makeDomEl('a', { href: '/anomalyco', 'aria-label': 'Anomaly' });
  qAffLink.append(makeDomEl('img', { alt: 'Anomaly' }));
  qNameSpan.append(makeDomEl('div', { textContent: 'OpenCode' }), qAffLink);
  const qHandleSpan = makeDomEl('span', { class: 'flex items-center gap-2', textContent: '@opencode' });
  qAuthorBox.append(qNameSpan, qHandleSpan);
  qHeader.append(qAvatar, qAuthorBox);
  nestedQuote.append(qHeader);
  outerArt.append(outerAuthor, nestedQuote);
  body.append(outerArt);

  assert.equal(XIRPage.mainAuthorOf(nestedQuote), qAuthorBox, 'x-web 引用帖无链接作者行应通过 .x-avatar 紧邻兄弟识别');
  assert.equal(XIRPage.handleOf(qAuthorBox), 'opencode', 'handleOf 必须跳过无文本的附属组织图标链接，提取真实 @opencode');
  assert.equal(XIRPage.badgeHostOf(qAuthorBox), qHandleSpan, '引用帖标签应挂在 @handle 行');
  const allOuterAuthors = XIRPage.authorsOf(outerArt);
  assert.ok(allOuterAuthors.includes(outerAuthor) && allOuterAuthors.includes(qAuthorBox), 'authorsOf 应同时返回主帖与引用帖作者容器');
  outerArt.remove();

  // 裸 <a> 作为 nameEl 时 handleOf 应直接读取自身 href，RESERVED 应覆盖新增保留路由
  const bareLink = makeDomEl('a', { href: '/alice', textContent: 'Alice' });
  assert.equal(XIRPage.handleOf(bareLink), 'alice', 'nameEl 本身为非空文本 <a> 时 handleOf 不得返回 null');
  assert.equal(XIRPage.handleOf(makeDomEl('a', { href: '/premium_sign_up', textContent: 'Premium' })), null, 'RESERVED 应拦截 premium_sign_up');

  // 引用卡片回归（2026-12-16 详情页实测）：x-web 引用卡片外层 <div> 同时包含空文本 overlay <a href="/.../status/被引用ID">
  // 与嵌套 <article>（互为兄弟），isInsideQuote 必须拦截该 overlay 链接且 tweetIdOf 必须返回主帖 ID 而非被引用帖 ID
  const quoteDetailArt = makeDomEl('article');
  const qdAuthor = makeDomEl('div', { class: 'flex flex-col items-start min-w-0' });
  const qdName = makeDomEl('span');
  qdName.append(makeDomEl('a', { href: '/alice', textContent: 'Alice' }));
  const qdHandle = makeDomEl('span');
  qdHandle.append(makeDomEl('a', { href: '/alice', textContent: '@alice' }));
  qdAuthor.append(qdName, qdHandle);
  const qdCardWrap = makeDomEl('div', { class: 'relative' });
  const qdOverlayLink = makeDomEl('a', { href: '/bob/status/999999' });
  const qdNestedArt = makeDomEl('article');
  qdNestedArt.append(makeDomEl('a', { href: '/bob/status/999999/photo/1' }));
  qdCardWrap.append(qdOverlayLink, qdNestedArt);
  const qdTimeWrap = makeDomEl('span', { class: 'inline-flex w-fit' });
  const qdTimeLink = makeDomEl('a', { id: '_R_abc_', href: '/alice/status/5000', textContent: '12:07 · 2026年12月16日' });
  qdTimeWrap.append(qdTimeLink);
  quoteDetailArt.append(qdAuthor, qdCardWrap, qdTimeWrap);
  body.append(quoteDetailArt);

  assert.equal(XIRPage.isInsideQuote(qdOverlayLink, quoteDetailArt, qdAuthor), true, '引用卡片与嵌套 <article> 同级的 overlay 链接必须判为引用内部');
  assert.equal(XIRPage.isInsideQuote(qdTimeLink, quoteDetailArt, qdAuthor), false, '主帖自己的时间链接不得被误判为引用内部');
  assert.equal(XIRPage.tweetIdOf(quoteDetailArt, qdAuthor), '5000', '主帖引用他人帖子时 tweetIdOf 必须返回主帖 ID（5000），绝不得串成被引用帖（999999）');
  quoteDetailArt.remove();

  // 头身分离布局 + 嵌套引用帖回归：外层 header 放作者、body 放正文+引用卡片（嵌套 <article> 含 [id$="-author"]）+操作栏，
  // 外层操作栏与正文绝不得被 isInsideQuote 误判进引用帖，同时多层包裹的引用 overlay 链接仍须准确拦截
  const splitArt = makeDomEl('article');
  const splitHeader = makeDomEl('div', { class: 'header' });
  const splitAuthor = makeDomEl('div', { id: 'sp7001-author' });
  splitAuthor.append(makeDomEl('a', { href: '/alice', textContent: '@alice' }));
  const splitTime = makeDomEl('a', { id: 'sp7001-time', href: '/alice/status/7001' });
  splitHeader.append(splitAuthor, splitTime);

  const splitBody = makeDomEl('div', { class: 'body' });
  const splitText = makeDomEl('div', { id: 'sp7001-text', textContent: 'outer body' });
  const splitQuoteCard = makeDomEl('div', { class: 'quote-card' });
  const splitOverlayWrap = makeDomEl('div', { class: 'overlay-wrap' });
  const splitOverlayA = makeDomEl('a', { href: '/bob/status/888888' });
  splitOverlayWrap.append(splitOverlayA);
  const splitNestedWrap = makeDomEl('div');
  const splitNestedArt = makeDomEl('article');
  const splitNestedAuthor = makeDomEl('div', { id: 'q888888-author' });
  splitNestedAuthor.append(makeDomEl('a', { href: '/bob', textContent: '@bob' }));
  splitNestedArt.append(splitNestedAuthor);
  splitNestedWrap.append(splitNestedArt);
  splitQuoteCard.append(splitOverlayWrap, splitNestedWrap);

  const splitGroup = makeDomEl('div', { role: 'group' });
  const splitLikeSlot = makeDomEl('div');
  splitLikeSlot.append(makeDomEl('button', { 'data-engagement-action': 'like' }));
  splitGroup.append(splitLikeSlot);
  splitBody.append(splitText, splitQuoteCard, splitGroup);
  splitArt.append(splitHeader, splitBody);
  body.append(splitArt);

  assert.equal(XIRPage.isInsideQuote(splitGroup, splitArt, splitAuthor), false, '头身分离布局下外层 [role="group"] 绝不得被误判为引用内部');
  assert.equal(XIRPage.isInsideQuote(splitText, splitArt, splitAuthor), false, '头身分离布局下外层正文绝不得被误判为引用内部');
  assert.equal(XIRPage.isInsideQuote(splitOverlayA, splitArt, splitAuthor), true, '多层包裹的引用卡片 overlay 链接仍须准确判为引用内部');
  assert.equal(XIRPage.isInsideQuote(splitNestedAuthor, splitArt, splitAuthor), true, '嵌套 <article> 内部作者节点须判为引用内部');
  XIRViews.scanPage();
  assert.ok(splitGroup.querySelector('.xir-views'), '头身分离布局含引用帖时外层操作栏必须正常渲染 .xir-views');

  // x-web 原生 [data-engagement-action="views"] 存在时，views.js 应跳过不重复插入
  const nativeViewsSlot = makeDomEl('div');
  nativeViewsSlot.append(makeDomEl('button', { 'data-engagement-action': 'views' }));
  splitGroup.append(nativeViewsSlot);
  XIRViews.scanPage();
  assert.equal(splitGroup.querySelector('.xir-views'), null, '存在原生 data-engagement-action="views" 时应移除/跳过 .xir-views');
  splitArt.remove();
});
