// 内容脚本：手动 AI 账号标记与可选隐藏（纯本地、零请求、受设置页独立开关与账号启用状态控制）。
// - 点击任意推文右上角原生「···」更多菜单时，短窗口注入「标记为 AI / 取消 AI 标记」；
// - 已标 AI 账号在用户名旁展示醒目 AI 小标，并可按开关在通知列表或帖子评论区隐藏其条目（纯 CSS，不删除 React 节点）。
/* global XIRRel */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    profileUserName: '[data-testid="UserName"]',
    statusLink: 'a[href*="/status/"]',
    caret: 'button[data-testid="caret"]',
    dropdown: '[data-testid="Dropdown"]',
    menu: '[role="menu"]',
    menuItem: '[role="menuitem"]',
  };
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'hashtag']);
  const MENU_PENDING_TTL_MS = 2_000;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const AI_ICON_PATH = 'M12 2a2 2 0 0 1 2 2v1h3.5A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-9A2.5 2.5 0 0 1 6.5 5H10V4a2 2 0 0 1 2-2zm-5.5 5a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h11a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5h-11zM9.25 10.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zm5.5 0a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zM8.5 15h7v1.5h-7V15z';

  const alive = () => !!globalThis.chrome?.runtime?.id;

  let currentSession = null;
  let account = null;
  let show = { aiTag: false, aiHideHome: false, aiHideNotifications: false, aiHideReplies: false };
  let aiIds = new Set();
  let aiHandles = new Map(); // 小写 handle -> userId
  let aiColor = 'purple';

  const isActive = () => alive() && show.aiTag === true && !!account && XIRRel.session?.()?.account === account;

  function sendForSession(msg) {
    const session = XIRRel.session?.();
    if (!session || !alive()) return Promise.resolve(null);
    try {
      return Promise.resolve(chrome.runtime.sendMessage({ ...msg, userId: session.userId, activation: session.activation })).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  // ---------- 推文与用户识别 ----------

  function isInsideQuote(el, article) {
    const mainAuthor = article.querySelector(SEL.userName);
    let cur = el.parentElement;
    while (cur && cur !== article) {
      const names = cur.querySelectorAll(SEL.userName);
      if (names.length && (!mainAuthor || ![...names].includes(mainAuthor))) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function handleOf(nameEl) {
    if (!nameEl) return null;
    for (const a of nameEl.querySelectorAll('a[href^="/"]')) {
      const m = a.getAttribute('href')?.match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (m && !RESERVED.has(m[1].toLowerCase())) return m[1].toLowerCase();
    }
    return null;
  }

  function tweetIdOf(article) {
    if (!article) return null;
    const links = [...article.querySelectorAll(SEL.statusLink)].filter((a) => !isInsideQuote(a, article));
    const timeLink = links.find((a) => a.querySelector('time'));
    const hit = (timeLink || links[0])?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1];
    if (hit) return hit;
    const pathId = location.pathname.match(/\/status\/(\d+)/)?.[1];
    if (pathId && document.querySelector(SEL.tweet) === article) return pathId;
    return null;
  }

  function resolveUser(nameEl, article = null) {
    const handle = handleOf(nameEl);
    const tid = article && article.querySelector(SEL.userName) === nameEl ? tweetIdOf(article) : null;
    const tweetUid = tid ? XIRRel.tweets?.get(tid)?.uid || null : null;
    const prof = (tweetUid && XIRRel.userById?.(tweetUid)) || (handle && XIRRel.userByHandle?.(handle)) || null;
    const userId = tweetUid || prof?.id || (handle && aiHandles.get(handle)) || null;
    const rawHandle = prof?.rawHandle || handle || '';
    const name = prof?.name || rawHandle || '';
    return { userId, handle: handle || prof?.handle || '', rawHandle, name };
  }

  function isTaggedUser(info) {
    if (!info) return false;
    const myId = XIRRel.sessionUserId?.() || currentSession?.userId || null;
    if (info.userId && myId && info.userId === myId) return false;
    if (info.userId && aiIds.has(info.userId)) return true;
    if (info.handle && aiHandles.has(info.handle)) return true;
    return false;
  }

  // ---------- 轻提示（复用 .xir-toast） ----------

  let toastTimer = null;
  let toastHideTimer = null;
  function showToast(message, isError = false) {
    clearTimeout(toastTimer);
    clearTimeout(toastHideTimer);
    let el = document.querySelector('.xir-toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'xir-toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.classList.remove('is-show');
    requestAnimationFrame(() => el.classList.add('is-show'));
    toastTimer = setTimeout(() => {
      el.classList.remove('is-show');
      toastHideTimer = setTimeout(() => el.remove(), 220);
    }, 2_000);
  }

  // ---------- 用户名旁 AI 小标 & 通知/评论区隐藏 ----------

  function markNameEl(nameEl, article) {
    const info = resolveUser(nameEl, article);
    const tagged = isActive() && isTaggedUser(info);
    let chip = nameEl.querySelector('.xir-ai-chip');
    if (!tagged) {
      chip?.remove();
      return false;
    }
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'xir-chip xir-ai-chip';
      chip.dataset.xirK = 'ai';
      chip.textContent = 'AI';
      chip.title = '已手动标记为 AI 账号';
    }
    const host = nameEl.lastElementChild || nameEl;
    if (chip.parentElement !== host) host.appendChild(chip);
    if (chip.dataset.xirC !== aiColor) chip.dataset.xirC = aiColor;
    return true;
  }

  function shouldHideContext() {
    if (!isActive()) return { hide: false, mainStatusId: null };
    const path = location.pathname || '';
    if (show.aiHideHome && (path === '/' || path === '/home' || path.startsWith('/home/'))) {
      return { hide: true, mainStatusId: null };
    }
    if (show.aiHideNotifications && path.startsWith('/notifications')) {
      return { hide: true, mainStatusId: null };
    }
    if (show.aiHideReplies) {
      const m = path.match(/^\/[^/]+\/status\/(\d+)/);
      if (m) return { hide: true, mainStatusId: m[1] };
    }
    return { hide: false, mainStatusId: null };
  }

  /** 个人主页顶部资料卡（[data-testid="UserName"]）解析 handle 并补标 AI 小标。 */
  function markProfileHeader() {
    const profileEl = document.querySelector?.(SEL.profileUserName);
    if (!profileEl) return;
    const pathMatch = (location.pathname || '').match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/);
    let handle = pathMatch && !RESERVED.has(pathMatch[1].toLowerCase()) ? pathMatch[1].toLowerCase() : null;
    if (!handle) {
      const atMatch = (profileEl.textContent || '').match(/@([A-Za-z0-9_]{1,15})/);
      if (atMatch && !RESERVED.has(atMatch[1].toLowerCase())) handle = atMatch[1].toLowerCase();
    }
    const prof = handle ? XIRRel.userByHandle?.(handle) : null;
    const userId = prof?.id || (handle && aiHandles.get(handle)) || null;
    const tagged = isActive() && isTaggedUser({ userId, handle: handle || '' });
    let chip = profileEl.querySelector?.('.xir-ai-chip');
    if (!tagged) {
      chip?.remove();
      return;
    }
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'xir-chip xir-ai-chip';
      chip.dataset.xirK = 'ai';
      chip.textContent = 'AI';
      chip.title = '已手动标记为 AI 账号';
    }
    const host = profileEl.lastElementChild || profileEl;
    if (chip.parentElement !== host) host.appendChild(chip);
    if (chip.dataset.xirC !== aiColor) chip.dataset.xirC = aiColor;
  }

  function scanPage() {
    if (!document.body) return;
    if (!isActive()) {
      cleanupDom();
      return;
    }
    const ctx = shouldHideContext();
    for (const article of document.querySelectorAll(SEL.tweet)) {
      const mainName = article.querySelector(SEL.userName);
      const mainTagged = mainName ? markNameEl(mainName, article) : false;
      for (const nameEl of article.querySelectorAll(SEL.userName)) {
        if (nameEl !== mainName) markNameEl(nameEl, article);
      }
      const tid = ctx.mainStatusId ? tweetIdOf(article) : null;
      const isMainPost = !!(ctx.mainStatusId && tid === ctx.mainStatusId);
      const hideThis = ctx.hide && mainTagged && !isMainPost;
      article.classList.toggle('xir-ai-hidden', hideThis);
    }
    // 通知列表非 article 卡片或其他位置的 User-Name 也补标 AI
    for (const nameEl of document.querySelectorAll(SEL.userName)) {
      if (nameEl.closest(SEL.tweet)) continue;
      markNameEl(nameEl, null);
    }
    // 个人主页顶部资料卡名字旁补标 AI
    markProfileHeader();
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-ai-chip')) el.remove();
    for (const el of document.querySelectorAll('.xir-ai-hidden')) el.classList.remove('xir-ai-hidden');
  }

  let scanScheduled = false;
  function scheduleScan() {
    if (scanScheduled || !isActive() || document.visibilityState === 'hidden') return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      scanPage();
    });
  }

  const OURS = '.xir-vel, .xir-badge, .xir-chip, .xir-sched, .xir-copy-item, .xir-ai-menu-item, .xir-toast, .xir-reload-toast';
  const isOurs = (n) => n?.nodeType === 1 && Boolean(n.matches?.(OURS));
  const onlyOurs = (r) => Boolean(r?.target?.closest?.(OURS)) || ([...(r?.addedNodes || [])].every(isOurs) && [...(r?.removedNodes || [])].every(isOurs));
  const domObserver = new MutationObserver((records) => {
    if (records?.length && records.every(onlyOurs)) return;
    scheduleScan();
  });

  // ---------- 原生「···」更多菜单注入「标记为 AI / 取消 AI 标记」 ----------

  function closeMenu(dropdown) {
    const menu = dropdown?.closest(SEL.menu) || dropdown;
    const layers = document.getElementById('layers');
    if (menu && layers?.contains(menu)) {
      let cur = menu;
      while (cur && cur.parentElement && cur.parentElement !== layers) {
        const siblings = [...cur.parentElement.children].filter((c) => c !== cur && !c.contains(menu));
        const backdrop = siblings.find((c) => {
          const r = c.getBoundingClientRect?.();
          return r && r.width >= window.innerWidth * 0.5 && r.height >= window.innerHeight * 0.5;
        }) || siblings[0];
        if (backdrop) {
          for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
            const Ctor = type === 'pointerdown' && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
            backdrop.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true }));
          }
          return;
        }
        cur = cur.parentElement;
      }
    }
    const esc = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true });
    (document.activeElement || document).dispatchEvent(esc);
  }

  function buildAiMenuItem(anchor, target, dropdown) {
    const tagged = isTaggedUser(target);
    const item = anchor.cloneNode(true);
    item.classList.add('xir-ai-menu-item');
    item.removeAttribute('data-testid');
    const svg = item.querySelector('svg');
    if (svg) {
      svg.setAttribute('viewBox', '0 0 24 24');
      while (svg.firstChild) svg.firstChild.remove();
      const createSvg = (tag) => (document.createElementNS ? document.createElementNS(SVG_NS, tag) : document.createElement(tag));
      const g = createSvg('g');
      const p = createSvg('path');
      p.setAttribute('d', AI_ICON_PATH);
      g.appendChild(p);
      svg.appendChild(g);
    }
    const label = tagged ? '取消 AI 标记' : '标记为 AI';
    const spans = item.querySelectorAll('span');
    if (spans.length) spans[spans.length - 1].textContent = label;
    else item.textContent = label;

    const run = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const latest = resolveUser(target.nameEl, target.article);
      const uid = latest.userId || target.userId;
      const handle = latest.rawHandle || target.rawHandle || latest.handle || target.handle;
      const name = latest.name || target.name || handle;
      closeMenu(dropdown);
      if (!uid) {
        showToast('暂未获取到该账号 ID，请刷新页面后重试', true);
        return;
      }
      const res = await sendForSession({
        type: 'xir:aiTag:toggle',
        targetUserId: uid,
        handle,
        name,
      });
      if (!res || res.error) {
        showToast(res?.error || '操作失败，请重试', true);
        return;
      }
      const who = handle ? `@${handle}` : `ID ${uid}`;
      showToast(res.tagged ? `已将 ${who} 标记为 AI` : `已取消 ${who} 的 AI 标记`);
    };
    item.addEventListener('click', run);
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') run(e);
    });
    return item;
  }

  let pendingCaret = null;
  let menuCheckScheduled = false;
  let menuWatchTimer = null;

  const menuObserver = new MutationObserver(() => {
    if (pendingCaret && isActive()) scheduleMenuInject();
  });

  function stopMenuWatch() {
    pendingCaret = null;
    clearTimeout(menuWatchTimer);
    menuWatchTimer = null;
    menuObserver.disconnect?.();
  }

  function injectAiMenuItem() {
    if (!pendingCaret || !isActive()) return;
    if (Date.now() - pendingCaret.at > MENU_PENDING_TTL_MS) {
      stopMenuWatch();
      return;
    }
    const dropdowns = document.querySelectorAll(`${SEL.dropdown}, ${SEL.menu}`);
    for (const dropdown of dropdowns) {
      if (dropdown.querySelector('.xir-ai-menu-item')) {
        stopMenuWatch();
        return;
      }
      const items = [...dropdown.querySelectorAll(SEL.menuItem)];
      if (!items.length) continue;
      // 跳过分享菜单（含「复制链接」），避免与 share-copy 混在一起
      const looksLikeShare = items.some((it) => /复制链接|copy link/i.test(it.textContent || ''));
      if (looksLikeShare) continue;
      const anchor = items[items.length - 1];
      const item = buildAiMenuItem(anchor, pendingCaret, dropdown);
      anchor.insertAdjacentElement('afterend', item);
      stopMenuWatch();
      return;
    }
  }

  function scheduleMenuInject() {
    if (menuCheckScheduled) return;
    menuCheckScheduled = true;
    requestAnimationFrame(() => {
      menuCheckScheduled = false;
      injectAiMenuItem();
    });
  }

  document.addEventListener('click', (e) => {
    if (!isActive()) return;
    const caret = e.target?.closest?.(SEL.caret);
    if (!caret) return;
    const article = caret.closest(SEL.tweet);
    if (!article) return;
    const nameEl = article.querySelector(SEL.userName);
    const info = resolveUser(nameEl, article);
    const myId = XIRRel.sessionUserId?.() || currentSession?.userId || null;
    if (info.userId && myId && info.userId === myId) return;
    if (!info.userId && !info.handle) return;
    pendingCaret = { ...info, article, nameEl, at: Date.now() };
    clearTimeout(menuWatchTimer);
    menuWatchTimer = setTimeout(stopMenuWatch, MENU_PENDING_TTL_MS);
    if (document.body) menuObserver.observe(document.body, { childList: true, subtree: true });
    scheduleMenuInject();
  }, true);

  // ---------- 快照与会话生命周期 ----------

  function syncDomObserver() {
    if (isActive() && document.body && (aiIds.size > 0 || aiHandles.size > 0) && document.visibilityState !== 'hidden') {
      domObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      domObserver.disconnect();
    }
  }

  function applySnap(snap) {
    show = {
      aiTag: snap?.show?.aiTag === true,
      aiHideHome: snap?.show?.aiHideHome === true,
      aiHideNotifications: snap?.show?.aiHideNotifications === true,
      aiHideReplies: snap?.show?.aiHideReplies === true,
    };
    aiIds = new Set(Array.isArray(snap?.aiTags?.ids) ? snap.aiTags.ids : []);
    aiHandles = new Map(Object.entries(snap?.aiTags?.handles || {}));
    aiColor = snap?.aiTags?.color || 'purple';
    syncDomObserver();
    if (isActive() && document.body && (aiIds.size > 0 || aiHandles.size > 0)) {
      scheduleScan();
    } else {
      if (!isActive()) stopMenuWatch();
      cleanupDom();
    }
  }

  document.addEventListener?.('visibilitychange', () => {
    syncDomObserver();
    if (document.visibilityState === 'visible' && isActive() && (aiIds.size > 0 || aiHandles.size > 0)) scheduleScan();
  });

  async function useSession(next) {
    currentSession = next;
    account = next?.account || null;
    stopMenuWatch();
    if (!next || !alive()) {
      applySnap(null);
      return;
    }
    const key = `snap:${next.account}`;
    const stored = await Promise.resolve().then(() => chrome.storage.local.get(key)).catch(() => ({}));
    if (XIRRel.session?.() !== next) return;
    applySnap(stored?.[key] || null);
  }

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !alive()) return;
    if (XIRRel.session?.() && account && changes[`snap:${account}`]) {
      applySnap(changes[`snap:${account}`].newValue || null);
    }
  });

  XIRRel.onDataChange?.(() => {
    if (isActive()) scheduleScan();
  });

  XIRRel.onSession?.(useSession);
  if (XIRRel.session?.()) useSession(XIRRel.session());

  globalThis.__XIRAiTagTest = { scanPage, injectAiMenuItem, cleanupDom };
})();
