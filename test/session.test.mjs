import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const tap = readFileSync(new URL('../src/content/tap.js', import.meta.url), 'utf8');
const rel = readFileSync(new URL('../src/content/rel.js', import.meta.url), 'utf8');
const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeHarness() {
  const postMessages = [];
  const docListeners = new Map();
  const doc = {
    cookie: 'twid=u%3D9',
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event);
      return true;
    },
  };
  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  const origin = 'https://x.com';
  let storageChanged;
  let settle;
  const window = {
    addEventListener: () => {},
    postMessage(data) {
      postMessages.push(data);
    },
    fetch: () => new Promise((resolve) => { settle = resolve; }),
  };
  const xhr = class { open() {} };
  const globals = {
    window, document: doc, CustomEvent, location: { href: origin + '/home', origin }, URL, XMLHttpRequest: xhr,
    setInterval: () => {},
    chrome: {
      storage: {
        local: { get: async () => ({ accounts: { 'uid-1': { enabled: true, userId: '1', activation: 5 } } }) },
        onChanged: { addListener: (fn) => { storageChanged = fn; } },
      },
    },
  };
  return {
    postMessages, doc, origin, window, globals,
    getStorageChanged: () => storageChanged,
    settle: (res) => settle(res),
  };
}

test('页面仅旁听已启用会话（走私有随机通道、零 window.postMessage），两种加载顺序均正常且切号丢弃迟到响应', async () => {
  for (const order of ['main-first', 'isolated-first']) {
    const h = makeHarness();
    const { postMessages, doc, origin, window, globals } = h;
    let cloned = 0;
    const isolated = { ...globals };
    if (order === 'main-first') {
      runInNewContext(tap, { ...globals });
      runInNewContext(rel, isolated);
    } else {
      runInNewContext(rel, isolated);
      runInNewContext(tap, { ...globals });
    }
    await flush();

    // P2-1: 无论哪种加载顺序，握手完成后 BOOT_READY 监听已摘除，页面脚本重放 ui:ch:r 拿不到随机通道名
    const leaked = [];
    doc.addEventListener('ui:ch:i', (e) => leaked.push(e.detail));
    doc.dispatchEvent(new globals.CustomEvent('ui:ch:r'));
    assert.equal(leaked.length, 0, `${order}: 握手完成后页面脚本伪造 ui:ch:r 不得再泄露通道名`);

    const fetchResponse = {
      status: 200, headers: new Map(),
      clone() {
        cloned++;
        return { text: async () => '{}' };
      },
    };
    const url = origin + '/i/api/graphql/example/NotificationsTimeline?variables=%7B%22timeline_type%22%3A%22Mentions%22%7D';
    let pending = window.fetch(url);
    h.settle(fetchResponse);
    await pending;
    await flush();
    assert.equal(cloned, 0, `${order}: 新账号既不读取响应体，也不采集接口模板`);
    assert.equal(postMessages.length, 0, `${order}: 不得向 window.postMessage 广播`);

    doc.cookie = 'twid="u%3D1"';
    assert.equal(isolated.XIRRel.session().account, 'uid-1');
    // 无关的高频 /i/api/2/ 打点或未读角标接口直接跳过，不 clone 也不跨通道传递
    pending = window.fetch(origin + '/i/api/2/badge_count/badge_count.json?supports_ntab_urt=1');
    h.settle(fetchResponse);
    await pending;
    await flush();
    assert.equal(cloned, 0, `${order}: 忽略 badge_count.json 等无关接口`);

    pending = window.fetch(url);
    h.settle(fetchResponse);
    await pending;
    await flush();
    assert.equal(cloned, 1);
    assert.equal(isolated.XIRRel.notificationsTaps.at(-1).url, url);

    // CreateScheduledTweet POST 旁听携带 req / res，且非 2xx 不触发
    const postEvents = [];
    isolated.XIRRel.onPostEvent = (ev) => postEvents.push(ev);
    const schedCreateUrl = origin + '/i/api/graphql/cs1/CreateScheduledTweet';
    pending = window.fetch(schedCreateUrl, { method: 'POST', body: '{"variables":{"execute_at":1795100000}}' });
    h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => '{"data":{"tweet":{"rest_id":"s1"}}}' }) });
    await pending;
    await flush();
    assert.equal(postEvents.length, 1);
    assert.equal(postEvents[0].op, 'CreateScheduledTweet');
    assert.match(postEvents[0].req, /1795100000/);
    assert.match(postEvents[0].res, /"rest_id":"s1"/);

    pending = window.fetch(schedCreateUrl, { method: 'POST', body: '{"variables":{"execute_at":1795100000}}' });
    h.settle({ status: 400, headers: new Map(), clone: () => ({ text: async () => '{"errors":[{"message":"bad"}]}' }) });
    await pending;
    await flush();
    assert.equal(postEvents.length, 1, `${order}: 非 2xx 排期请求不触发本地增量事件`);

    pending = window.fetch(url);
    doc.cookie = 'twid=u%3D9';
    assert.equal(isolated.XIRRel.session(), null);
    h.settle(fetchResponse);
    await pending;
    await flush();
    assert.equal(cloned, 1);
    assert.equal(isolated.XIRRel.notificationsTaps.length, 0);

    doc.cookie = 'twid=u%3D1';
    isolated.XIRRel.session();
    h.getStorageChanged()({ accounts: { newValue: { 'uid-1': { enabled: false, userId: '1', activation: 6 } } } }, 'local');
    assert.equal(isolated.XIRRel.session(), null);

    // CreateTweet 回复旁听仅对已启用账号触发，未启用或切号期间丢弃
    h.getStorageChanged()({ accounts: { newValue: { 'uid-1': { enabled: true, userId: '1', activation: 7 } } } }, 'local');
    doc.cookie = 'twid=u%3D1';
    const createTaps = [];
    isolated.XIRRel.onCreateTweetTap = (text) => createTaps.push(text);
    isolated.XIRRel.session();
    const createUrl = origin + '/i/api/graphql/ct1/CreateTweet';
    pending = window.fetch(createUrl, { method: 'POST' });
    h.settle({
      status: 200, headers: new Map(),
      clone: () => ({ text: async () => '{"data":{"create_tweet":{"tweet_results":{"result":{"rest_id":"9"}}}}}' }),
    });
    await pending;
    await flush();
    assert.equal(createTaps.length, 1, `${order}: 已启用账号的 CreateTweet 响应触发旁听回调`);

    doc.cookie = 'twid=u%3D9';
    pending = window.fetch(createUrl, { method: 'POST' });
    h.settle({
      status: 200, headers: new Map(),
      clone: () => ({ text: async () => '{"data":{"create_tweet":{"tweet_results":{"result":{"rest_id":"10"}}}}}' }),
    });
    await pending;
    await flush();
    assert.equal(createTaps.length, 1, `${order}: 未启用账号的 CreateTweet 响应不触发旁听回调`);

    // NotificationsTimeline（含 All 与 Mentions）和 UserRepliesTimeline：加载期先缓冲、挂回调后直达、切号清空
    doc.cookie = 'twid=u%3D1';
    isolated.XIRRel.session();
    const notifAllUrl = origin + '/i/api/graphql/n1/NotificationsTimeline?variables=' + encodeURIComponent(JSON.stringify({ timeline_type: 'All', count: 40 }));
    const repliesUrl = origin + '/i/api/graphql/r1/UserRepliesTimeline?variables=' + encodeURIComponent(JSON.stringify({ userId: '1', count: 20 }));
    pending = window.fetch(notifAllUrl);
    h.settle({ status: 200, headers: new Map([['age', '5']]), clone: () => ({ text: async () => '{"data":{"notif":1}}' }) });
    await pending;
    await flush();
    assert.equal(isolated.XIRRel.notificationsTaps.length, 1, `${order}: 回调未就绪前通知旁听进入短缓冲`);
    assert.equal(isolated.XIRRel.notificationsTaps[0].url, notifAllUrl);
    assert.equal(isolated.XIRRel.notificationsTaps[0].status, 200);

    pending = window.fetch(repliesUrl);
    h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => '{"data":{"replies":1}}' }) });
    await pending;
    await flush();
    assert.equal(isolated.XIRRel.repliesTaps.length, 1, `${order}: 回调未就绪前回复栏旁听进入短缓冲`);
    assert.equal(isolated.XIRRel.repliesTaps[0].url, repliesUrl);

    const notifDelivered = [];
    const repliesDelivered = [];
    isolated.XIRRel.onNotificationsTap = (item) => notifDelivered.push(item);
    isolated.XIRRel.onRepliesTap = (item) => repliesDelivered.push(item);
    const notifMentionsUrl = origin + '/i/api/graphql/n1/NotificationsTimeline?variables=' + encodeURIComponent(JSON.stringify({ timeline_type: 'Mentions', count: 40 }));
    pending = window.fetch(notifMentionsUrl);
    h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => '{"data":{"notif":2}}' }) });
    await pending;
    await flush();
    assert.equal(notifDelivered.length, 1, `${order}: 挂回调后通知旁听直接投递`);
    assert.equal(notifDelivered[0].url, notifMentionsUrl);

    pending = window.fetch(repliesUrl);
    h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => '{"data":{"replies":2}}' }) });
    await pending;
    await flush();
    assert.equal(repliesDelivered.length, 1, `${order}: 挂回调后回复栏旁听直接投递`);

    doc.cookie = 'twid=u%3D9';
    assert.equal(isolated.XIRRel.session(), null);
    assert.equal(isolated.XIRRel.notificationsTaps.length, 0, `${order}: 切号清空通知旁听缓冲`);
    assert.equal(isolated.XIRRel.repliesTaps.length, 0, `${order}: 切号清空回复栏旁听缓冲`);
    assert.equal(isolated.XIRRel.tweetTexts.size, 0, `${order}: 切号清空推文原文内存缓存`);
    assert.equal(postMessages.length, 0, `${order}: 全程零 window.postMessage 明文广播`);
  }
});

