import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { putEvents } from '../src/db.js';
import { createBgEnv } from './helpers/bg-env.mjs';

const pageCoreCode = readFileSync(new URL('../src/content/page-core.js', import.meta.url), 'utf8');
const aiTagCode = readFileSync(new URL('../src/content/ai-tag.js', import.meta.url), 'utf8');

test('后台 AI 账号标记：切换、快照、排除榜单、JSON 备份恢复与 90 天清理豁免', async () => {
  const env = await createBgEnv();
  const { DAY, store, send, pageSend, listeners, boardRows, setSettings } = env;
  try {
    const now = Date.now();
    await setSettings({ showAiTag: true, aiExcludeBoard: true, minCount: 2 });
    await putEvents('me', [
      { id: '1', actor_id: '9001', actor_handle: 'aibot', actor_name: 'AI Bot', actor_avatar: '', created_at: now - 1 * DAY, target_post_id: '50', conversation_id: '50', root_mine: true, text: '好棒的分享！' },
      { id: '2', actor_id: '9001', actor_handle: 'aibot', actor_name: 'AI Bot', actor_avatar: '', created_at: now - 2 * DAY, target_post_id: '51', conversation_id: '51', root_mine: true, text: '学到了！' },
      { id: '3', actor_id: '9002', actor_handle: 'human', actor_name: 'Human', actor_avatar: '', created_at: now - 1 * DAY, target_post_id: '52', conversation_id: '52', root_mine: true, text: '真实评论 1' },
      { id: '4', actor_id: '9002', actor_handle: 'human', actor_name: 'Human', actor_avatar: '', created_at: now - 2 * DAY, target_post_id: '53', conversation_id: '53', root_mine: true, text: '真实评论 2' },
    ]);

    // 页面「···」菜单触发 xir:aiTag:toggle 标记
    const toggled = await pageSend({ type: 'xir:aiTag:toggle', userId: '1', targetUserId: '9001', handle: 'aibot', name: 'AI Bot' });
    assert.equal(toggled.ok, true);
    assert.equal(toggled.tagged, true);
    assert.deepEqual(store['snap:me'].aiTags.ids, ['9001']);
    assert.equal(store['snap:me'].aiTags.handles.aibot, '9001');

    // 榜单与快照已排除 9001
    assert.deepEqual((await boardRows()).map((r) => r.actor_id), ['9002']);
    assert.equal(store['snap:me'].users.aibot, undefined);
    assert.ok(store['snap:me'].users.human);

    // 90 天过期清理不影响手动 AI 名单
    store['aiTags:me']['9001'].taggedAt = now - 120 * DAY;
    await listeners.alarm({ name: 'tick' });
    assert.ok(store['aiTags:me']['9001'], '手动 AI 标记不受 90 天自动清理影响');

    // 导出备份包含 aiTags；清空回复数据默认保留手工维护的 aiTags，跨设备恢复也能无损还原
    const backup = await send({ type: 'exportBackup', account: 'me' });
    assert.ok(backup.aiTags['9001']);
    await send({ type: 'clearData', account: 'me' });
    assert.ok(store['aiTags:me']['9001'], '清空回复数据默认保留手工标记的 AI 名单');

    delete store['aiTags:me'];
    const restored = await send({ type: 'importBackup', account: 'me', backup });
    assert.equal(restored.ok, true);
    assert.equal(restored.aiTagsAdded, 1);
    assert.ok(store['aiTags:me']['9001']);

    // 弹窗取消标记后立即恢复上榜
    const untagged = await send({ type: 'setAiTag', account: 'me', targetUserId: '9001', tagged: false });
    assert.equal(untagged.tagged, false);
    assert.deepEqual((await boardRows()).map((r) => r.actor_id).sort(), ['9001', '9002']);
  } finally {
    env.restore();
  }
});

