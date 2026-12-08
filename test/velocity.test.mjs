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
      velocityConfig: { minVph: 1000, minBreakout: 3 },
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

test('推文流速与破圈算法：15 分钟平滑、72 小时活跃窗、500 粉平滑与回复帖过滤', () => {
  const { api } = createVelocitySandbox();
  const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
  const HOUR = 3_600_000;

  // 刚发 1 分钟拿到 300 浏览：按 15 分钟（0.25h）平滑后为 1200/h（非 18000/h 虚高）
  const fresh = api.computeVelocity({ views: 300, createdAt: NOW - 60_000, followers: 5000, isReply: false }, { minVph: 1000, minBreakout: 3 }, NOW);
  assert.ok(fresh);
  assert.equal(Math.round(fresh.vph), 1200);
  assert.equal(fresh.label, '1.2K/h');
  assert.equal(fresh.tier, 'cool');

  // 浏览不足 300 或回复帖均不显示
  assert.equal(api.computeVelocity({ views: 250, createdAt: NOW - 60_000, followers: 10, isReply: false }, { minVph: 500, minBreakout: 2 }, NOW), null);
  assert.equal(api.computeVelocity({ views: 50_000, createdAt: NOW - HOUR, followers: 1000, isReply: true }, { minVph: 500, minBreakout: 2 }, NOW), null);

  // 10 粉小号拿到 1000 浏览：按 500 粉基线平滑为 2.0x（不满足默认 3x 破圈，避免假破圈）
  assert.equal(api.computeVelocity({ views: 1000, createdAt: NOW - 10 * HOUR, followers: 10, isReply: false }, { minVph: 1000, minBreakout: 3 }, NOW), null);

  // 2 小时 25000 浏览、2000 粉：12.5K/h + 12.5x -> hot 红档
  const hot = api.computeVelocity({ views: 25_000, createdAt: NOW - 2 * HOUR, followers: 2000, isReply: false }, { minVph: 1000, minBreakout: 3 }, NOW);
  assert.equal(hot.tier, 'hot');
  assert.equal(hot.hitVph, true);
  assert.equal(hot.hitBreakout, true);
  assert.equal(hot.label, '13K/h · 13x');

  // 超过 72 小时老帖不再显示流速，但若仍大幅破圈可展示破圈倍数
  const oldBreakout = api.computeVelocity({ views: 10_000, createdAt: NOW - 100 * HOUR, followers: 1000, isReply: false }, { minVph: 1000, minBreakout: 3 }, NOW);
  assert.equal(oldBreakout.vph, null);
  assert.equal(oldBreakout.hitVph, false);
  assert.equal(oldBreakout.hitBreakout, true);
  assert.equal(oldBreakout.label, '10x');
});

test('rel.js 旁听提取 views.count 与 followers_count 供流速模块零请求读取', () => {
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
  assert.equal(got.tweets[0].followers, 2500);
  assert.ok(Number.isFinite(got.tweets[0].createdAt));
  assert.equal(got.profiles[0].followers, 2500);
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
  triggerSnap({ show: { velocity: false }, velocityConfig: { minVph: 1000, minBreakout: 3 } });
  assert.ok(getCounts().disconnectCount > before);
  assert.equal(removed.length, 1);
});