test('新版 x-web：放行 https://api.x.com/graphql/ 跨域旁听与新 op 路由，拒绝非白名单跨域', async () => {
  const h = makeHarness();
  const { doc, window, globals } = h;
  const isolated = { ...globals };
  runInNewContext(tap, { ...globals });
  runInNewContext(rel, isolated);
  await flush();

  doc.cookie = 'twid=u%3D1';
  assert.equal(isolated.XIRRel.session().account, 'uid-1');

  const notifDelivered = [];
  const repliesDelivered = [];
  const postsDelivered = [];
  const schedDelivered = [];
  const createDelivered = [];
  const postEvents = [];
  isolated.XIRRel.onNotificationsTap = (item) => notifDelivered.push(item);
  isolated.XIRRel.onRepliesTap = (item) => repliesDelivered.push(item);
  isolated.XIRRel.onPostsTap = (item) => postsDelivered.push(item);
  isolated.XIRRel.onScheduledTap = (text) => schedDelivered.push(text);
  isolated.XIRRel.onCreateTweetTap = (text) => createDelivered.push(text);
  isolated.XIRRel.onPostEvent = (ev) => postEvents.push(ev);

  const apiBase = 'https://api.x.com/graphql';
  const sendFetch = async (url, init, bodyText = '{"data":{}}') => {
    const p = window.fetch(url, init);
    h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => bodyText }) });
    await p;
    await flush();
  };

  const notifUrl = `${apiBase}/h1/NotificationsTimeline?variables=${encodeURIComponent(JSON.stringify({ timelineType: 'Priority', count: 40 }))}`;
  const repliesUrl = `${apiBase}/h2/UserRepliesTimeline?variables=${encodeURIComponent(JSON.stringify({ screenName: 'Me', count: 20 }))}`;
  const origUrl = `${apiBase}/h3/UserOriginalsTimeline?variables=${encodeURIComponent(JSON.stringify({ screenName: 'Me', count: 20 }))}`;

  await sendFetch(notifUrl);
  await sendFetch(repliesUrl);
  await sendFetch(origUrl);
  await sendFetch(`${apiBase}/h4/scheduledPostsQuery?variables=%7B%7D`, undefined, '{"data":{"viewer_v2":{"scheduled_tweet_list":[]}}}');
  await sendFetch(`${apiBase}/h5/composeOpeningsScheduledListQuery?variables=%7B%7D`, undefined, '{"data":{"viewer_v2":{"scheduled_tweet_list":[]}}}');
  await sendFetch(`${apiBase}/h6/createTweetNoteTweetMutation`, { method: 'POST' }, '{"data":{"create_tweet":{"tweet_results":{"result":{"rest_id":"1"}}}}}');
  await sendFetch(`${apiBase}/h7/CreateScheduledTweet`, { method: 'POST', body: '{"variables":{"execute_at":1800000000}}' }, '{"data":{"tweet":{"rest_id":"s2"}}}');

  // 非白名单跨域不得记录 URL
  await sendFetch('https://evil.example/i/api/graphql/h1/NotificationsTimeline?variables=%7B%7D');

  assert.equal(notifDelivered.length, 1);
  assert.equal(notifDelivered[0].url, notifUrl);
  assert.equal(repliesDelivered.length, 1);
  assert.equal(repliesDelivered[0].url, repliesUrl);
  assert.equal(postsDelivered.length, 1);
  assert.equal(postsDelivered[0].url, origUrl);
  assert.equal(schedDelivered.length, 2);
  assert.equal(createDelivered.length, 1);
  assert.equal(postEvents.length, 1);
  assert.equal(postEvents[0].op, 'CreateScheduledTweet');
});

