// 页面共享轻量底座（document_idle 首个加载）：
// 1) 收敛各内容脚本重复的 DOM 解析/提示/菜单关闭工具，修正引用帖判定的 O(depth) 早停；
// 2) 单次订阅 chrome.storage.local 的 snap:<account> 并分发给各功能模块，避免 5 份重复读取与监听；
// 3) 合并 4 个常驻全树 MutationObserver 为单一按需观察器（无活跃模块或后台时 disconnect，绝不跨帧缓存 article 归属，防虚拟滚动复用错人）。
/* global XIRRel */

const XIRPage = (() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    article: 'article',
    userName: '[data-testid="User-Name"]',
    xwebAuthor: '[id$="-author"]',
    xwebTimeLink: 'a[id$="-time"][href*="/status/"]',
    xwebDetailAuthor: 'div.flex.flex-col.items-start',
    xwebTweetMarker: '[data-post-avatar], [id$="-author"], [role="group"], [data-engagement-action]',
    statusLink: 'a[href*="/status/"]',
    menu: '[role="menu"]',
  };
  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'hashtag',
    'grok', 'lists', 'bookmarks', 'communities', 'premium', 'jobs', 'live', 'chat',
    'money', 'articles', 'spaces', 'creators', 'pro', 'business', 'history', 'ads',
    'monetization', 'affiliates', 'subscriptions', 'following', 'followers', 'verified',
    'analytics', 'media', 'highlights', 'likes', 'creator-studio',
    'premium_sign_up', 'logout', 'login', 'signup', 'account', 'tos', 'privacy',
  ]);
  const OURS = '.xir-badge, .xir-chip, .xir-vel, .xir-views, .xir-sched, .xir-sched-compose, .xir-copy-item, .xir-ai-menu-item, .xir-toast, .xir-reload-toast';

  const alive = () => !!globalThis.chrome?.runtime?.id;

  const isOurs = (n) => n?.nodeType === 1 && Boolean(n.matches?.(OURS));
  const onlyOurs = (r) => {
    if (r?.target?.closest?.(OURS)) return true;
    if (r?.type === 'attributes') return false;
    return [...(r?.addedNodes || [])].every(isOurs) && [...(r?.removedNodes || [])].every(isOurs);
  };

  function isTweetArticle(article) {
    if (!article) return false;
    if (article.getAttribute?.('data-testid') === 'tweet') return true;
    if (article.parentElement?.closest?.(SEL.article)) return false;
    return [...(article.querySelectorAll?.(SEL.xwebTweetMarker) || [])]
      .some((el) => el.closest?.(SEL.article) === article);
  }

  /** 返回页面或子树内的顶层推文 <article>（同时兼容旧版 data-testid="tweet" 与新版 x-web DOM，合并去重）。 */
  function tweetsOf(root = document) {
    if (!root?.querySelectorAll) return [];
    const out = new Set(root.querySelectorAll(SEL.tweet));
    for (const art of root.querySelectorAll(SEL.article)) {
      if (isTweetArticle(art)) out.add(art);
    }
    return [...out];
  }

  /** 从任意子节点向上查找所属顶层推文 <article>（跳过嵌套引用帖 <article> 与非推文通知卡）。 */
  function closestTweet(el) {
    if (!el?.closest) return null;
    const legacy = el.closest(SEL.tweet);
    if (legacy) return legacy;
    let cur = el.closest(SEL.article);
    if (!cur) return null;
    while (cur.parentElement?.closest?.(SEL.article)) {
      cur = cur.parentElement.closest(SEL.article);
    }
    return isTweetArticle(cur) ? cur : null;
  }

  /** 读取节点自身文本，跳过 XYou 注入的 .xir-* 标签，防止徽章数字拼接到 @handle 末尾破坏正则匹配。 */
  function ownTextOf(el) {
    if (!el) return '';
    if (!el.querySelector?.(OURS)) return el.textContent || '';
    if (el.childNodes?.length) {
      let out = '';
      for (const n of el.childNodes) {
        if (n.nodeType === 3) out += n.nodeValue || '';
        else if (n.nodeType === 1 && !isOurs(n)) out += ownTextOf(n);
      }
      return out;
    }
    if (el.children?.length) {
      let out = '';
      for (const c of el.children) {
        if (!isOurs(c)) out += ownTextOf(c);
      }
      return out;
    }
    return '';
  }

  function handleOf(nameEl) {
    if (!nameEl) return null;
    if (nameEl.tagName === 'A' && ownTextOf(nameEl).trim()) {
      const m = nameEl.getAttribute?.('href')?.match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (m && !RESERVED.has(m[1].toLowerCase())) return m[1].toLowerCase();
    }
    for (const a of nameEl.querySelectorAll?.('a[href^="/"]') || []) {
      // 跳过无文本的图标/附属组织徽标链接（如 <a href="/anomalyco"><img alt="Anomaly"></a>）
      if (!ownTextOf(a).trim()) continue;
      const m = a.getAttribute?.('href')?.match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (m && !RESERVED.has(m[1].toLowerCase())) return m[1].toLowerCase();
    }
    const at = ownTextOf(nameEl).match(/@([A-Za-z0-9_]{1,15})\b/);
    if (at && !RESERVED.has(at[1].toLowerCase())) return at[1].toLowerCase();
    return null;
  }

  function findDetailAuthor(article) {
    const candidates = [...(article.querySelectorAll?.(SEL.xwebDetailAuthor) || [])].filter((el) => {
      const owner = el.closest?.(SEL.article);
      if (owner && owner !== article) return false;
      if (el.closest?.('form, [role="textbox"], [contenteditable]')) return false;
      if (el.querySelector?.('[id$="-text"], [role="group"], .x-avatar, [data-post-avatar]')) return false;
      const text = ownTextOf(el).trim();
      if (/^(?:回复|Replying to)\s*@/i.test(text)) return false;
      const h = handleOf(el);
      if (!h) return false;
      const hasProfileLink = [...(el.querySelectorAll?.('a[href^="/"]') || [])].some((a) => {
        if (!ownTextOf(a).trim()) return false;
        const m = a.getAttribute?.('href')?.match(/^\/([A-Za-z0-9_]{1,15})$/);
        return m && m[1].toLowerCase() === h;
      });
      return hasProfileLink && /@[A-Za-z0-9_]{1,15}\b/.test(text);
    });
    if (!candidates.length) return null;
    return candidates.find((el) => !candidates.some((other) => other !== el && el.contains?.(other)))
      || candidates[candidates.length - 1];
  }

  /** 查找 x-web 引用帖（嵌套 <article>）紧邻 .x-avatar 的无链接作者行（<div class="flex items-center gap-1 min-w-0">）。 */
  function findAvatarSiblingAuthor(article) {
    for (const av of article.querySelectorAll?.('.x-avatar') || []) {
      const owner = av.closest?.(SEL.article);
      if (owner && owner !== article) continue;
      if (av.closest?.('form, [role="textbox"], [contenteditable], [id$="-text"], [role="group"]')) continue;
      const sib = av.nextElementSibling;
      if (!sib || sib.tagName === 'A' || sib.querySelector?.('[id$="-text"], [role="group"], .x-avatar, [data-post-avatar]')) continue;
      const text = ownTextOf(sib).trim();
      if (!text || /^(?:回复|Replying to)\s*@/i.test(text)) continue;
      if (/@[A-Za-z0-9_]{1,15}\b/.test(text) && handleOf(sib)) return sib;
    }
    return null;
  }

  /** 返回推文主作者容器（旧版 User-Name / 新版 [id$="-author"] / 详情页主帖作者块 / 引用帖作者块 / 通知回复作者块）。 */
  function mainAuthorOf(article) {
    if (!article) return null;
    const legacy = article.querySelector?.(SEL.userName);
    if (legacy) return legacy;
    for (const el of article.querySelectorAll?.(SEL.xwebAuthor) || []) {
      const owner = el.closest?.(SEL.article);
      if (!owner || owner === article) return el;
    }
    const detailAuthor = findDetailAuthor(article);
    if (detailAuthor) return detailAuthor;
    const avatarSibling = findAvatarSiblingAuthor(article);
    if (avatarSibling) return avatarSibling;
    // 通知页回复项兜底：找头部非正文/非头像/非操作栏/非回复提示/非纯图标的个人主页链接容器，
    // 优先命中 @handle 链接而非昵称链接，避免在详情页/分行布局里短暂退化到昵称行导致标签上下跳动。
    let fallbackTarget = null;
    for (const a of article.querySelectorAll?.('a[href^="/"]') || []) {
      const owner = a.closest?.(SEL.article);
      if (owner && owner !== article) continue;
      if (a.querySelector?.('.x-avatar, [data-post-avatar]')) continue;
      if (a.closest?.('[data-post-avatar], .x-avatar, [id$="-text"], [role="group"], form, [role="textbox"], [contenteditable]')) continue;
      const linkText = ownTextOf(a).trim();
      if (!linkText) continue;
      const m = a.getAttribute?.('href')?.match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (!m || RESERVED.has(m[1].toLowerCase())) continue;
      const box = a.parentElement;
      const validBox = box && box !== article && !box.querySelector?.('[role="group"], .x-avatar, [data-post-avatar]');
      const textToCheck = ownTextOf(validBox ? box : a.parentElement);
      if (/^(?:回复|Replying to)\s*@/i.test(textToCheck.trim())) continue;
      const target = validBox ? box : a;
      if (/^@[A-Za-z0-9_]{1,15}\b/.test(linkText)) return target;
      if (!fallbackTarget) fallbackTarget = target;
    }
    return fallbackTarget;
  }

  /** 返回页面或子树内全部作者容器（主帖 + 引用帖，兼容旧版与新版 x-web DOM 并合并去重）。 */
  function authorsOf(root = document) {
    if (!root?.querySelectorAll) return [];
    const out = new Set(root.querySelectorAll(SEL.userName));
    for (const el of root.querySelectorAll(SEL.xwebAuthor)) out.add(el);
    const articles = root.tagName === 'ARTICLE' ? [root] : tweetsOf(root);
    for (const article of articles) {
      const main = mainAuthorOf(article);
      if (main) out.add(main);
      for (const nested of article.querySelectorAll?.(SEL.article) || []) {
        const qAuthor = nested.querySelector?.(SEL.userName) || nested.querySelector?.(SEL.xwebAuthor) || mainAuthorOf(nested);
        if (qAuthor) out.add(qAuthor);
      }
    }
    return [...out];
  }

  /** 计算名次/关系/AI 小标在作者容器内的安全挂载点（旧版保持 FeedSieve 兼容，新版时间线单行直挂、详情页两行主帖挂第一行昵称+蓝V 后与流速对齐，绝不钻进蓝标容器或 <a> 内）。 */
  function badgeHostOf(nameEl) {
    if (!nameEl) return null;
    const anchor = nameEl.tagName === 'A' ? nameEl : nameEl.closest?.('a');
    if (anchor) {
      return anchor.parentElement || nameEl.parentElement || nameEl;
    }
    if (nameEl.getAttribute?.('data-testid') === 'User-Name') {
      const last = nameEl.lastElementChild;
      if (last && last.tagName !== 'A' && !last.closest?.('a') && !isOurs(last)) return last;
      return nameEl;
    }
    if (nameEl.matches?.(SEL.xwebAuthor)) return nameEl;
    const children = [...(nameEl.children || [])].filter((c) => c.tagName !== 'A' && !c.closest?.('a') && !isOurs(c));
    const exactHandleRow = children.find((c) => /^@[A-Za-z0-9_]{1,15}\b/.test(ownTextOf(c).trim()));
    // 详情页两行焦点主帖（div.flex.flex-col.items-start）：挂到第一行昵称（蓝V 后），与右侧流速角标及操作按钮同一水平线
    if (nameEl.matches?.(SEL.xwebDetailAuthor) && exactHandleRow) {
      const nameRow = children.find((c) => c !== exactHandleRow && (ownTextOf(c).trim() || c.querySelector?.('a[href^="/"], img[alt]')));
      if (nameRow) return nameRow;
    }
    if (exactHandleRow) return exactHandleRow;
    const anyHandleRow = [...children].reverse().find((c) => /@[A-Za-z0-9_]{1,15}\b/.test(ownTextOf(c)));
    if (anyHandleRow) return anyHandleRow;
    return nameEl;
  }

  function hasOuterBodyMarker(cur, article) {
    for (const marker of cur.querySelectorAll?.('[role="group"], [data-engagement-action], [id$="-text"], [data-testid="tweetText"]') || []) {
      const owner = marker.closest?.(SEL.article);
      if (!owner || owner === article) return true;
    }
    return false;
  }

  /** 判断 el 是否位于引用帖内部：新版直接检测嵌套 <article> 及其同级/外包卡片覆盖节点（排除外层推文正文/操作栏容器防误判），旧版向上回溯一旦包含主作者节点立即早停。 */
  function isInsideQuote(el, article, mainAuthor = null) {
    if (!el || !article) return false;
    const closestArt = el.closest?.(SEL.article);
    if (closestArt && closestArt !== article && article.contains?.(closestArt)) return true;
    const main = mainAuthor || mainAuthorOf(article) || null;
    if (main && (el === main || main.contains?.(el))) return false;
    const hasNestedArticle = Boolean(article.querySelector?.(SEL.article));
    if (hasNestedArticle) {
      let cur = el.parentElement;
      while (cur && cur !== article) {
        if (main && (cur === main || cur.contains?.(main))) return false;
        if (hasOuterBodyMarker(cur, article)) return false;
        if (cur.querySelector?.(SEL.article)) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    const isLegacyMain = main?.getAttribute?.('data-testid') === 'User-Name';
    let cur = el.parentElement;
    while (cur && cur !== article) {
      if (main && (cur === main || cur.contains?.(main))) return false;
      const hit = isLegacyMain
        ? cur.querySelector?.(SEL.userName)
        : (cur.querySelector?.(SEL.userName) || cur.querySelector?.(SEL.xwebAuthor));
      if (hit && hit !== main) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function directTweetIdOf(article, main) {
    const links = [...(article.querySelectorAll?.(SEL.statusLink) || [])].filter(
      (a) => !isInsideQuote(a, article, main) && !a.closest?.('[data-testid="tweetText"], [id$="-text"]'),
    );
    const xwebTime = links.find((a) => String(a.getAttribute?.('id') || '').endsWith('-time'));
    const timeLink = xwebTime || links.find((a) => a.querySelector?.('time'));
    const timeHit = timeLink?.getAttribute?.('href')?.match(/\/status\/(\d+)/)?.[1];
    if (timeHit) return timeHit;

    const exactLinks = links.filter((a) => /^\/[^/]+\/status\/(\d+)$/.test(a.getAttribute?.('href') || ''));
    const exactLink = exactLinks.find((a) => ownTextOf(a).trim()) || exactLinks[0];
    const exactHit = exactLink?.getAttribute?.('href')?.match(/\/status\/(\d+)/)?.[1];
    if (exactHit) return exactHit;

    const wrapHref = article.closest?.('[data-href]')?.getAttribute?.('data-href')
      || article.parentElement?.getAttribute?.('data-href')
      || '';
    const wrapHit = wrapHref.match(/\/status\/(\d+)/)?.[1];
    if (wrapHit) return wrapHit;

    const firstHit = links[0]?.getAttribute?.('href')?.match(/\/status\/(\d+)/)?.[1];
    if (firstHit) return firstHit;

    return null;
  }

  function tweetIdOf(article, mainAuthor = null) {
    if (!article) return null;
    const main = mainAuthor || mainAuthorOf(article) || null;
    const direct = directTweetIdOf(article, main);
    if (direct) return direct;

    const pathId = (globalThis.location?.pathname || '').match(/\/status\/(\d+)/)?.[1];
    if (!pathId) return null;

    const hasFocalAnalytics = [...(article.querySelectorAll?.('a[href*="/analytics"]') || [])]
      .some((a) => !isInsideQuote(a, article, main));
    const hasDetailAuthor = Boolean(findDetailAuthor(article));
    if (!hasFocalAnalytics && !hasDetailAuthor) return null;

    const otherHasPathId = tweetsOf(document).some((other) => other !== article && directTweetIdOf(other, null) === pathId);
    if (otherHasPathId) return null;

    return pathId;
  }

  function parseOpaqueRgb(bg) {
    const m = String(bg || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;
    if (m[4] !== undefined && Number(m[4]) === 0) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function isDarkPage() {
    try {
      const rgb = parseOpaqueRgb(globalThis.getComputedStyle?.(document.body)?.backgroundColor)
        || parseOpaqueRgb(globalThis.getComputedStyle?.(document.documentElement)?.backgroundColor);
      if (!rgb) return false;
      return (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) < 128_000;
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
    const target = (document.activeElement?.dispatchEvent && (!document.contains || document.contains(document.activeElement)))
      ? document.activeElement
      : (document.dispatchEvent ? document : document.activeElement);
    target?.dispatchEvent?.(esc);
  }

  /** 安全设置克隆菜单项的文本：x-web (data-slot="xds-menu-item") 文本在 div.flex-1（span 包着 <svg>），旧版在末尾 span。 */
  function setMenuItemText(item, text) {
    if (!item) return;
    if (item.getAttribute?.('data-slot') === 'xds-menu-item') {
      const labelDiv = item.querySelector?.('div.flex-1')
        || [...(item.querySelectorAll?.('div') || [])].find((d) => !d.querySelector?.('svg'));
      if (labelDiv) {
        labelDiv.textContent = text;
        return;
      }
    }
    const spans = [...(item.querySelectorAll?.('span') || [])].filter((s) => !s.querySelector?.('svg'));
    if (spans.length) {
      spans[spans.length - 1].textContent = text;
      return;
    }
    const textDiv = item.querySelector?.('div.flex-1')
      || [...(item.querySelectorAll?.('div') || [])].find((d) => !d.querySelector?.('svg'));
    if (textDiv) {
      textDiv.textContent = text;
      return;
    }
    item.textContent = text;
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
    tweetsOf,
    closestTweet,
    mainAuthorOf,
    authorsOf,
    badgeHostOf,
    isInsideQuote,
    ownTextOf,
    handleOf,
    tweetIdOf,
    isDarkPage,
    showToast,
    closeMenu,
    setMenuItemText,
    watchDom,
    unwatchDom,
    disconnectAll,
    scheduleFlush,
    onSnap,
    getSnap: () => currentSnap,
  };
})();
if (typeof globalThis !== 'undefined') globalThis.XIRPage = XIRPage;
