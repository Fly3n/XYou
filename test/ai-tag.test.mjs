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
