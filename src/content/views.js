// 内容脚本：推文浏览量恢复显示（纯旁听、零主动请求、受设置页独立开关控制）。
// - 复用 rel.js 旁听到的 views.count，在推文底部操作栏（点赞右侧）按 X 原生柱状图图标与数字样式还原展示；
// - 原生已显示浏览量（如 /analytics 入口）的推文自动跳过防重复；关闭开关立刻 disconnect() 并清理 DOM。
/* global XIRRel, XIRPage */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    group: '[role="group"]',
    like: '[data-testid="like"], [data-testid="unlike"]',
    reply: '[data-testid="reply"]',
    bookmark: '[data-testid="bookmark"], [data-testid="removeBookmark"]',
    nativeAnalytics: 'a[href*="/analytics"]',
  };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VIEWS_ICON_D = 'M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z';

  const alive = () => !!globalThis.chrome?.runtime?.id;

  let account = null;
  let enabled = false;

  const isActive = () => alive() && enabled && !!account && XIRRel.session?.()?.account === account;

  // ---------- 纯格式化 ----------

  function trimFixed1(n) {
    const s = n.toFixed(1);
    return s.endsWith('.0') ? s.slice(0, -2) : s;
  }

  function isZhLang(lang) {
    return typeof lang === 'string' && lang.toLowerCase().startsWith('zh');
  }

  /**
   * 统一按 X 经典规则格式化浏览量：<10,000 显示千分位整数（如 7,899），过万四舍五入取整显示 K（如 10K、12K、126K），百万起保留 1 位小数显示 M（如 1.2M）。
   * @param {number|null|undefined} rawViews
   * @param {string} [lang]
   * @returns {{ label: string, title: string } | null}
   */
  function formatViews(rawViews, lang = globalThis.document?.documentElement?.lang || 'zh-CN') {
    if (rawViews == null || rawViews === '') return null;
    const views = Number(rawViews);
    if (!Number.isFinite(views) || views < 0) return null;
    const n = Math.floor(views);
    const exact = n.toLocaleString('en-US');
    const zh = isZhLang(lang);
    let label;
    if (n >= 1_000_000) {
      const m10 = Math.round(n / 100_000);
      label = `${m10 % 10 === 0 ? m10 / 10 : (m10 / 10).toFixed(1)}M`;
    } else if (n >= 10_000) {
      const k = Math.round(n / 1_000);
      label = k >= 1_000 ? '1M' : `${k}K`;
    } else {
      label = exact;
    }
    const title = zh ? `${exact} 次查看` : `${exact} views`;
    return { label, title };
  }

  // ---------- DOM 定位与渲染 ----------

  const isInsideQuote = (el, article, mainAuthor) => XIRPage.isInsideQuote(el, article, mainAuthor);
  const tweetIdOf = (article, mainAuthor) => XIRPage.tweetIdOf(article, mainAuthor);
  const isDarkPage = () => XIRPage.isDarkPage();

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
      for (const path of group.querySelectorAll('svg path')) {
        if (path.closest?.('.xir-views')) continue;
        if (path.getAttribute?.('d')?.startsWith('M8.75 21V3h2v18h-2z')) return true;
      }
    }
    return false;
  }

  /** 找到推文底部操作栏（点赞所在 [role="group"]）及应插入的位置（点赞槽位之后、收藏/分享之前）。 */
  function findActionMount(article, nameEl) {
    const groups = article.querySelectorAll ? [...article.querySelectorAll(SEL.group)] : [];
    const group = groups.find((g) => !isInsideQuote(g, article, nameEl) && (g.querySelector?.(SEL.like) || g.querySelector?.(SEL.reply)));
    if (!group) return null;
    if (hasNativeViews(article, group, nameEl)) return { skip: true, group };
    const likeEl = group.querySelector?.(SEL.like);
    const likeSlot = likeEl ? directChildOf(likeEl, group) : null;
    if (likeSlot) return { group, before: likeSlot.nextElementSibling || null };
    const bmEl = group.querySelector?.(SEL.bookmark);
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
    const theme = isDarkPage() ? 'dark' : 'light';
    const lang = document.documentElement?.lang || 'zh-CN';
    const focalId = (globalThis.location?.pathname || '').match(/\/status\/(\d+)/)?.[1] || null;
    const plans = [];
    for (const article of document.querySelectorAll(SEL.tweet)) {
      const nameEl = article.querySelector(SEL.userName);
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
      const formatted = metric && metric.views != null ? formatViews(metric.views, lang) : null;
      if (!formatted) {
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
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-views')) el.remove();
  }

  function syncObserver() {
    if (isActive() && document.body && document.visibilityState !== 'hidden') {
      XIRPage.watchDom('views', scanPage);
    } else {
      XIRPage.unwatchDom('views');
    }
  }

  function applySnap(snap, sess) {
    account = sess?.account || null;
    enabled = Boolean(account && snap?.show?.views === true);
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
