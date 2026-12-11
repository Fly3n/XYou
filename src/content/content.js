// 内容脚本：① 识别当前登录账号 ② 转发页面旁听到的通知/回复/排期数据 ③ 在用户名旁注入小药丸、关系小标（互 / 粉）与通知归属标（M）。
// 全程零主动网络请求：标签只读本地快照、页面旁听内存和当前 DOM。分享菜单「复制原文」在 share-copy.js。
/* global XIRRel */

(() => {
  // 页面结构相关的选择器集中在这里，X 改版时只改这一处
  const SEL = {
    profileLink: 'a[data-testid="AppTabBar_Profile_Link"]',
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    statusLink: 'a[href*="/status/"]', // 帖子里带时间的那个链接，从它拿帖子 ID
  };
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'hashtag']);

  let account = null; // 当前账号（小写 handle）
  let users = {}; // 快照：handle -> { rank, count, color, last }
  let show = { rank: true, rel: true, place: true, schedule: true }; // 标签与排期总开关（随快照下发）
  let alive = true; // 插件被重载后旧脚本失效，停止一切动作
  let reloadShown = false;

  function isContextAlive() {
    try {
      return Boolean(chrome.runtime?.id && chrome.runtime.getManifest?.());
    } catch {
      return false;
    }
  }

  /** 扩展更新后旧标签页上下文失效：仅对曾开启 XYou 的页面在角落弹一次可关闭轻提示，绝不强行刷新。 */
  function markDead() {
    alive = false;
    domObserver.disconnect();
    if (reloadShown || !currentSession || !document.body) return;
    reloadShown = true;
    const bar = document.createElement('div');
    bar.className = 'xir-reload-toast';
    bar.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = 'XYou 已更新，刷新页面后生效';
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'xir-reload-btn';
    refresh.textContent = '立即刷新';
    refresh.addEventListener('click', () => location.reload());
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'xir-reload-close';
    close.title = '关闭提示';
    close.textContent = '×';
    close.addEventListener('click', () => bar.remove());
    bar.append(text, refresh, close);
    document.body.appendChild(bar);
  }

  const send = (msg) => {
    if (!alive || !isContextAlive()) {
      markDead();
      return Promise.resolve(null);
    }
    try {
      return Promise.resolve(chrome.runtime.sendMessage(msg)).catch((err) => {
        if (!isContextAlive() || /context invalidated/i.test(String(err?.message || err))) markDead();
        return null;
      });
    } catch (err) {
      if (!isContextAlive() || /context invalidated/i.test(String(err?.message || err))) markDead();
      return Promise.resolve(null);
    }
  };

  // ---------- 账号识别 ----------

  function detectHandle() {
    const href = document.querySelector(SEL.profileLink)?.getAttribute('href') || '';
    const m = href.match(/^\/([A-Za-z0-9_]{1,15})$/);
    return m ? m[1] : null;
  }

  let currentSession = null;
  function sendForSession(msg) {
    const session = XIRRel.session();
    return session ? send({ ...msg, userId: session.userId, activation: session.activation }) : Promise.resolve(null);
  }

  const wantsDomBadges = () => Boolean(show.rank || show.rel || show.place);

  function syncDomObserver() {
    if (alive && currentSession && document.body && wantsDomBadges() && document.visibilityState !== 'hidden') {
      domObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      domObserver.disconnect();
    }
  }

  async function useSession(next) {
    currentSession = next;
    reported = null;
    account = next?.account || null;
    asking = new Set();
    clearTimeout(askTimer);
    askTimer = null;
    useSnap(null);
    if (!next || !alive || !chrome.runtime?.id) {
      domObserver.disconnect();
      return;
    }
    const key = `snap:${next.account}`;
    const stored = await Promise.resolve().then(() => chrome.storage.local.get(key)).catch(() => ({}));
    if (XIRRel.session() !== next) return;
    useSnap(stored[key]);
    sendForSession({ type: 'xir:hello', handle: detectHandle() });
    for (const item of XIRRel.notificationsTaps.splice(0)) XIRRel.onNotificationsTap(item);
    for (const item of XIRRel.repliesTaps.splice(0)) XIRRel.onRepliesTap(item);
    for (const item of XIRRel.postsTaps.splice(0)) XIRRel.onPostsTap(item);
  }

  function useSnap(snap) {
    users = snap?.users || {};
    places.clear(); // 本机数据更新了，之前问不出来的可以再问一次
    show = snap ? { rank: true, out: true, rel: true, place: true, schedule: true, ...snap.show } : {};
    syncDomObserver();
    rescan();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (XIRRel.session() && account && changes[`snap:${account}`]) useSnap(changes[`snap:${account}`].newValue);
  });

  // ---------- 会话探测（纯本地，不发任何 X 请求） ----------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // 后台问：这个页面连着插件吗、是哪一版、当前登录哪个账号
    if (msg?.type === 'xir:ping') {
      sendResponse({
        ok: true,
        version: chrome.runtime.getManifest().version,
        userId: XIRRel.sessionUserId(),
        handle: detectHandle(),
        visible: document.visibilityState === 'visible',
      });
      return false;
    }
    return false;
  });

  // 切回 X 标签页或独立应用窗口（PWA）时立即同步状态或感知扩展更新（合并 500ms 内连续的 visibilitychange + focus）
  let lastReturnAt = 0;
  const onReturnToPage = () => {
    if (!isContextAlive()) return markDead();
    syncDomObserver();
    if (wantsDomBadges()) rescan();
    const nowTs = Date.now();
    if (nowTs - lastReturnAt < 500) return;
    lastReturnAt = nowTs;
    if (alive && XIRRel.session()) sendForSession({ type: 'xir:hello', handle: detectHandle() });
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') onReturnToPage();
    else domObserver.disconnect();
  });
  window.addEventListener('focus', onReturnToPage);

  // ---------- 转发页面旁听到的通知、回复与排期响应（零主动请求） ----------
  XIRRel.onNotificationsTap = ({ url, status, text }) => {
    if (alive) sendForSession({ type: 'xir:inbound:tap', url, status, text });
  };
  XIRRel.onRepliesTap = ({ url, status, text }) => {
    if (alive) sendForSession({ type: 'xir:replies:tap', url, status, text });
  };
  XIRRel.onPostsTap = ({ url, status, text }) => {
    if (alive && show.schedule !== false) sendForSession({ type: 'xir:posts:tap', url, status, text });
  };
  XIRRel.onCreateTweetTap = (text) => { if (alive) sendForSession({ type: 'xir:outbound:tap', text }); };
  XIRRel.onScheduledTap = (text) => { if (alive && show.schedule !== false) sendForSession({ type: 'xir:scheduled:tap', text }); };
  XIRRel.onPostEvent = (ev) => { if (alive && show.schedule !== false) sendForSession({ type: 'xir:postEvent', ...ev }); };

  // ---------- 内联标签 ----------

  function handleOf(nameEl) {
    for (const a of nameEl.querySelectorAll('a[href^="/"]')) {
      const m = a.getAttribute('href').match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (m && !RESERVED.has(m[1].toLowerCase())) return m[1].toLowerCase();
    }
    return null;
  }

  // 标签格式：[名次图标]名次 [回复图标]他回我的次数 [发出图标]我回他的次数（最后一段在「我回别人」读过之后才有）
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const makeIcon = (d) => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
    return svg;
  };
  const ICON_RANK_D = 'M1.5 14h3.5V8H1.5zM6.25 14h3.5V2.5h-3.5zM11 14h3.5V10H11z';
  const ICON_REPLY_D = 'M3 2h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H8.5L5 15v-3H3a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z';
  const ICON_OUT_D = 'M1.5 2 15 8 1.5 14l2.2-6z';

  function mark(nameEl) {
    const handle = handleOf(nameEl);
    const u = show.rank && handle && users[handle];
    let badge = nameEl.querySelector('.xir-badge');
    markRel(nameEl, handle);
    if (!u) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'xir-badge';
      const rankEl = document.createElement('span');
      rankEl.className = 'xir-rank';
      const countEl = document.createElement('span');
      countEl.className = 'xir-count';
      const outEl = document.createElement('span');
      outEl.className = 'xir-out';
      outEl.hidden = true;
      outEl.append(makeIcon(ICON_OUT_D), document.createElement('span'));
      badge.append(makeIcon(ICON_RANK_D), rankEl, makeIcon(ICON_REPLY_D), countEl, outEl);
    }
    // 标签放进用户名区域的最后一行里（@handle · 时间 那一行），不直接挂在用户名区域下面：
    // 别的插件（实测 FeedSieve）会把「用户名区域的最后一个子节点」当成那一行，往里塞自己的标记；
    // 我们要是成了最后一个子节点，它的标记就会塞进我们的标签里，把标签撑长。
    const host = nameEl.lastElementChild || nameEl;
    // 名次标签排在关系标签前面
    const next = host.querySelector(':scope > .xir-chip');
    if (badge.parentElement !== host || (next && badge.nextElementSibling !== next)) host.insertBefore(badge, next);
    // X 的列表会复用节点，同一个节点可能换成另一个人，每次都按当前 handle 重写
    const [rank, count] = [badge.children[1], badge.children[3]];
    if (rank.textContent !== String(u.rank)) rank.textContent = u.rank;
    if (count.textContent !== String(u.count)) count.textContent = u.count;
    const out = badge.children[4];
    const replied = show.out && u.replied != null ? String(u.replied) : null;
    if (out.hidden !== (replied == null)) out.hidden = replied == null;
    if (replied != null && out.lastChild.textContent !== replied) out.lastChild.textContent = replied;
    badge.dataset.handle = handle;
    // 颜色由统计层按回复次数和用户设置算好，放在快照里；色值在 badge.css 的 [data-xir-c]
    badge.dataset.xirC = u.color || 'gray';
  }

  // ---------- 关系标签和帖子归属标签 ----------
  // 用户名旁的单字小标，两个各自独立：
  //   关系：互（互关）、粉（他关注我、我没关注他）；通知列表里回复我的那条：M（这条回复在我的帖子下）。
  const REL = { mutual: '互', fan: '粉' };
  const REL_TIP = { mutual: '互关：你们互相关注', fan: '粉丝：他关注了你，你没有关注他' };
  const PLACE = { me: 'M' };
  const PLACE_TIP = { me: 'M：这条回复在我的帖子下' };
  const places = new Map(); // 帖子 ID -> 'me' | 'him' | 'other' | null（问过后台、本机数据也看不出来）
  let asking = new Set();
  let askTimer = null;

  function askPlaces() {
    askTimer = null;
    const ids = [...asking];
    asking = new Set();
    const convs = {};
    for (const id of ids) {
      const t = XIRRel.tweets.get(id);
      if (t?.rtoStatus && t.conv) convs[id] = t.conv;
    }
    const session = currentSession;
    sendForSession({ type: 'xir:where', ids, convs }).then((res) => {
      if (!session || XIRRel.session() !== session) return;
      for (const id of ids) places.set(id, res?.places?.[id] ?? null);
      if (places.size > 4000) {
        let drop = places.size - 3000;
        for (const k of places.keys()) {
          if (drop-- <= 0) break;
          places.delete(k);
        }
      }
      if (ids.some((id) => places.get(id))) rescan();
    });
  }

  /** 通知列表里，这个用户名所在的那条帖子是在谁的帖子下；不在通知列表或看不出来返回 null。 */
  function placeFor(nameEl) {
    if (!location.pathname.startsWith('/notifications')) return null;
    const article = nameEl.closest(SEL.tweet);
    if (!article || article.querySelector(SEL.userName) !== nameEl) return null; // 只标这条帖子的作者，不标被引用的帖子
    const link = [...article.querySelectorAll(SEL.statusLink)].find((a) => a.querySelector('time'));
    const id = link?.getAttribute('href').match(/\/status\/(\d+)/)?.[1];
    if (!id) return null;
    const known = XIRRel.placeOf(id, XIRRel.sessionUserId(), XIRRel.tweets, XIRRel.convOwners);
    if (known) return known;
    if (places.has(id)) return places.get(id);
    if (account && alive) {
      asking.add(id);
      askTimer ??= setTimeout(askPlaces, 300);
    }
    return null;
  }

  /** 在用户名那一行放一个单字小标（cls 区分是哪种）；text 为空就去掉。before：要排在它前面的那个节点。 */
  function chip(nameEl, cls, text, kind, title, before) {
    let el = nameEl.querySelector(`.${cls}`);
    if (!text) {
      el?.remove();
      return null;
    }
    if (!el) {
      el = document.createElement('span');
      el.className = `xir-chip ${cls}`;
    }
    const host = nameEl.lastElementChild || nameEl;
    if (el.parentElement !== host || (before && el.nextElementSibling !== before)) host.insertBefore(el, before?.parentElement === host ? before : null);
    if (el.textContent !== text) el.textContent = text;
    el.dataset.xirK = kind;
    el.title = title;
    return el;
  }

  // 一行里的顺序：名次标签、关系、帖子归属
  function markRel(nameEl, handle) {
    const other = handle && handle !== (detectHandle() || currentSession?.handle)?.toLowerCase();
    const place = other && show.place ? placeFor(nameEl) : null;
    const rel = other && show.rel ? XIRRel.rel.get(handle) : null;
    const placeEl = chip(nameEl, 'xir-place', PLACE[place], place, PLACE_TIP[place], null);
    chip(nameEl, 'xir-rel', REL[rel], rel, REL_TIP[rel], placeEl);
  }

  // 页面结构自检：仅在首次扫到帖子时一次性校验，确认正常后不再重复查 DOM（零 setInterval）
  let reported = null;
  function checkDomStructure() {
    if (!alive || reported === false || !XIRRel.session()) return;
    const tweets = document.querySelectorAll(SEL.tweet).length;
    if (!tweets) return;
    const broken = document.querySelectorAll(`${SEL.tweet} ${SEL.userName}`).length === 0;
    if (broken !== reported) {
      reported = broken;
      sendForSession({ type: 'xir:dom', broken });
    }
  }

  function rescan() {
    document.querySelectorAll(SEL.userName).forEach(mark);
    checkDomStructure();
  }

  let scheduled = false;
  function scheduleScan() {
    if (scheduled || !alive || !XIRRel.session() || !wantsDomBadges()) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      rescan();
    });
  }
  // 我们自己插、改标签也会触发这个监听；只动了自家节点的变化不用再扫一遍（含 share-copy.js 的菜单项与提示）
  const OURS = '.xir-badge, .xir-chip, .xir-vel, .xir-sched, .xir-copy-item, .xir-ai-menu-item, .xir-toast, .xir-reload-toast';
  const isOurs = (n) => n.nodeType === 1 && n.matches(OURS);
  const onlyOurs = (r) => r.target.closest?.(OURS) || ([...r.addedNodes].every(isOurs) && [...r.removedNodes].every(isOurs));
  const domObserver = new MutationObserver((records) => {
    if (records.every(onlyOurs)) return;
    if (XIRRel.session()) scheduleScan();
  });
  XIRRel.onChange = scheduleScan; // 页面又加载了一批数据，关系可能有新的

  const session = XIRRel.session();
  XIRRel.onSession(useSession);
  useSession(session);
})();
