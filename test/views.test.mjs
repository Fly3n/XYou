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