test('内容脚本 ai-tag.js：小标挂载位置、通知/评论区 CSS 隐藏（不删节点）与开关断开观察器', async () => {
  class MiniEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.attrs = new Map();
      this.dataset = {};
      this.textContent = '';
      this.title = '';
      this._classes = new Set();
      this.classList = {
        add: (...cs) => cs.forEach((c) => this._classes.add(c)),
        remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this._classes.has(c) : Boolean(force);
          if (next) this._classes.add(c);
          else this._classes.delete(c);
          return next;
        },
      };
    }
    set className(v) {
      this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
    }
    get className() {
      return [...this._classes].join(' ');
    }
    get lastElementChild() {
      return this.children[this.children.length - 1] || null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    matches(sel) {
      if (sel === 'article[data-testid="tweet"]') return this.tagName === 'ARTICLE' && this.getAttribute('data-testid') === 'tweet';
      if (sel === '[data-testid="User-Name"]') return this.getAttribute('data-testid') === 'User-Name';
      if (sel === '[data-testid="UserName"]') return this.getAttribute('data-testid') === 'UserName';
      if (sel === 'a[href*="/status/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/status/');
      if (sel === 'a[href^="/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').startsWith('/');
      if (sel === 'time') return this.tagName === 'TIME';
      if (sel.startsWith('.')) return this._classes.has(sel.slice(1));
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  function makeTweet(tid, handle) {
    const article = new MiniEl('article');
    article.setAttribute('data-testid', 'tweet');
    const userName = new MiniEl('div');
    userName.setAttribute('data-testid', 'User-Name');
    const row1 = new MiniEl('div');
    const row2 = new MiniEl('div');
    const a = new MiniEl('a');
    a.setAttribute('href', `/${handle}`);
    row2.appendChild(a);
    userName.appendChild(row1);
    userName.appendChild(row2);
    const statusA = new MiniEl('a');
    statusA.setAttribute('href', `/${handle}/status/${tid}`);
    statusA.appendChild(new MiniEl('time'));
    article.appendChild(userName);
    article.appendChild(statusA);
    return { article, userName, row2 };
  }

  const body = new MiniEl('body');
  const mainPost = makeTweet('100', 'aibot');
  const replyBot = makeTweet('101', 'aibot');
  const replyHuman = makeTweet('102', 'friend');
  body.appendChild(mainPost.article);
  body.appendChild(replyBot.article);
  body.appendChild(replyHuman.article);

  let observeCount = 0;
  let disconnectCount = 0;
  let storageListener = null;
  let sessionCb = null;
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const snapData = {
    'snap:uid-1': {
      show: { aiTag: true, aiHideNotifications: false, aiHideReplies: true },
      aiTags: { ids: ['9001'], handles: { aibot: '9001' }, color: 'orange' },
    },
  };

  const sandbox = {
    location: { pathname: '/aibot/status/100' },
    document: {
      body,
      createElement: (t) => new MiniEl(t),
      querySelector: (s) => body.querySelector(s),
      querySelectorAll: (s) => body.querySelectorAll(s),
      addEventListener: () => {},
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class {
      observe() { observeCount++; }
      disconnect() { disconnectCount++; }
    },
    chrome: {
      runtime: { id: 'test-ext', sendMessage: async () => ({ ok: true }) },
      storage: {
        local: { get: async (k) => ({ [k]: snapData[k] }) },
        onChanged: { addListener: (fn) => { storageListener = fn; } },
      },
    },
    XIRRel: {
      session: () => session,
      sessionUserId: () => '1',
      onSession: (fn) => { sessionCb = fn; },
      onDataChange: () => {},
      tweets: new Map([
        ['100', { uid: '9001' }],
        ['101', { uid: '9001' }],
        ['102', { uid: '9002' }],
      ]),
      userById: (id) => (id === '9001' ? { id: '9001', handle: 'aibot', rawHandle: 'aibot', name: 'AI Bot' } : null),
      userByHandle: (h) => (h === 'aibot' ? { id: '9001', handle: 'aibot', rawHandle: 'aibot', name: 'AI Bot' } : null),
    },
  };
  sandbox.globalThis = sandbox;

  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(aiTagCode, sandbox);
  await new Promise((r) => setTimeout(r, 0));

  assert.ok(observeCount >= 1);
  // AI 机器人标识挂在 User-Name 最后一个子节点内部（与 FeedSieve 共存规范），直接展示 🤖 且不再设自定义配色
  const aiChip = replyBot.row2.querySelector('.xir-ai-chip');
  assert.ok(aiChip);
  assert.equal(aiChip.textContent, '🤖');
  assert.equal(aiChip.dataset.xirC, undefined);
  assert.equal(replyHuman.row2.querySelector('.xir-ai-chip'), null);

  // 详情页 /status/100：隐藏 AI 评论 101，但保留主帖 100 与人类评论 102，且不从 DOM 移除节点
  assert.equal(mainPost.article.classList.contains('xir-ai-hidden'), false, '主帖不隐藏');
  assert.equal(replyBot.article.classList.contains('xir-ai-hidden'), true, 'AI 评论被 CSS 隐藏');
  assert.equal(replyBot.article.parentElement, body, '绝不 remove React 管理的 DOM 节点');
  assert.equal(replyHuman.article.classList.contains('xir-ai-hidden'), false);

  // 首页时间线 /home：开启 aiHideHome 时隐藏 AI 主帖
  sandbox.location.pathname = '/home';
  storageListener({
    'snap:uid-1': {
      newValue: { show: { aiTag: true, aiHideHome: true, aiHideNotifications: false, aiHideReplies: false }, aiTags: { ids: ['9001'], handles: { aibot: '9001' } } },
    },
  }, 'local');
  assert.equal(mainPost.article.classList.contains('xir-ai-hidden'), true, '首页隐藏 AI 推文');
  assert.equal(replyHuman.article.classList.contains('xir-ai-hidden'), false, '首页保留人类推文');

  // 个人主页 /aibot：顶部资料卡 [data-testid="UserName"] 补标 AI 且不隐藏内容
  const profileHeader = new MiniEl('div');
  profileHeader.setAttribute('data-testid', 'UserName');
  const profileHandleRow = new MiniEl('div');
  profileHandleRow.textContent = '@aibot';
  profileHeader.appendChild(profileHandleRow);
  body.appendChild(profileHeader);
  sandbox.location.pathname = '/aibot';
  sandbox.__XIRAiTagTest.scanPage();
  const profileChip = profileHandleRow.querySelector('.xir-ai-chip');
  assert.ok(profileChip, '个人主页顶部名字旁显示 AI 机器人标识');
  assert.equal(profileChip.textContent, '🤖');
  assert.equal(mainPost.article.classList.contains('xir-ai-hidden'), false, '个人主页不隐藏内容');

  // 同名新用户（不同数字 userId，仅 handle 复用为 aibot）：已确认 userId 不同时绝不误伤
  const newOwnerTweet = makeTweet('103', 'aibot', 'New Owner');
  body.appendChild(newOwnerTweet.article);
  sandbox.XIRRel.tweets.set('103', { uid: '9999' });
  sandbox.location.pathname = '/home';
  storageListener({
    'snap:uid-1': {
      newValue: { show: { aiTag: true, aiHideHome: true, aiHideNotifications: false, aiHideReplies: false }, aiTags: { ids: ['9001'], handles: { aibot: '9001' } } },
    },
  }, 'local');
  assert.equal(newOwnerTweet.row2.querySelector('.xir-ai-chip'), null, '已确认数字 ID 不同时不得按旧 handle 误标');
  assert.equal(newOwnerTweet.article.classList.contains('xir-ai-hidden'), false, '已确认数字 ID 不同时不得误隐藏');

  // 关闭总开关后：断开观察器并彻底清理小标与隐藏类
  const beforeDisconnect = disconnectCount;
  storageListener({
    'snap:uid-1': {
      newValue: { show: { aiTag: false, aiHideHome: false, aiHideNotifications: false, aiHideReplies: false }, aiTags: { ids: ['9001'], handles: { aibot: '9001' } } },
    },
  }, 'local');
  assert.ok(disconnectCount > beforeDisconnect);
  assert.equal(replyBot.row2.querySelector('.xir-ai-chip'), null);
  assert.equal(profileHandleRow.querySelector('.xir-ai-chip'), null);
  assert.equal(replyBot.article.classList.contains('xir-ai-hidden'), false);
  assert.ok(typeof sessionCb === 'function');
});

test('内容脚本 ai-tag.js 新版 x-web DOM：通知页 div[role="article"] 隐藏、个人主页 <main> h1（排除左导航）、xds-menu-item 文本写进 div.flex-1 保 <svg>', async () => {
  class MiniEl {
    constructor(tag, attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.nodeType = 1;
      this.children = [];
      this.parentElement = null;
      this.attrs = new Map(Object.entries(attrs));
      this.dataset = {};
      this._text = '';
      this.title = '';
      this.listeners = new Map();
      this._classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
      this.classList = {
        add: (...cs) => cs.forEach((c) => this._classes.add(c)),
        remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this._classes.has(c) : Boolean(force);
          if (next) this._classes.add(c);
          else this._classes.delete(c);
          return next;
        },
      };
    }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get className() { return [...this._classes].join(' '); }
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
    set textContent(v) { this.children = []; this._text = String(v ?? ''); }
    get firstChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      this.attrs.set(k, String(v));
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    insertAdjacentElement(pos, el) {
      if (!this.parentElement) return el;
      if (el.parentElement) el.remove();
      el.parentElement = this.parentElement;
      const idx = this.parentElement.children.indexOf(this);
      this.parentElement.children.splice(pos === 'afterend' ? idx + 1 : idx, 0, el);
      return el;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    cloneNode(deep) {
      const copy = new MiniEl(this.tagName);
      for (const [k, v] of this.attrs) copy.attrs.set(k, v);
      copy._classes = new Set(this._classes);
      copy._text = this._text;
      if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true));
      return copy;
    }
    contains(node) {
      let cur = node;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    matches(sel) {
      return sel.split(',').some((part) => {
        const s = part.trim();
        if (s === 'article') return this.tagName === 'ARTICLE';
        if (s === 'h1') return this.tagName === 'H1';
        if (s === 'main') return this.tagName === 'MAIN';
        if (s === 'nav') return this.tagName === 'NAV';
        if (s === 'header') return this.tagName === 'HEADER';
        if (s === 'button') return this.tagName === 'BUTTON';
        if (s === 'div') return this.tagName === 'DIV';
        if (s === 'span') return this.tagName === 'SPAN';
        if (s === 'svg') return this.tagName === 'SVG';
        if (s === '[role="button"]') return this.getAttribute('role') === 'button';
        if (s === '[role="menu"]') return this.getAttribute('role') === 'menu';
        if (s === '[role="menuitem"]') return this.getAttribute('role') === 'menuitem';
        if (s === 'div[role="article"]') return this.tagName === 'DIV' && this.getAttribute('role') === 'article';
        if (s === 'div.flex-1') return this.tagName === 'DIV' && this._classes.has('flex-1');
        if (s === '[id$="-author"]') return (this.getAttribute('id') || '').endsWith('-author');
        if (s === '[data-post-avatar]') return this.hasAttribute('data-post-avatar');
        if (s === '[role="group"]') return this.getAttribute('role') === 'group';
        if (s === 'a[href="/home"]') return this.tagName === 'A' && this.getAttribute('href') === '/home';
        if (s === 'a[href^="/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').startsWith('/');
        if (s === 'a[href*="/status/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/status/');
        if (s === 'button[data-slot="xds-menu-trigger"]') return this.tagName === 'BUTTON' && this.getAttribute('data-slot') === 'xds-menu-trigger';
        if (s === 'use[href="#icon-more-dots-hor"]') return this.tagName === 'USE' && this.getAttribute('href') === '#icon-more-dots-hor';
        if (s.startsWith('.')) return this._classes.has(s.slice(1));
        return false;
      });
    }
    closest(sel) {
      let cur = this;
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const body = new MiniEl('body');
  // 左导航 X Logo h1（不得误标）
  const nav = new MiniEl('nav');
  const logoH1 = new MiniEl('h1');
  const logoA = new MiniEl('a', { href: '/home' });
  logoH1.appendChild(logoA);
  nav.appendChild(logoH1);
  body.appendChild(nav);

  const main = new MiniEl('main');
  body.appendChild(main);

  // 通知页回复项：div[role="article"][data-href] > article[role="none"]
  const notifWrap = new MiniEl('div', { role: 'article', 'data-href': '/aibot/status/501' });
  const notifArt = new MiniEl('article', { role: 'none' });
  const avatar = new MiniEl('div', { 'data-post-avatar': 'true' });
  const author = new MiniEl('div', { id: 'p501-author' });
  const authorA = new MiniEl('a', { href: '/aibot' });
  authorA.textContent = '@aibot';
  author.appendChild(authorA);
  const moreBtn = new MiniEl('button', { 'data-slot': 'xds-menu-trigger' });
  const moreSvg = new MiniEl('svg');
  moreSvg.appendChild(new MiniEl('use', { href: '#icon-more-dots-hor' }));
  moreBtn.appendChild(moreSvg);
  notifArt.appendChild(avatar);
  notifArt.appendChild(author);
  notifArt.appendChild(moreBtn);
  notifWrap.appendChild(notifArt);
  main.appendChild(notifWrap);

  // 个人主页顶部资料卡（x-web）
  const profileBox = new MiniEl('div', { class: 'min-w-0 flex flex-col items-start' });
  const nameWrap = new MiniEl('span');
  const profH1 = new MiniEl('h1');
  profH1.textContent = 'AI Bot';
  nameWrap.appendChild(profH1);
  const handleRow = new MiniEl('span', { class: 'flex items-center gap-2' });
  const handleSpan = new MiniEl('span');
  handleSpan.textContent = '@aibot';
  handleRow.appendChild(handleSpan);
  profileBox.appendChild(nameWrap);
  profileBox.appendChild(handleRow);
  main.appendChild(profileBox);

  const docListeners = new Map();
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const snapData = {
    'snap:uid-1': {
      show: { aiTag: true, aiHideNotifications: true, aiHideHome: false, aiHideReplies: false },
      aiTags: { ids: ['9001'], handles: { aibot: '9001' } },
    },
  };
  const sandbox = {
    location: { pathname: '/notifications' },
    document: {
      body,
      createElement: (t) => new MiniEl(t),
      createElementNS: (_ns, t) => new MiniEl(t),
      querySelector: (s) => body.querySelector(s),
      querySelectorAll: (s) => body.querySelectorAll(s),
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      },
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    chrome: {
      runtime: { id: 'test-ext', sendMessage: async () => ({ ok: true, tagged: true }) },
      storage: {
        local: { get: async (k) => ({ [k]: snapData[k] }) },
        onChanged: { addListener: () => {} },
      },
    },
    XIRRel: {
      session: () => session,
      sessionUserId: () => '1',
      onSession: () => {},
      onDataChange: () => {},
      tweets: new Map([['501', { uid: '9001' }]]),
      userById: (id) => (id === '9001' ? { id: '9001', handle: 'aibot', rawHandle: 'aibot', name: 'AI Bot' } : null),
      userByHandle: (h) => (h === 'aibot' ? { id: '9001', handle: 'aibot', rawHandle: 'aibot', name: 'AI Bot' } : null),
    },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(pageCoreCode, sandbox);
  runInNewContext(aiTagCode, sandbox);
  await new Promise((r) => setTimeout(r, 0));

  // 1) 通知页回复项：.xir-ai-hidden 切在 div[role="article"]，作者行挂 🤖（且不塞进 <a> 内）
  assert.equal(notifWrap.classList.contains('xir-ai-hidden'), true, 'x-web 通知页应在 div[role="article"] 上切隐藏类');
  assert.equal(authorA.querySelector('.xir-ai-chip'), null, '不得塞进 <a> 链接内');
  assert.ok(author.querySelector('.xir-ai-chip'), '应在 [id$="-author"] 行内展示 🤖');

  // P1-3: 非个人主页路径（/notifications）下不得触发 markProfileHeader
  assert.equal(handleRow.querySelector('.xir-ai-chip'), null, '通知页不得误标个人主页头部');

  // 2) 切到个人主页路径 /aibot：顶部资料卡挂在 handleRow（@aibot 旁），左导航 logoH1 与 <article> 内 h1 不受影响
  const articleWithH1 = new MiniEl('article');
  const artH1 = new MiniEl('h1');
  artH1.textContent = 'Article Title @aibot';
  articleWithH1.appendChild(artH1);
  main.children.unshift(articleWithH1);
  articleWithH1.parentElement = main;
  sandbox.location.pathname = '/aibot';
  sandbox.__XIRAiTagTest.scanPage();
  assert.ok(handleRow.querySelector('.xir-ai-chip'), 'x-web 个人主页应在 @handle 行挂 🤖');
  assert.equal(nav.querySelector('.xir-ai-chip'), null, '左导航 X Logo h1 不得被误标');
  assert.equal(articleWithH1.querySelector('.xir-ai-chip'), null, '<article> 内 h1 不得被误判为个人主页头部');
  articleWithH1.remove();

  // P1-4: 虚拟滚动残留的 .xir-ai-hidden（不再属于当前隐藏集合的节点）在下次扫描时自动清理
  const staleHidden = new MiniEl('div', { role: 'article', class: 'xir-ai-hidden' });
  main.appendChild(staleHidden);
  const staleAiChip = new MiniEl('span', { class: 'xir-chip xir-ai-chip' });
  main.appendChild(staleAiChip);
  sandbox.__XIRAiTagTest.scanPage();
  assert.equal(staleHidden.classList.contains('xir-ai-hidden'), false, '虚拟滚动残留的 .xir-ai-hidden 应被自动清理');
  assert.equal(staleAiChip.parentElement, null, '局部 DOM 切换残留的孤儿 .xir-ai-chip 应被自动清理');
  assert.ok(handleRow.querySelector('.xir-ai-chip'), '清理孤儿 AI 小标时不得误删个人主页合法 AI 小标');
  staleHidden.remove();

  // x-web 虚拟列表防大片空白回归：badge.css 对 .xir-ai-hidden 必须使用 1px 不可见折叠而非 display:none
  const badgeCss = readFileSync(new URL('../src/content/badge.css', import.meta.url), 'utf8');
  const hideRuleMatch = badgeCss.match(/article\.xir-ai-hidden[\s\S]*?\{([\s\S]*?)\}/);
  assert.ok(hideRuleMatch, 'badge.css 应定义 .xir-ai-hidden 隐藏规则');
  assert.equal(/display\s*:\s*none/i.test(hideRuleMatch[1]), false, 'x-web 虚拟列表会忽略 display:none 的 0px 高度导致大片空白，禁止使用 display:none');
  assert.ok(/height\s*:\s*1px/i.test(hideRuleMatch[1]) && /overflow\s*:\s*hidden/i.test(hideRuleMatch[1]), '应压成 1px 不可见空壳触发 ResizeObserver 收拢虚拟列表间距');

  // P1-7: 自己的推文即使没有解析到 userId，仅凭 myHandle 也不得被标记或注入菜单
  const myArt = new MiniEl('article');
  const myAuthor = new MiniEl('div', { id: 'p999-author' });
  const myA = new MiniEl('a', { href: '/me' });
  myA.textContent = '@me';
  myAuthor.appendChild(myA);
  const myMoreBtn = new MiniEl('button', { 'data-slot': 'xds-menu-trigger' });
  const myMoreSvg = new MiniEl('svg');
  myMoreSvg.appendChild(new MiniEl('use', { href: '#icon-more-dots-hor' }));
  myMoreBtn.appendChild(myMoreSvg);
  myArt.appendChild(myAuthor);
  myArt.appendChild(myMoreBtn);
  main.appendChild(myArt);
  for (const fn of docListeners.get('click') || []) fn({ target: myMoreBtn });
  const ownMenu = new MiniEl('div', { role: 'menu' });
  ownMenu.appendChild(new MiniEl('div', { role: 'menuitem' }));
  body.appendChild(ownMenu);
  sandbox.__XIRAiTagTest.injectAiMenuItem();
  assert.equal(ownMenu.querySelector('.xir-ai-menu-item'), null, '点击自己推文的 ···（仅靠 handle 匹配）不得注入 AI 菜单项');
  ownMenu.remove();
  myArt.remove();

  // P2-9: 点了推文 ··· 后又点了外部非菜单区域，应取消 pendingCaret，后续弹出的无关菜单不得误插
  for (const fn of docListeners.get('click') || []) fn({ target: moreBtn });
  for (const fn of docListeners.get('click') || []) fn({ target: main });
  const unrelatedMenu = new MiniEl('div', { role: 'menu' });
  unrelatedMenu.appendChild(new MiniEl('div', { role: 'menuitem' }));
  body.appendChild(unrelatedMenu);
  sandbox.__XIRAiTagTest.injectAiMenuItem();
  assert.equal(unrelatedMenu.querySelector('.xir-ai-menu-item'), null, '点击非菜单区域后应取消 pendingCaret');
  unrelatedMenu.remove();

  // 3) 点击 x-web 更多按钮并打开 Base UI 菜单：克隆项文本写进 div.flex-1、保留 <svg>，且剥离 id 与 data-highlighted (P2-12)
  for (const fn of docListeners.get('click') || []) fn({ target: moreBtn });
  const menu = new MiniEl('div', { role: 'menu', 'data-slot': 'xds-menu-content' });
  const origItem = new MiniEl('div', {
    role: 'menuitem',
    'data-slot': 'xds-menu-item',
    id: 'base-ui-item-1',
    'data-highlighted': '',
    'data-testid': 'orig-item',
  });
  const iconSpan = new MiniEl('span', { class: 'relative shrink-0' });
  iconSpan.appendChild(new MiniEl('svg'));
  const labelDiv = new MiniEl('div', { class: 'relative min-w-0 flex-1' });
  labelDiv.textContent = '屏蔽 @aibot';
  origItem.appendChild(iconSpan);
  origItem.appendChild(labelDiv);
  menu.appendChild(origItem);
  body.appendChild(menu);
  sandbox.__XIRAiTagTest.injectAiMenuItem();

  const injected = menu.querySelector('.xir-ai-menu-item');
  assert.ok(injected, '应在 x-web 更多菜单注入 AI 菜单项');
  assert.equal(menu.children[0], injected, 'AI 菜单项应插在更多菜单最上方');
  assert.ok(injected.querySelector('span')?.querySelector('svg'), '不得清空包裹 <svg> 的 <span>');
  assert.equal(injected.querySelector('div.flex-1')?.textContent, '取消 AI 标记', '文案应写入 div.flex-1');
  assert.equal(injected.getAttribute('id'), null, '克隆菜单项必须剥离 id');
  assert.equal(injected.getAttribute('data-highlighted'), null, '克隆菜单项必须剥离 data-highlighted');
  assert.equal(injected.getAttribute('data-testid'), null, '克隆菜单项必须剥离 data-testid');

  // 4) x-web SSR 首屏点开 ··· 菜单时按需强制水合 userId 并立即重算 pendingCaret（改名已标 AI 账号须显示「取消 AI 标记」）
  menu.remove();
  const ssrArt = new MiniEl('article');
  const ssrAuthor = new MiniEl('div', { id: 'p777-author' });
  const ssrA = new MiniEl('a', { href: '/renamed_bot' });
  ssrA.textContent = '@renamed_bot';
  ssrAuthor.appendChild(ssrA);
  const ssrTime = new MiniEl('a', { id: 'p777-time', href: '/renamed_bot/status/777' });
  ssrTime.textContent = '1h';
  const ssrMoreBtn = new MiniEl('button', { 'data-slot': 'xds-menu-trigger' });
  const ssrMoreSvg = new MiniEl('svg');
  ssrMoreSvg.appendChild(new MiniEl('use', { href: '#icon-more-dots-hor' }));
  ssrMoreBtn.appendChild(ssrMoreSvg);
  ssrArt.appendChild(ssrAuthor);
  ssrArt.appendChild(ssrTime);
  ssrArt.appendChild(ssrMoreBtn);
  main.appendChild(ssrArt);

  let hydrateCalls = [];
  sandbox.XIRRel.requestHydrate = (ids, opts) => {
    hydrateCalls.push({ ids, opts });
    // 模拟同步从 Relay Store 水合出 777 -> userId '9001'（已在 aiTags.ids 中，但 handle 已改名）
    sandbox.XIRRel.tweets.set('777', { uid: '9001' });
  };

  for (const fn of docListeners.get('click') || []) fn({ target: ssrMoreBtn });
  assert.equal(hydrateCalls.length, 1, '缺 userId 时点开 ··· 应触发按需水合');
  assert.deepEqual([...hydrateCalls[0].ids], ['777']);
  assert.equal(hydrateCalls[0].opts?.force, true, '用户显式点击 ··· 须以 force:true 穿透冷却期');

  const ssrMenu = new MiniEl('div', { role: 'menu', 'data-slot': 'xds-menu-content' });
  const ssrOrigItem = new MiniEl('div', { role: 'menuitem', 'data-slot': 'xds-menu-item' });
  const ssrIconSpan = new MiniEl('span');
  ssrIconSpan.appendChild(new MiniEl('svg'));
  const ssrLabelDiv = new MiniEl('div', { class: 'flex-1' });
  ssrLabelDiv.textContent = '屏蔽 @renamed_bot';
  ssrOrigItem.appendChild(ssrIconSpan);
  ssrOrigItem.appendChild(ssrLabelDiv);
  ssrMenu.appendChild(ssrOrigItem);
  body.appendChild(ssrMenu);
  sandbox.__XIRAiTagTest.injectAiMenuItem();

  const ssrInjected = ssrMenu.querySelector('.xir-ai-menu-item');
  assert.ok(ssrInjected, '应在 SSR 推文更多菜单注入 AI 菜单项');
  assert.equal(ssrInjected.querySelector('div.flex-1')?.textContent, '取消 AI 标记', '同步水合补齐 userId 后 pendingCaret 必须立即反映已标记状态');
  ssrMenu.remove();
  ssrArt.remove();
});