test('P2-3 / P2-2 回归：isTrustedUrl 统一拦跨域、fetch(URL)/fetch(Request) 捕获 reqBody、rel 保留 prev.isReply', async () => {
  const h = makeHarness();
  const { doc, window, globals } = h;
  class FakeRequest {
    constructor(url, init = {}) {
      this.url = url;
      this.method = init.method || 'GET';
      this._body = init.body || '';
      this.bodyUsed = false;
    }
    clone() {
      if (this.bodyUsed) throw new Error('body already used');
      return new FakeRequest(this.url, { method: this.method, body: this._body });
    }
    async text() {
      this.bodyUsed = true;
      return this._body;
    }
  }
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    if (input instanceof FakeRequest) input.bodyUsed = true;
    return origFetch.call(this, input, init);
  };
  const tapGlobals = { ...globals, Request: FakeRequest };
  const isolated = { ...globals, Request: FakeRequest };
  runInNewContext(tap, tapGlobals);
  runInNewContext(rel, isolated);
  await flush();

  doc.cookie = 'twid=u%3D1';
  assert.equal(isolated.XIRRel.session().account, 'uid-1');

  const notifDelivered = [];
  const postEvents = [];
  isolated.XIRRel.onNotificationsTap = (item) => notifDelivered.push(item);
  isolated.XIRRel.onPostEvent = (ev) => postEvents.push(ev);

  // 1. 非白名单跨域 fetch 不得 clone 响应体也不得投递
  let evilCloned = 0;
  let p = window.fetch('https://evil.example/i/api/graphql/h1/NotificationsTimeline?variables=%7B%7D');
  h.settle({ status: 200, headers: new Map(), clone() { evilCloned++; return { text: async () => '{"data":{}}' }; } });
  await p;
  await flush();
  assert.equal(evilCloned, 0, '非白名单跨域不得 clone 响应体');
  assert.equal(notifDelivered.length, 0);

  // 2. fetch(new URL(...)) 正常旁听
  const urlObj = new URL('https://api.x.com/graphql/h1/NotificationsTimeline?variables=%7B%7D');
  p = window.fetch(urlObj);
  h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => '{"data":{}}' }) });
  await p;
  await flush();
  assert.equal(notifDelivered.length, 1);
  assert.equal(notifDelivered[0].url, urlObj.href);

  // 3. fetch(new Request(...)) POST CreateScheduledTweet 在 origFetch 消费 body 前 clone 并捕获 reqBody
  const req = new FakeRequest('https://api.x.com/graphql/h7/CreateScheduledTweet', {
    method: 'POST',
    body: '{"variables":{"execute_at":1810000000}}',
  });
  p = window.fetch(req);
  h.settle({ status: 200, headers: new Map(), clone: () => ({ text: async () => '{"data":{"tweet":{"rest_id":"s9"}}}' }) });
  await p;
  await flush();
  assert.equal(postEvents.length, 1);
  assert.equal(postEvents[0].op, 'CreateScheduledTweet');
  assert.match(postEvents[0].req, /1810000000/);

  // 4. P2-2: rel.js take() 遇到后续缺少 rtoStatus 的部分载荷时保留 prev.isReply
  h.getStorageChanged()({ 'snap:uid-1': { newValue: { show: { rel: true, shareCopy: true, velocity: true } } } }, 'local');
  const feedUrl = 'https://api.x.com/graphql/h9/HomeTimeline';
  p = window.fetch(feedUrl);
  h.settle({
    status: 200, headers: new Map(),
    clone: () => ({
      text: async () => JSON.stringify({
        data: {
          t: {
            rest_id: '7001',
            views: { count: '120' },
            details: { created_at_ms: 1_700_000_000_000, full_text: 'reply' },
            legacy: { conversation_id_str: '7000' },
            reply_to_results: { rest_id: '7000' },
          },
        },
      }),
    }),
  });
  await p;
  await flush();
  assert.equal(isolated.XIRRel.tweetMetric('7001')?.isReply, true);

  // 第二次仅更新浏览量，不带 reply_to_results
  p = window.fetch(feedUrl);
  h.settle({
    status: 200, headers: new Map(),
    clone: () => ({
      text: async () => JSON.stringify({
        data: {
          t: {
            rest_id: '7001',
            views: { count: '250' },
            legacy: { conversation_id_str: '7000' },
          },
        },
      }),
    }),
  });
  await p;
  await flush();
  assert.equal(isolated.XIRRel.tweetMetric('7001')?.views, 250);
  assert.equal(isolated.XIRRel.tweetMetric('7001')?.isReply, true, '后续部分载荷不得将已知 isReply 冲回 false');

  // 冷启动首屏：snap:<account> 尚未加载完成时应默认采集 tweetMetrics（不丢首屏浏览量/流速）
  const coldH = makeHarness();
  const coldIso = { ...coldH.globals };
  // 延迟 snap:<account> 读取，模拟冷启动时首屏接口先于 snap 返回
  const origGet = coldH.globals.chrome.storage.local.get;
  let resolveSnap = null;
  coldH.globals.chrome.storage.local.get = (k) => {
    if (typeof k === 'string' && k.startsWith('snap:')) {
      return new Promise((r) => { resolveSnap = r; });
    }
    return origGet(k);
  };
  runInNewContext(tap, { ...coldH.globals });
  runInNewContext(rel, coldIso);
  await flush();
  coldH.doc.cookie = 'twid=u%3D1';
  assert.equal(coldIso.XIRRel.session().account, 'uid-1');
  const coldP = coldH.window.fetch(feedUrl);
  coldH.settle({
    status: 200, headers: new Map(),
    clone: () => ({
      text: async () => JSON.stringify({
        data: { t: { rest_id: '8001', views: { count: '987' }, details: { created_at_ms: 1_700_000_000_000 } } },
      }),
    }),
  });
  await coldP;
  await flush();
  assert.equal(coldIso.XIRRel.tweetMetric('8001')?.views, 987, '冷启动 snap 未就绪前也应采集首屏 views 指标');
  resolveSnap?.({ 'snap:uid-1': { show: { views: false, velocity: false } } });
  await flush();
  assert.equal(coldIso.XIRRel.tweetMetric('8001'), null, 'snap 加载后确认关闭 views/velocity 时应立即清空指标缓存');

  // 冷启动 accounts 审批竞态：fetch 早于 chrome.storage.local.get('accounts') 发起，响应到达前同号审批落盘，仍须完整旁听且切号绝不串号
  const raceH = makeHarness();
  raceH.doc.cookie = 'twid=u%3D1';
  const raceIso = { ...raceH.globals };
  let resolveAccounts = null;
  raceH.globals.chrome.storage.local.get = (k) => {
    if (k === 'accounts') return new Promise((r) => { resolveAccounts = r; });
    return Promise.resolve({ 'snap:uid-1': { show: { views: true } } });
  };
  runInNewContext(tap, { ...raceH.globals });
  runInNewContext(rel, raceIso);
  // 此时 accounts 尚未返回，tap.js 的 approvalReady 为 false；页面已抢先发出首屏 GraphQL fetch
  const earlyP = raceH.window.fetch(feedUrl);
  // 随后 accounts 返回并批准 uid-1
  resolveAccounts?.({ accounts: { 'uid-1': { enabled: true, userId: '1', activation: 9 } } });
  await flush();
  raceH.settle({
    status: 200, headers: new Map(),
    clone: () => ({
      text: async () => JSON.stringify({
        data: { t: { rest_id: '8002', views: { count: '4321' }, details: { created_at_ms: 1_700_000_000_000 } } },
      }),
    }),
  });
  await earlyP;
  await flush();
  assert.equal(raceIso.XIRRel.tweetMetric('8002')?.views, 4321, '冷启动抢跑的同号首屏请求在审批落盘后必须完整旁听');

  // 跨号隔离回归：冷启动抢跑时为 u=9，响应前切到已启用的 u=1，绝不得串号读取
  const crossH = makeHarness();
  crossH.doc.cookie = 'twid=u%3D9';
  const crossIso = { ...crossH.globals };
  let resolveCrossAccounts = null;
  crossH.globals.chrome.storage.local.get = (k) => {
    if (k === 'accounts') return new Promise((r) => { resolveCrossAccounts = r; });
    return Promise.resolve({});
  };
  runInNewContext(tap, { ...crossH.globals });
  runInNewContext(rel, crossIso);
  let crossCloned = 0;
  const crossP = crossH.window.fetch(feedUrl);
  crossH.doc.cookie = 'twid=u%3D1';
  resolveCrossAccounts?.({ accounts: { 'uid-1': { enabled: true, userId: '1', activation: 9 } } });
  await flush();
  crossH.settle({
    status: 200, headers: new Map(),
    clone: () => {
      crossCloned++;
      return { text: async () => '{"data":{"t":{"rest_id":"8003","views":{"count":"999"}}}}' };
    },
  });
  await crossP;
  await flush();
  assert.equal(crossCloned, 0, '冷启动抢跑后若期间切换账号，响应到达时绝不得 clone 或串号入库');
});

