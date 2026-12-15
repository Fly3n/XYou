// 页面共享轻量底座（document_idle 首个加载）：
// 1) 收敛各内容脚本重复的 DOM 解析/提示/菜单关闭工具，修正引用帖判定的 O(depth) 早停；
// 2) 单次订阅 chrome.storage.local 的 snap:<account> 并分发给各功能模块，避免 5 份重复读取与监听；
// 3) 合并 4 个常驻全树 MutationObserver 为单一按需观察器（无活跃模块或后台时 disconnect，绝不跨帧缓存 article 归属，防虚拟滚动复用错人）。
/* global XIRRel */

const XIRPage = (() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    statusLink: 'a[href*="/status/"]',
    menu: '[role="menu"]',
  };
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'hashtag']);
  const OURS = '.xir-badge, .xir-chip, .xir-vel, .xir-views, .xir-sched, .xir-copy-item, .xir-ai-menu-item, .xir-toast, .xir-reload-toast';

  const alive = () => !!globalThis.chrome?.runtime?.id;

  const isOurs = (n) => n?.nodeType === 1 && Boolean(n.matches?.(OURS));
  const onlyOurs = (r) => {
    if (r?.target?.closest?.(OURS)) return true;
    if (r?.type === 'attributes') return false;
    return [...(r?.addedNodes || [])].every(isOurs) && [...(r?.removedNodes || [])].every(isOurs);
  };

  /** 判断 el 是否位于引用帖内部：向上回溯一旦包含主作者节点立即早停，避免每层重复 querySelectorAll。 */
  function isInsideQuote(el, article, mainAuthor = null) {
    if (!el || !article) return false;
    const main = mainAuthor || article.querySelector?.(SEL.userName) || null;
    if (main && (el === main || main.contains?.(el))) return false;
    let cur = el.parentElement;
    while (cur && cur !== article) {
      if (main && (cur === main || cur.contains?.(main))) return false;
      const hit = cur.querySelector?.(SEL.userName);
      if (hit && hit !== main) return true;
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

  function tweetIdOf(article, mainAuthor = null) {
    if (!article) return null;
    const main = mainAuthor || article.querySelector?.(SEL.userName) || null;
    const links = [...(article.querySelectorAll?.(SEL.statusLink) || [])].filter((a) => !isInsideQuote(a, article, main));
    const timeLink = links.find((a) => a.querySelector?.('time'));
    const hit = (timeLink || links[0])?.getAttribute?.('href')?.match(/\/status\/(\d+)/)?.[1];
    if (hit) return hit;
    const pathId = (globalThis.location?.pathname || '').match(/\/status\/(\d+)/)?.[1];
    if (pathId && document.querySelector?.(SEL.tweet) === article) return pathId;
    return null;
  }

  function isDarkPage() {
    try {
      const bg = globalThis.getComputedStyle?.(document.body)?.backgroundColor || '';
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!m) return false;
      return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) < 128_000;
    } catch {
      return false;
    }
  }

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

  function closeMenu(dropdown) {
    const menu = dropdown?.closest?.(SEL.menu) || dropdown;
    const layers = document.getElementById?.('layers');
    if (menu && layers?.contains?.(menu)) {
      let cur = menu;
      while (cur && cur.parentElement && cur.parentElement !== layers) {
        const siblings = [...cur.parentElement.children].filter((c) => c !== cur && !c.contains(menu));
        const backdrop = siblings.find((c) => {
          const r = c.getBoundingClientRect?.();
          return r && r.width >= window.innerWidth * 0.5 && r.height >= window.innerHeight * 0.5;
        });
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

  // ---------- 单一共享常驻 MutationObserver（按需启停、零空转） ----------

  const domWatchers = new Map(); // moduleKey -> fn()
  let observing = false;
  let rafScheduled = false;

  function flushWatchers() {
    rafScheduled = false;
    if (!alive() || document.visibilityState === 'hidden' || !domWatchers.size) return;
    for (const fn of domWatchers.values()) {
      try { fn(); } catch {}
    }
  }

  function scheduleFlush() {
    if (rafScheduled || !alive() || document.visibilityState === 'hidden' || !domWatchers.size) return;
    rafScheduled = true;
    requestAnimationFrame(flushWatchers);
  }

  const sharedObserver = typeof MutationObserver === 'function'
    ? new MutationObserver((records) => {
      if (records?.length && records.every(onlyOurs)) return;
      scheduleFlush();
    })
    : null;

  function syncSharedObserver() {
    if (!sharedObserver) return;
    const shouldObserve = alive() && domWatchers.size > 0 && Boolean(document.body) && document.visibilityState !== 'hidden';
    if (shouldObserve) {
      if (!observing) {
        sharedObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
        observing = true;
      }
    } else if (observing) {
      sharedObserver.disconnect();
      observing = false;
    }
  }

  function watchDom(key, fn) {
    domWatchers.set(key, fn);
    syncSharedObserver();
  }

  function unwatchDom(key) {
    if (!domWatchers.delete(key)) return;
    syncSharedObserver();
  }

  function disconnectAll() {
    domWatchers.clear();
    if (sharedObserver) {
      sharedObserver.disconnect();
      observing = false;
    }
  }

  // ---------- 单一 snap:<account> 订阅与分发 ----------

  let currentSession = null;
  let currentSnap = null;
  let snapLoaded = false;
  const snapListeners = new Set();

  function emitSnap() {
    for (const fn of snapListeners) {
      try { fn(currentSnap, currentSession); } catch {}
    }
  }

  async function handleSession(next) {
    currentSession = next || null;
    currentSnap = null;
    snapLoaded = false;
    if (!currentSession || !alive()) {
      snapLoaded = true;
      emitSnap();
      return;
    }
    const key = `snap:${currentSession.account}`;
    const stored = await Promise.resolve().then(() => chrome.storage?.local?.get?.(key)).catch(() => ({}));
    if ((typeof XIRRel !== 'undefined' ? XIRRel.session?.() : null) !== next) return;
    currentSnap = stored?.[key] || null;
    snapLoaded = true;
    emitSnap();
  }

  function onSnap(fn) {
    snapListeners.add(fn);
    if (snapLoaded) {
      try { fn(currentSnap, currentSession); } catch {}
    }
    return () => snapListeners.delete(fn);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener?.('visibilitychange', () => {
      syncSharedObserver();
      if (document.visibilityState === 'visible' && domWatchers.size) scheduleFlush();
    });
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !alive() || !currentSession) return;
      if (typeof XIRRel !== 'undefined' && XIRRel.session?.()?.account !== currentSession.account) return;
      const key = `snap:${currentSession.account}`;
      if (changes[key]) {
        currentSnap = changes[key].newValue || null;
        snapLoaded = true;
        emitSnap();
      }
    });
  }

  if (typeof XIRRel !== 'undefined') {
    XIRRel.onSession?.(handleSession);
    handleSession(XIRRel.session?.() || null);
  }

  return {
    RESERVED,
    OURS,
    isOurs,
    onlyOurs,
    isInsideQuote,
    handleOf,
    tweetIdOf,
    isDarkPage,
    showToast,
    closeMenu,
    watchDom,
    unwatchDom,
    disconnectAll,
    scheduleFlush,
    onSnap,
    getSnap: () => currentSnap,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.XIRPage = XIRPage;
