// 内容脚本：推文浏览量恢复显示（纯旁听、零主动请求、受设置页独立开关控制）。
// - 复用 rel.js 旁听到的 views.count，在推文底部操作栏（点赞右侧）按 X 原生柱状图图标与数字样式还原展示；
// - 原生已显示浏览量（如 /analytics 入口）的推文自动跳过防重复；关闭开关立刻 disconnect() 并清理 DOM。
/* global XIRRel, XIRPage */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    group: '[role="group"]',
    like: '[data-testid="like"], [data-testid="unlike"], [data-engagement-action="like"]',
    likeIcon: 'use[href="#icon-heart"], use[href="#icon-heart-fill"]',
    reply: '[data-testid="reply"], [data-engagement-action="reply"]',
    replyIcon: 'use[href="#icon-reply"]',
    bookmark: '[data-testid="bookmark"], [data-testid="removeBookmark"], [data-engagement-action="bookmark"]',
    bookmarkIcon: 'use[href="#icon-bookmark"], use[href="#icon-bookmark-fill"]',
    nativeAnalytics: 'a[href*="/analytics"]',
  };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VIEWS_ICON_D = 'M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z';

  const alive = () => !!globalThis.chrome?.runtime?.id;

  let account = null;
  let enabled = false;
  let viewsFormat = 'zh';

  const isActive = () => alive() && enabled && !!account && XIRRel.session?.()?.account === account;

  // ---------- 纯格式化 ----------

  function fmtTenths(n, unitDivisor) {
    const tenths = Math.round(n / (unitDivisor / 10));
    return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
  }

  /**
   * 按 X 官方中/英文习惯格式化浏览量：
   * - 中文版（'zh'，默认）：< 10,000 显示千分位整数（2,377），过万显示「万」（1万、1.7万、125万），过亿显示「亿」（1.2亿）；
   * - 英文版（'en'）：< 10,000 显示千分位整数（2,377），10K–999K 显示「K」（10K、17.4K、125K），百万起显示「M」（1.2M）。
   * @param {number|null|undefined} rawViews
   * @param {'zh'|'en'} [format]
   * @returns {{ label: string, title: string } | null}
   */
  function formatViews(rawViews, format = 'zh') {
    if (rawViews == null || rawViews === '') return null;
    const views = Number(rawViews);
    if (!Number.isFinite(views) || views < 0) return null;
    const n = Math.floor(views);
    const exact = n.toLocaleString('en-US');
    const en = format === 'en';
    let label;
    if (!en) {
      if (n >= 100_000_000) {
        label = `${n >= 1_000_000_000 ? Math.round(n / 100_000_000) : fmtTenths(n, 100_000_000)}亿`;
      } else if (n >= 10_000) {
        const wan10 = Math.round(n / 1_000);
        if (wan10 >= 100_000) label = '1亿';
        else if (n >= 1_000_000) label = `${Math.round(n / 10_000)}万`;
        else label = `${wan10 % 10 === 0 ? wan10 / 10 : (wan10 / 10).toFixed(1)}万`;
      } else {
        label = exact;
      }
    } else if (n >= 1_000_000) {
      label = `${fmtTenths(n, 1_000_000)}M`;
    } else if (n >= 10_000) {
      if (n >= 100_000) {
        const k = Math.round(n / 1_000);
        label = k >= 1_000 ? '1M' : `${k}K`;
      } else {
        label = `${fmtTenths(n, 1_000)}K`;
      }
    } else {
      label = exact;
    }
    const title = en ? `${exact} views` : `${exact} 次查看`;
    return { label, title };
  }

  // ---------- DOM 定位与渲染 ----------

  const isInsideQuote = (el, article, mainAuthor) => XIRPage.isInsideQuote(el, article, mainAuthor);
  const tweetIdOf = (article, mainAuthor) => XIRPage.tweetIdOf(article, mainAuthor);

  function parseOpaqueRgb(bg) {
    const m = String(bg || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;
    if (m[4] !== undefined && Number(m[4]) === 0) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  /** 识别 X 三种主题：浅色 light / 暗蓝 dim / 纯黑 dark，精确对齐原生按钮文字色。 */
  function pageTheme() {
    try {
      const rgb = parseOpaqueRgb(globalThis.getComputedStyle?.(document.body)?.backgroundColor)
        || parseOpaqueRgb(globalThis.getComputedStyle?.(document.documentElement)?.backgroundColor);
      if (!rgb) return 'light';
      const [r, g, b] = rgb;
      if (r * 299 + g * 587 + b * 114 >= 128_000) return 'light';
      return b >= 28 && b > r + 10 ? 'dim' : 'dark';
    } catch {
      return 'light';
    }
  }

  function directChildOf(node, parent) {
    let cur = node;
    while (cur && cur.parentElement && cur.parentElement !== parent) cur = cur.parentElement;
    return cur && cur.parentElement === parent ? cur : null;
  }

  function hasNativeViews(article, group, nameEl) {
    if (article?.querySelectorAll) {
      for (const a of article.querySelectorAll(SEL.nativeAnalytics)) {
        if (!a.closest?.('.xir-views') && !isInsideQuote(a, article, nameEl)) return true;
      }
    }
    if (group?.querySelectorAll) {
      if (group.querySelector?.('[data-engagement-action="views"]')) return true;
      for (const path of group.querySelectorAll('svg path')) {
        if (path.closest?.('.xir-views')) continue;
        if (path.getAttribute?.('d')?.startsWith('M8.75 21V3h2v18h-2z')) return true;
      }
    }
    return false;
  }

  function findActionEl(group, primarySel, iconSel) {
    const direct = group.querySelector?.(primarySel);
    if (direct) return direct;
    const icon = group.querySelector?.(iconSel);
    return icon?.closest?.('button, a, [role="button"]') || icon || null;
  }

  /** 找到推文底部操作栏（点赞所在 [role="group"]，或 x-web 0 互动时无 role="group" 的操作栏容器）及应插入的位置（点赞槽位之后、收藏/分享之前）。 */
  function findActionMount(article, nameEl) {
    const groups = article.querySelectorAll ? [...article.querySelectorAll(SEL.group)] : [];
    let group = groups.find((g) => !isInsideQuote(g, article, nameEl) && (findActionEl(g, SEL.like, SEL.likeIcon) || findActionEl(g, SEL.reply, SEL.replyIcon))) || null;
    if (!group && article.querySelectorAll) {
      const likes = [...article.querySelectorAll(SEL.like), ...article.querySelectorAll(SEL.likeIcon)];
      const likeHit = likes.find((el) => !isInsideQuote(el, article, nameEl));
      const replies = !likeHit ? [...article.querySelectorAll(SEL.reply), ...article.querySelectorAll(SEL.replyIcon)] : [];
      const anchor = likeHit || replies.find((el) => !isInsideQuote(el, article, nameEl)) || null;
      if (anchor) {
        let cur = anchor.parentElement;
        while (cur && cur !== article) {
          if (!isInsideQuote(cur, article, nameEl) && findActionEl(cur, SEL.like, SEL.likeIcon) && findActionEl(cur, SEL.reply, SEL.replyIcon)) {
            group = cur;
            break;
          }
          cur = cur.parentElement;
        }
      }
    }
    if (!group) return null;
    if (hasNativeViews(article, group, nameEl)) return { skip: true, group };
    const likeEl = findActionEl(group, SEL.like, SEL.likeIcon);
    const likeSlot = likeEl ? directChildOf(likeEl, group) : null;
    if (likeSlot) return { group, before: likeSlot.nextElementSibling || null };
    const bmEl = findActionEl(group, SEL.bookmark, SEL.bookmarkIcon);
    const bmSlot = bmEl ? directChildOf(bmEl, group) : null;
    if (bmSlot) return { group, before: bmSlot };
    return { group, before: null };
  }

  function makeViewsNode() {
    const wrap = document.createElement('div');
    wrap.className = 'xir-views';

    const inner = document.createElement('span');
    inner.className = 'xir-views-inner';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'xir-views-icon';

    const halo = document.createElement('span');
    halo.className = 'xir-views-halo';
    halo.setAttribute('aria-hidden', 'true');

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', VIEWS_ICON_D);
    svg.appendChild(path);

    iconWrap.append(halo, svg);

    const numEl = document.createElement('span');
    numEl.className = 'xir-views-num';

    const tipEl = document.createElement('span');
    tipEl.className = 'xir-views-tip';
    tipEl.setAttribute('role', 'tooltip');

    inner.append(iconWrap, numEl, tipEl);
    wrap.appendChild(inner);
    return wrap;
  }

  function scanPage() {
    if (!document.body) return;
    if (!isActive()) {
      cleanupDom();
      return;
    }
    const theme = pageTheme();
    const focalId = (globalThis.location?.pathname || '').match(/\/status\/(\d+)/)?.[1] || null;
    const plans = [];
    const missingIds = [];
    for (const article of XIRPage.tweetsOf(document)) {
      const nameEl = XIRPage.mainAuthorOf(article);
      if (!nameEl) continue;
      const existing = article.querySelectorAll
        ? [...article.querySelectorAll('.xir-views')].find((el) => !isInsideQuote(el, article, nameEl))
        : null;
      const tid = tweetIdOf(article, nameEl);
      // 帖子详情页的焦点主帖已在官方时间行自带「XXX 查看」，绝不在底部操作栏重复添加
      if (focalId && tid === focalId) {
        if (existing) plans.push({ remove: existing });
        continue;
      }
      const metric = tid ? XIRRel.tweetMetric?.(tid) : null;
      const formatted = metric && metric.views != null ? formatViews(metric.views, viewsFormat) : null;
      if (!formatted) {
        if (tid) missingIds.push(tid);
        if (existing) plans.push({ remove: existing });
        continue;
      }
      if (existing?.parentElement) {
        if (hasNativeViews(article, existing.parentElement, nameEl)) {
          plans.push({ remove: existing });
        } else {
          plans.push({ node: existing, formatted, mount: null, theme });
        }
        continue;
      }
      const mount = findActionMount(article, nameEl);
      if (!mount || mount.skip) {
        if (existing) plans.push({ remove: existing });
        continue;
      }
      plans.push({ node: existing || null, formatted, mount, theme });
    }
    for (const p of plans) {
      if (p.remove) {
        p.remove.remove();
        continue;
      }
      let node = p.node;
      if (!node) node = makeViewsNode();
      if (p.mount) {
        const { group, before } = p.mount;
        if (before && before.parentElement === group) {
          if (node.parentElement !== group || node.nextElementSibling !== before) group.insertBefore(node, before);
        } else if (node.parentElement !== group) {
          group.appendChild(node);
        }
      }
      const numEl = node.querySelector?.('.xir-views-num') || node;
      if (numEl.textContent !== p.formatted.label) numEl.textContent = p.formatted.label;
      const tipEl = node.querySelector?.('.xir-views-tip');
      if (tipEl && tipEl.textContent !== p.formatted.title) tipEl.textContent = p.formatted.title;
      if (node.getAttribute('aria-label') !== p.formatted.title) node.setAttribute('aria-label', p.formatted.title);
      if (node.dataset.xirTheme !== p.theme) node.dataset.xirTheme = p.theme;
    }
    if (missingIds.length) XIRRel.requestHydrate?.(missingIds);
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-views')) el.remove();
  }

  function syncObserver() {
    if (isActive() && document.body) {
      XIRPage.watchDom('views', scanPage);
    } else {
      XIRPage.unwatchDom('views');
    }
  }

  function applySnap(snap, sess) {
    account = sess?.account || null;
    enabled = Boolean(account && snap?.show?.views === true);
    viewsFormat = snap?.show?.viewsFormat === 'en' ? 'en' : 'zh';
    syncObserver();
    if (isActive() && document.body) {
      XIRPage.scheduleFlush();
    } else {
      cleanupDom();
    }
  }

  XIRPage.onSnap(applySnap);
  XIRRel.onDataChange?.(() => {
    if (isActive()) XIRPage.scheduleFlush();
  });

  globalThis.XIRViews = { formatViews, scanPage, cleanupDom };
})();
