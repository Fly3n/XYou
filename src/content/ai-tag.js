// 内容脚本：手动 AI 账号标记与可选隐藏（纯本地、零请求、受设置页独立开关与账号启用状态控制）。
// - 点击任意推文右上角原生「···」更多菜单时，短窗口注入「标记为 AI / 取消 AI 标记」；
// - 已标 AI 账号在用户名旁展示醒目 AI 小标，并可按开关在通知列表或帖子评论区隐藏其条目（纯 CSS，不删除 React 节点）。
/* global XIRRel, XIRPage */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    profileUserName: '[data-testid="UserName"]',
    statusLink: 'a[href*="/status/"]',
    caret: 'button[data-testid="caret"]',
    xwebCaret: 'button[data-slot="xds-menu-trigger"]',
    xwebCaretIcon: 'use[href="#icon-more-dots-hor"], svg[data-icon="icon-more-dots-hor"]',
    dropdown: '[data-testid="Dropdown"]',
    menu: '[role="menu"]',
    menuItem: '[role="menuitem"]',
  };
  const MENU_PENDING_TTL_MS = 2_000;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const AI_ICON_PATH = 'M12 2a2 2 0 0 1 2 2v1h3.5A2.5 2.5 0 0 1 20 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-9A2.5 2.5 0 0 1 6.5 5H10V4a2 2 0 0 1 2-2zm-5.5 5a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h11a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5h-11zM9.25 10.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zm5.5 0a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zM8.5 15h7v1.5h-7V15z';

  const alive = () => !!globalThis.chrome?.runtime?.id;

  let currentSession = null;
  let account = null;
  let show = { aiTag: false, aiHideHome: false, aiHideNotifications: false, aiHideReplies: false };
  let aiIds = new Set();
  let aiHandles = new Map(); // 小写 handle -> userId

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

  const handleOf = (nameEl) => XIRPage.handleOf(nameEl);
  const tweetIdOf = (article, mainAuthor) => XIRPage.tweetIdOf(article, mainAuthor);
  const showToast = (message, isError = false) => XIRPage.showToast(message, isError);
  const closeMenu = (dropdown) => XIRPage.closeMenu(dropdown);

  function resolveUser(nameEl, article = null, precomputedTid = undefined) {
    const handle = handleOf(nameEl);
    const tid = precomputedTid !== undefined
      ? precomputedTid
      : (article && XIRPage.mainAuthorOf(article) === nameEl ? tweetIdOf(article, nameEl) : null);
    const tweetUid = tid ? XIRRel.tweets?.get(tid)?.uid || null : null;
    const prof = (tweetUid && XIRRel.userById?.(tweetUid)) || (handle && XIRRel.userByHandle?.(handle)) || null;
    const userId = tweetUid || prof?.id || (handle && aiHandles.get(handle)) || null;
    const rawHandle = prof?.rawHandle || handle || '';
    const name = prof?.name || rawHandle || '';
    return { userId, handle: handle || prof?.handle || '', rawHandle, name };
  }

  function isOwnUser(info) {
    if (!info) return false;
    const myId = XIRRel.sessionUserId?.() || currentSession?.userId || null;
    if (info.userId && myId && info.userId === myId) return true;
    const myHandle = (currentSession?.handle || '').toLowerCase();
    const infoHandle = (info.handle || '').toLowerCase();
    if (infoHandle && myHandle && infoHandle === myHandle) return true;
    return false;
  }

  function isTaggedUser(info) {
    if (!info || isOwnUser(info)) return false;
    if (info.userId) return aiIds.has(info.userId);
    if (info.handle && aiHandles.has(info.handle)) return true;
    return false;
  }

  // ---------- 用户名旁 AI 小标 & 通知/评论区隐藏 ----------

  function markNameEl(nameEl, article, precomputedTid = undefined) {
    const info = resolveUser(nameEl, article, precomputedTid);
    const tagged = isActive() && isTaggedUser(info);
    const host = XIRPage.badgeHostOf(nameEl) || nameEl;
    let chip = host.querySelector?.(':scope > .xir-ai-chip') || nameEl.querySelector('.xir-ai-chip');
    if (!tagged) {
      chip?.remove();
      return false;
    }
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'xir-chip xir-ai-chip';
      chip.dataset.xirK = 'ai';
      chip.textContent = '🤖';
      chip.title = '已手动标记为 AI 账号';
    }
    if (chip.parentElement !== host) host.appendChild(chip);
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

  const PROFILE_PATH_RE = /^\/([A-Za-z0-9_]{1,15})(?:\/(with_replies|highlights|articles|media|likes|followers|following|verified_followers|affiliates|subs))?\/?$/i;

  /** 定位个人主页顶部资料卡（旧版 [data-testid="UserName"] / 新版 x-web <main> h1 + @handle 行）。 */
  function findProfileHeader() {
    const legacy = document.querySelector?.(SEL.profileUserName);
    if (legacy) return { container: legacy, host: legacy.lastElementChild || legacy };
    const main = document.querySelector?.('main') || document.body;
    if (!main?.querySelectorAll) return null;
    for (const h1 of main.querySelectorAll('h1')) {
      if (h1.querySelector?.('a[href="/home"]') || h1.closest?.('nav, header, article')) continue;
      let cur = h1.parentElement;
      for (let depth = 0; cur && depth < 3; depth++, cur = cur.parentElement) {
        if (cur.tagName === 'MAIN' || cur.tagName === 'BODY') break;
        if (/@[A-Za-z0-9_]{1,15}\b/.test(XIRPage.ownTextOf(cur))) {
          const children = [...(cur.children || [])];
          const handleRow = children.find((c) => !c.contains?.(h1) && !XIRPage.isOurs(c) && /@[A-Za-z0-9_]{1,15}\b/.test(XIRPage.ownTextOf(c)));
          return { container: cur, host: handleRow || cur.lastElementChild || cur };
        }
      }
    }
    return null;
  }

  /** 个人主页顶部资料卡解析 handle 并补标 AI 小标（严格限定在个人主页路径下），返回合法挂载点供孤儿清理白名单使用。 */
  function markProfileHeader() {
    const pathMatch = (location.pathname || '').match(PROFILE_PATH_RE);
    if (!pathMatch) return null;
    const pathHandle = pathMatch[1].toLowerCase();
    if (XIRPage.RESERVED.has(pathHandle)) return null;
    const found = findProfileHeader();
    if (!found) return null;
    const { container: profileEl, host } = found;
    let handle = pathHandle;
    if (!handle) {
      const atMatch = (profileEl.textContent || '').match(/@([A-Za-z0-9_]{1,15})\b/);
      if (atMatch && !XIRPage.RESERVED.has(atMatch[1].toLowerCase())) handle = atMatch[1].toLowerCase();
    }
    const prof = handle ? XIRRel.userByHandle?.(handle) : null;
    const userId = prof?.id || (handle && aiHandles.get(handle)) || null;
    const tagged = isActive() && isTaggedUser({ userId, handle: handle || '' });
    let chip = profileEl.querySelector?.('.xir-ai-chip');
    if (!tagged) {
      chip?.remove();
      return null;
    }
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'xir-chip xir-ai-chip';
      chip.dataset.xirK = 'ai';
      chip.textContent = '🤖';
      chip.title = '已手动标记为 AI 账号';
    }
    if (chip.parentElement !== host) host.appendChild(chip);
    return host;
  }

  function scanPage() {
    if (!document.body) return;
    if (!isActive()) {
      cleanupDom();
      return;
    }
    const ctx = shouldHideContext();
    const hiddenSet = new Set();
    const validAiHosts = new Set();
    for (const article of XIRPage.tweetsOf(document)) {
      const mainName = XIRPage.mainAuthorOf(article);
      const tid = mainName ? tweetIdOf(article, mainName) : null;
      const mainTagged = mainName ? markNameEl(mainName, article, tid) : false;
      if (mainTagged && mainName) validAiHosts.add(XIRPage.badgeHostOf(mainName) || mainName);
      for (const nameEl of XIRPage.authorsOf(article)) {
        if (nameEl !== mainName && markNameEl(nameEl, article, null)) {
          validAiHosts.add(XIRPage.badgeHostOf(nameEl) || nameEl);
        }
      }
      const isMainPost = !!(ctx.mainStatusId && tid === ctx.mainStatusId);
      const hideThis = ctx.hide && mainTagged && !isMainPost;
      const hideTarget = article.closest?.('div[role="article"]') || article;
      if (hideThis) hiddenSet.add(hideTarget);
      hideTarget.classList.toggle('xir-ai-hidden', hideThis);
    }
    for (const el of document.querySelectorAll('.xir-ai-hidden')) {
      if (!hiddenSet.has(el)) el.classList.remove('xir-ai-hidden');
    }
    // 通知列表非 article 卡片或其他位置的作者容器也补标 AI
    for (const nameEl of XIRPage.authorsOf(document)) {
      if (XIRPage.closestTweet(nameEl)) continue;
      if (markNameEl(nameEl, null)) validAiHosts.add(XIRPage.badgeHostOf(nameEl) || nameEl);
    }
    // 个人主页顶部资料卡名字旁补标 AI
    const profileHost = markProfileHeader();
    if (profileHost) validAiHosts.add(profileHost);
    // 清理 DOM 局部切换残留的孤儿 AI 小标
    for (const stale of document.querySelectorAll('.xir-ai-chip')) {
      if (!validAiHosts.has(stale.parentElement)) stale.remove();
    }
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-ai-chip')) el.remove();
    for (const el of document.querySelectorAll('.xir-ai-hidden')) el.classList.remove('xir-ai-hidden');
  }

  // ---------- 原生「···」更多菜单注入「标记为 AI / 取消 AI 标记」 ----------

  function buildAiMenuItem(anchor, target, dropdown) {
    const tagged = isTaggedUser(target);
    const item = anchor.cloneNode(true);
    item.classList.add('xir-ai-menu-item');
    item.removeAttribute('data-testid');
    item.removeAttribute('id');
    item.removeAttribute('data-highlighted');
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
    XIRPage.setMenuItemText(item, label);

    const run = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      let latest = resolveUser(target.nameEl, target.article, target.tid);
      if (!latest.userId && !target.userId && target.tid) {
        XIRRel.requestHydrate?.([target.tid], { force: true });
        latest = resolveUser(target.nameEl, target.article, target.tid);
      }
      const uid = latest.userId || target.userId;
      const handle = latest.rawHandle || target.rawHandle || latest.handle || target.handle;
      const name = latest.name || target.name || handle;
      closeMenu(dropdown);
      if (!uid) {
        showToast('暂未获取到该账号 ID，请切换标签或滚动加载后重试', true);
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
      if (dropdown.hasAttribute?.('data-share-menu')) continue;
      const items = [...dropdown.querySelectorAll(SEL.menuItem)];
      if (!items.length) continue;
      // 跳过分享菜单（含「复制链接」），避免与 share-copy 混在一起
      const looksLikeShare = items.some((it) => /复制链接|copy link/i.test(it.textContent || ''));
      if (looksLikeShare) continue;
      const anchor = items[0];
      const item = buildAiMenuItem(anchor, pendingCaret, dropdown);
      anchor.insertAdjacentElement('beforebegin', item);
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

  function findCaretButton(target) {
    const legacy = target?.closest?.(SEL.caret);
    if (legacy) return legacy;
    const trigger = target?.closest?.(SEL.xwebCaret);
    if (trigger?.querySelector?.(SEL.xwebCaretIcon)) return trigger;
    const btn = target?.closest?.('button, [role="button"]');
    if (btn?.querySelector?.(SEL.xwebCaretIcon)) return btn;
    return null;
  }

  function armCaretMenu(target) {
    const caret = findCaretButton(target);
    const article = caret ? XIRPage.closestTweet(caret) : null;
    if (!caret || !article) {
      if (pendingCaret && !target?.closest?.(`${SEL.dropdown}, ${SEL.menu}`)) stopMenuWatch();
      return;
    }
    const nameEl = XIRPage.mainAuthorOf(article);
    const tid = nameEl ? tweetIdOf(article, nameEl) : null;
    let info = resolveUser(nameEl, article, tid);
    // x-web SSR 首屏无客户端 fetch 时，点开 ··· 菜单即强制按需水合该推文作者 ID 并重算，保证菜单文案与「标记为 AI」均不缺 userId
    if (!info.userId && tid) {
      XIRRel.requestHydrate?.([tid], { force: true });
      info = resolveUser(nameEl, article, tid);
    }
    if (isOwnUser(info) || (!info.userId && !info.handle)) {
      stopMenuWatch();
      return;
    }
    pendingCaret = { ...info, tid, article, nameEl, at: Date.now() };
    clearTimeout(menuWatchTimer);
    menuWatchTimer = setTimeout(stopMenuWatch, MENU_PENDING_TTL_MS);
    if (document.body) menuObserver.observe(document.body, { childList: true, subtree: true });
    scheduleMenuInject();
  }

  document.addEventListener('click', (e) => {
    if (!isActive()) return;
    armCaretMenu(e.target);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!isActive() || (e.key !== 'Enter' && e.key !== ' ')) return;
    const caret = findCaretButton(e.target);
    if (caret) armCaretMenu(caret);
  }, true);

  // ---------- 快照与会话生命周期 ----------

  function syncDomObserver() {
    if (isActive() && document.body && (aiIds.size > 0 || aiHandles.size > 0)) {
      XIRPage.watchDom('ai-tag', scanPage);
    } else {
      XIRPage.unwatchDom('ai-tag');
    }
  }

  function applySnap(snap, sess) {
    currentSession = sess || null;
    account = sess?.account || null;
    if (!sess || !alive()) stopMenuWatch();
    show = {
      aiTag: snap?.show?.aiTag === true,
      aiHideHome: snap?.show?.aiHideHome === true,
      aiHideNotifications: snap?.show?.aiHideNotifications === true,
      aiHideReplies: snap?.show?.aiHideReplies === true,
    };
    aiIds = new Set(Array.isArray(snap?.aiTags?.ids) ? snap.aiTags.ids : []);
    aiHandles = new Map(Object.entries(snap?.aiTags?.handles || {}));
    syncDomObserver();
    if (isActive() && document.body && (aiIds.size > 0 || aiHandles.size > 0)) {
      XIRPage.scheduleFlush();
    } else {
      if (!isActive()) stopMenuWatch();
      cleanupDom();
    }
  }

  XIRPage.onSnap(applySnap);
  XIRRel.onDataChange?.(() => {
    if (isActive() && (aiIds.size > 0 || aiHandles.size > 0)) XIRPage.scheduleFlush();
  });

  globalThis.__XIRAiTagTest = { scanPage, injectAiMenuItem, cleanupDom };
})();
