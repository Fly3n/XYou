import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import '../src/content/rel.js';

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
  runInNewContext(velocityCode, sandbox);
  return {
    api: sandbox.XIRVelocity,
    getCounts: () => ({ observeCount, disconnectCount }),
    triggerSnap: (newValue) => storageListener?.({ 'snap:uid-1': { newValue } }, 'local'),
  };
}

test('推文流速算法：15 分钟平滑、72 小时活跃窗、四档低噪分色与回复帖过滤', () => {
  const { api } = createVelocitySandbox();
  const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
  const HOUR = 3_600_000;

  // 刚发 1 分钟拿到 300 浏览：按 15 分钟（0.25h）平滑后为 1200/h（起量暖橙 warm，非 18000/h 虚高）
  const fresh = api.computeVelocity({ views: 300, createdAt: NOW - 60_000, isReply: false }, NOW);
  assert.ok(fresh);
  assert.equal(Math.round(fresh.vph), 1200);
  assert.equal(fresh.label, '1.2K/h');
  assert.equal(fresh.tier, 'warm');

  // 低浏览活跃帖（<1K/h）走极淡中性灰 cool 档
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

test('velocity.js 挂载位置：优先插在推文右上角 ··· 按钮组的正左侧', async () => {
  const inserted = [];
  const makeNode = (name) => ({
    name,
    children: [],
    dataset: {},
    parentElement: null,
    nextElementSibling: null,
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
  const caret = makeNode('caret');
  const timeLink = {
    parentElement: nameEl,
    querySelector: (s) => (s === 'time' ? {} : null),
    getAttribute: () => '/alice/status/9001',
  };
  headerRow.parentElement = article;
  nameEl.parentElement = headerRow;
  rightGroup.parentElement = headerRow;
  caret.parentElement = rightGroup;
  article.querySelector = (s) => (s === '[data-testid="User-Name"]' ? nameEl : null);
  article.querySelectorAll = (s) => {
    if (s === '[data-testid="caret"]') return [caret];
    if (s === 'a[href*="/status/"]') return [timeLink];
    return [];
  };

  const NOW = Date.now();
  const session = { account: 'uid-1', userId: '1', activation: 'act-1', handle: 'me' };
  const doc = {
    body: {},
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: () => article,
    querySelectorAll: (s) => (s === 'article[data-testid="tweet"]' ? [article] : []),
  };
  createVelocitySandbox({
    document: doc,
    session,
    XIRRel: {
      session: () => session,
      onSession: () => {},
      onDataChange: () => {},
      tweetMetric: (id) => (id === '9001' ? { id: '9001', views: 20_000, createdAt: NOW - 3_600_000, isReply: false } : null),
    },
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].container, 'headerRow');
  assert.equal(inserted[0].before, 'rightGroup');
  assert.equal(inserted[0].node.dataset.xirV, 'viral');
});
