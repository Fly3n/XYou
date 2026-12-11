// 内容脚本：推文流速角标（纯旁听、零主动请求、受设置页独立开关控制）。
// - 流速：views / max(ageHours, 0.25)，15 分钟平滑防止刚发帖虚高，仅展示 72 小时活跃窗内且浏览 >= 100 的非回复主帖；
// - 关闭开关立刻 disconnect() 并清理角标，零空转。
/* global XIRRel */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    caret: '[data-testid="caret"]',
    statusLink: 'a[href*="/status/"]',
  };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TWITTER_EPOCH = 1288834974657n;
  const MIN_VIEWS = 100;
  const MIN_AGE_HOURS = 0.25; // 15 分钟平滑下限
  const MAX_VELOCITY_AGE_HOURS = 72; // 72 小时活跃窗口
  const TIER_LABEL = { cool: '平稳流速', hot: '正在火', viral: '爆款破圈' };

  const alive = () => !!globalThis.chrome?.runtime?.id;

  let account = null;
  let enabled = false;

  const isActive = () => alive() && enabled && !!account && XIRRel.session?.()?.account === account;

  // ---------- 纯计算与格式化 ----------

  function snowflakeToTs(id) {
    if (!id || !/^\d{10,22}$/.test(String(id))) return null;
    try {
      const ts = Number((BigInt(id) >> 22n) + TWITTER_EPOCH);
      return Number.isFinite(ts) && ts > 1288834974657 ? ts : null;
    } catch {
      return null;
    }
  }

  function fmtCompactNum(n) {
    if (!Number.isFinite(n) || n < 0) return '0';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
    if (n >= 10_000) return `${(n / 1_000).toFixed(0)}K`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(Math.round(n));
  }

  function fmtAge(hours) {
    if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} 分钟`;
    if (hours < 24) return `${hours.toFixed(1)} 小时`;
    return `${(hours / 24).toFixed(1)} 天`;
  }

  /**
   * 计算单条推文的小时流速。非活跃主帖或浏览不足返回 null。
   * @param {{ id?: string, views?: number|null, createdAt?: number|null, isReply?: boolean }} metric
   * @param {number} [now]
   */
  function computeVelocity(metric, now = Date.now()) {
    if (!metric || metric.isReply) return null;
    const views = Number(metric.views);
    if (!Number.isFinite(views) || views < MIN_VIEWS) return null;

    const createdAt = Number.isFinite(metric.createdAt) ? metric.createdAt : snowflakeToTs(metric.id);
    if (!createdAt) return null;
    const ageHours = Math.max(0, (now - createdAt) / 3_600_000);
    if (ageHours > MAX_VELOCITY_AGE_HOURS) return null;

    const vph = views / Math.max(ageHours, MIN_AGE_HOURS);
    const tier = vph >= 10_000 ? 'viral' : vph >= 1_000 ? 'hot' : 'cool';
    const label = `${fmtCompactNum(vph)}/h`;
    const title = `发布 ${fmtAge(ageHours)} · 浏览 ${fmtCompactNum(views)} · 流速 ${label}（${TIER_LABEL[tier]}）`;

    return { vph, tier, ageHours, label, title };
  }

  // ---------- DOM 渲染（推文右上角横向并列 · 灵动三档、零主动请求） ----------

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

  function makeIcon(kind) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.dataset.xirIcon = kind;
    if (kind === 'flame') {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z');
      svg.appendChild(p);
    } else {
      const p1 = document.createElementNS(SVG_NS, 'polyline');
      p1.setAttribute('points', '22 7 13.5 15.5 8.5 10.5 2 17');
      const p2 = document.createElementNS(SVG_NS, 'polyline');
      p2.setAttribute('points', '16 7 22 7 22 13');
      svg.appendChild(p1);
      svg.appendChild(p2);
    }
    return svg;
  }

  function isColumnFlex(el) {
    try {
      const st = globalThis.getComputedStyle?.(el);
      return Boolean(st && st.display === 'flex' && typeof st.flexDirection === 'string' && st.flexDirection.startsWith('column'));
    } catch {
      return false;
    }
  }

  function visibleSlotChildren(node) {
    return [...(node.children || [])].filter((child) => {
      if (child.className === 'xir-vel' || child.classList?.contains?.('xir-vel')) return false;
      if (child.hasAttribute?.('data-plasmo-shadow-container')) return false;
      if (typeof child.tagName === 'string' && child.tagName.toUpperCase() === 'PLASMO-CSUI') return false;
      if (child.matches?.('button, a, [role="button"]')) return true;
      if (child.querySelector?.('button, a, svg, [role="button"]')) return true;
      return (child.textContent || '').trim().length > 0;
    });
  }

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

  /**
   * 定位推文右上角横向并列挂载点（紧贴 Grok / ··· 按钮组最前面，跳过纵向 flex 容器与第三方空占位节点，
   * 绝不把原生按钮挤到下一行）；找不到时回退 User-Name 末尾。
   */
  function findMountTarget(article, nameEl) {
    const carets = article.querySelectorAll ? [...article.querySelectorAll(SEL.caret)] : [];
    const caret = carets.find((el) => !isInsideQuote(el, article));
    if (caret) {
      let branch = caret;
      let rowFallback = null;
      let node = caret.parentElement;
      while (node && node !== article) {
        const kids = visibleSlotChildren(node);
        if (kids.length >= 2) {
          if (kids.some((k) => k === nameEl || k.contains?.(nameEl))) {
            if (rowFallback && !isColumnFlex(rowFallback)) {
              const firstVis = visibleSlotChildren(rowFallback)[0] || rowFallback.firstElementChild || null;
              if (firstVis) return { container: rowFallback, before: firstVis };
            }
            if (!isColumnFlex(node) && branch !== nameEl && !branch.contains?.(nameEl)) {
              return { container: node, before: branch };
            }
            break;
          }
          if (!isColumnFlex(node)) {
            return { container: node, before: kids[0] };
          }
        }
        if (!isColumnFlex(node)) rowFallback = node;
        branch = node;
        node = node.parentElement;
      }
    }
    return { container: nameEl.lastElementChild || nameEl, before: null };
  }

  function renderArticle(article, theme) {
    const nameEl = article.querySelector(SEL.userName);
    if (!nameEl) return;
    const tid = tweetIdOf(article);
    const metric = tid ? XIRRel.tweetMetric?.(tid) : null;
    const res = isActive() && metric ? computeVelocity(metric) : null;
    const existing = article.querySelectorAll ? [...article.querySelectorAll('.xir-vel')].find((el) => !isInsideQuote(el, article)) : null;
    let badge = existing || null;
    if (!res) {
      badge?.remove();
      return;
    }
    const iconKind = res.tier === 'cool' ? 'trending' : 'flame';
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'xir-vel';
      const numEl = document.createElement('span');
      numEl.className = 'xir-vel-num';
      badge.append(makeIcon(iconKind), numEl);
    } else {
      const curSvg = badge.querySelector?.('svg');
      if (curSvg && curSvg.dataset?.xirIcon !== iconKind) {
        curSvg.replaceWith(makeIcon(iconKind));
      }
    }
    const { container, before } = findMountTarget(article, nameEl);
    if (before) {
      if (badge.parentElement !== container || badge.nextElementSibling !== before) {
        container.insertBefore(badge, before);
      }
    } else if (badge.parentElement !== container) {
      container.appendChild(badge);
    }
    const numEl = badge.querySelector?.('.xir-vel-num') || badge;
    if (numEl.textContent !== res.label) numEl.textContent = res.label;
    if (badge.dataset.xirV !== res.tier) badge.dataset.xirV = res.tier;
    if (badge.dataset.xirTheme !== theme) badge.dataset.xirTheme = theme;
    if (badge.title !== res.title) badge.title = res.title;
  }

  function scanPage() {
    if (!document.body) return;
    if (!isActive()) {
      cleanupDom();
      return;
    }
    const theme = isDarkPage() ? 'dark' : 'light';
    for (const article of document.querySelectorAll(SEL.tweet)) {
      renderArticle(article, theme);
    }
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-vel')) el.remove();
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

  function syncObserver() {
    if (isActive() && document.body && document.visibilityState !== 'hidden') {
      domObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      domObserver.disconnect();
    }
  }

  function applySnap(snap) {
    enabled = snap?.show?.velocity === true;
    syncObserver();
    if (isActive() && document.body) {
      scheduleScan();
    } else {
      cleanupDom();
    }
  }

  document.addEventListener?.('visibilitychange', () => {
    syncObserver();
    if (document.visibilityState === 'visible' && isActive()) scheduleScan();
  });

  async function useSession(next) {
    account = next?.account || null;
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

  globalThis.XIRVelocity = { computeVelocity, fmtCompactNum, snowflakeToTs, scanPage, cleanupDom };
})();