test('x-web SSR 首屏无 fetch 兜底：requestHydrate 经私有通道只读同步 Relay Store 推文指标，未启用账号零读取', async () => {
  const h = makeHarness();
  const { doc, globals } = h;
  let storeReadCount = 0;
  const records = {
    'VHdlZXQ69001': {
      __id: 'VHdlZXQ69001',
      __typename: 'Tweet',
      rest_id: '9001',
      views: { __ref: 'client:9001:views' },
      details: { __ref: 'client:9001:details' },
      legacy: { __ref: 'client:9001:legacy' },
      core: { __ref: 'client:9001:core' },
    },
    'client:9001:views': { __typename: 'ViewCountInfo', count: '76' },
    'client:9001:details': { created_at_ms: 1797400000000 },
    'client:9001:legacy': { conversation_id_str: '9001' },
    'client:9001:core': { user_results: { __ref: 'client:9001:ur' } },
    'client:9001:ur': { result: { __ref: 'VXNlcjox' } },
    'VXNlcjox': { rest_id: '1' },
    'VHdlZXQ69002': {
      __id: 'VHdlZXQ69002',
      __typename: 'Tweet',
      rest_id: '9002',
      views: { __ref: 'client:9002:views' },
      reply_to_results: { __ref: 'client:9002:rto' },
    },
    'client:9002:views': { __typename: 'ViewCountInfo', count: '520' },
    'client:9002:rto': { result: { __ref: 'VHdlZXQ69001' } },
  };
  const fakeEnv = {
    getStore: () => ({
      getSource: () => {
        storeReadCount++;
        return {
          getRecordIDs: () => Object.keys(records),
          get: (id) => records[id] || null,
        };
      },
    }),
  };
  const fakeArticle = {
    __reactFiber$test: {
      memoizedProps: {},
      return: {
        memoizedProps: { value: { environment: fakeEnv } },
        return: null,
      },
    },
  };
  doc.querySelector = (sel) => (sel === 'article' ? fakeArticle : null);

  const isolated = { ...globals };
  runInNewContext(tap, { ...globals });
  runInNewContext(rel, isolated);
  await flush();

  // 未启用账号（u=9）调用 requestHydrate 绝不读取 Relay Store
  doc.cookie = 'twid=u%3D9';
  assert.equal(isolated.XIRRel.session(), null);
  isolated.XIRRel.requestHydrate();
  await flush();
  assert.equal(storeReadCount, 0, '未启用账号绝不得读取页面 Relay Store');
  assert.equal(isolated.XIRRel.tweetMetric('9001'), null);

  // 切换到已启用账号（u=1），调用 requestHydrate 后成功同步 views.count 与 createdAt
  doc.cookie = 'twid=u%3D1';
  assert.equal(isolated.XIRRel.session().account, 'uid-1');
  isolated.XIRRel.requestHydrate();
  await flush();
  assert.equal(storeReadCount, 1, '已启用账号按需触发一次只读 Relay Store 同步');
  const m = isolated.XIRRel.tweetMetric('9001');
  assert.equal(m?.views, 76);
  assert.equal(m?.createdAt, 1797400000000);
  assert.equal(m?.uid, '1');
  assert.equal(m?.isReply, false);
  const mReply = isolated.XIRRel.tweetMetric('9002');
  assert.equal(mReply?.views, 520);
  assert.equal(mReply?.isReply, true, 'Relay Store 中 reply_to_results.result 引用须正确识别为回复帖，防止误挂流速角标');
});

test('x-web SSR Relay Store 增强水合：优先命中屏幕缺失 wantedIds（无视 300 条上限）、补全作者关系/粉丝/归属与 TweetWithVisibilityResults', async () => {
  const h = makeHarness();
  const { doc, globals } = h;
  const records = {};
  // 1) 在最前面放一条置顶老帖 10001（含作者关系 mutual、粉丝数、以及无 views 时的 reply_to_user_results）
  records['VHdlZXQ610001'] = {
    __id: 'VHdlZXQ610001',
    __typename: 'Tweet',
    rest_id: '10001',
    views: { __ref: 'client:10001:views' },
    details: { __ref: 'client:10001:details' },
    legacy: { __ref: 'client:10001:legacy' },
    core: { __ref: 'client:10001:core' },
  };
  records['client:10001:views'] = { count: '9999' };
  records['client:10001:details'] = { created_at_ms: 1797400000000 };
  records['client:10001:legacy'] = { conversation_id_str: '10001' };
  records['client:10001:core'] = { user_results: { __ref: 'client:10001:ur' } };
  records['client:10001:ur'] = { result: { __ref: 'VXNlcjoyMDA=' } };
  records['VXNlcjoyMDA='] = {
    rest_id: '200',
    core: { __ref: 'client:u200:core' },
    relationship_perspectives: { __ref: 'client:u200:rel' },
    relationship_counts: { __ref: 'client:u200:counts' },
  };
  records['client:u200:core'] = { screen_name: 'AliceSSR', name: 'Alice' };
  records['client:u200:rel'] = { following: true, followed_by: true };
  records['client:u200:counts'] = { followers: 12345 };

  // 2) 一条通过 TweetWithVisibilityResults 包装的回复帖 10002（无 views、无 legacy，仅顶层 conversation_id_str + reply_to_results + reply_to_user_results）
  records['VHdlZXQ610002'] = {
    __id: 'VHdlZXQ610002',
    __typename: 'Tweet',
    rest_id: '10002',
    conversation_id_str: '10001',
    reply_to_results: { __ref: 'client:10002:rto' },
    reply_to_user_results: { __ref: 'client:10002:rtou' },
  };
  records['client:10002:rto'] = { result: { __ref: 'client:10002:vis' } };
  records['client:10002:vis'] = { __typename: 'TweetWithVisibilityResults', tweet: { __ref: 'VHdlZXQ610001' } };
  records['client:10002:rtou'] = { result: { __ref: 'VXNlcjox' } };
  records['VXNlcjox'] = { rest_id: '1' };

  // 3) 后面再塞 320 条新推文，把 10001 / 10002 挤出默认 300 条倒序窗口
  for (let i = 0; i < 320; i++) {
    const id = String(20000 + i);
    records[`VHdlZXQ:${id}`] = {
      __id: `VHdlZXQ:${id}`,
      __typename: 'Tweet',
      rest_id: id,
      views: { __ref: `client:${id}:views` },
    };
    records[`client:${id}:views`] = { count: String(100 + i) };
  }

  let storeReadCount = 0;
  const fakeEnv = {
    getStore: () => ({
      getSource: () => ({
        getRecordIDs: () => {
          storeReadCount++;
          return Object.keys(records);
        },
        get: (id) => records[id] || null,
      }),
    }),
  };
  const fakeArticle = {
    __reactFiber$test: {
      memoizedProps: { environment: fakeEnv },
      return: null,
    },
  };
  doc.querySelector = (sel) => (sel === 'article' ? fakeArticle : null);

  const isolated = { ...globals };
  runInNewContext(tap, { ...globals });
  runInNewContext(rel, isolated);
  await flush();

  doc.cookie = 'twid=u%3D1';
  assert.equal(isolated.XIRRel.session().account, 'uid-1');

  // 1) 同帧多模块依次请求不同 ID（content.js 先要 10001，views.js 紧接着要 10002）：不得互相饿死
  isolated.XIRRel.requestHydrate(['10001']);
  isolated.XIRRel.requestHydrate(['10002']);
  await flush();
  assert.equal(storeReadCount, 2, '同帧不同 ID 的定向水合请求不得被全局节流误杀');

  const m1 = isolated.XIRRel.tweetMetric('10001');
  assert.equal(m1?.views, 9999, '超过 300 条上限时 wantedIds 中的旧帖仍须优先水合');
  assert.equal(m1?.followers, 12345, '水合应携带作者粉丝数供流速/资料使用');
  assert.equal(isolated.XIRRel.rel.get('alicessr'), 'mutual', '水合应补齐作者互关关系供 SSR 首屏关系小标展示');
  assert.equal(isolated.XIRRel.userByHandle('alicessr')?.id, '200', '水合应补齐 handle -> userId 映射供 AI 标记使用');

  const t2 = isolated.XIRRel.tweets.get('10002');
  assert.equal(t2?.conv, '10001', '顶层 rec.conversation_id_str（无 legacy）须被保留');
  assert.equal(t2?.rtoStatus, '10001', 'TweetWithVisibilityResults 包装的 reply_to_results.result 须正确解包出原帖 ID');
  assert.equal(t2?.rtoUser, '1', 'reply_to_user_results 须正确解包出被回复人 ID');
  assert.equal(isolated.XIRRel.placeOf('10002', '1', isolated.XIRRel.tweets, isolated.XIRRel.convOwners), 'me', 'SSR 通知页水合后 placeOf 应能直接判定 M 归属');

  // 2) 短 TTL 负缓存：Relay Store 中不存在的推文 ID（如推广帖）连续多次请求只扫描一次，force:true 可穿透
  isolated.XIRRel.requestHydrate(['999999']);
  isolated.XIRRel.requestHydrate(['999999']);
  isolated.XIRRel.requestHydrate(['999999']);
  assert.equal(storeReadCount, 3, '不存在于 Relay Store 的 ID 在冷却期内不得反复扫描全库');
  isolated.XIRRel.requestHydrate(['999999'], { force: true });
  assert.equal(storeReadCount, 4, '显式用户操作传入 force:true 应穿透冷却期');
});
