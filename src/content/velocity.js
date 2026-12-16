// 内容脚本：推文流速角标（纯旁听、零主动请求、受设置页独立开关控制）。
// - 流速：views / max(ageHours, 0.25)，15 分钟平滑防止刚发帖虚高，仅展示 72 小时活跃窗内且浏览 >= 100 的非回复主帖；
// - 关闭开关立刻 disconnect() 并清理角标，零空转。
/* global XIRRel, XIRPage */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    caret: '[data-testid="caret"]',
    xwebCaret: 'button[data-slot="xds-menu-trigger"]',
    xwebCaretIcon: 'use[href="#icon-more-dots-hor"], svg[data-icon="icon-more-dots-hor"]',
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

  const isInsideQuote = (el, article, mainAuthor) => XIRPage.isInsideQuote(el, article, mainAuthor);
  const tweetIdOf = (article, mainAuthor) => XIRPage.tweetIdOf(article, mainAuthor);
  const isDarkPage = () => XIRPage.isDarkPage();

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

  function isRowFlex(el) {
    try {
      const st = globalThis.getComputedStyle?.(el);
      if (!st || (st.display !== 'flex' && st.display !== 'inline-flex')) return false;
      return !String(st.flexDirection || 'row').startsWith('column');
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

  function findCaret(article, nameEl) {
    const legacy = article.querySelectorAll ? [...article.querySelectorAll(SEL.caret)] : [];
    const hit = legacy.find((el) => !isInsideQuote(el, article, nameEl));
    if (hit) return hit;
    const triggers = article.querySelectorAll ? [...article.querySelectorAll(SEL.xwebCaret)] : [];
    const xHit = triggers.find((el) => !isInsideQuote(el, article, nameEl) && Boolean(el.querySelector?.(SEL.xwebCaretIcon)));
    if (xHit) return xHit;
    const icons = article.querySelectorAll ? [...article.querySelectorAll(SEL.xwebCaretIcon)] : [];
    for (const icon of icons) {
      const btn = icon.closest?.('button, [role="button"]');
      if (btn && !isInsideQuote(btn, article, nameEl)) return btn;
    }
    return null;
  }

  /**
   * 定位推文右上角横向并列挂载点（兼容旧版与新版 x-web 推文头部）：
   * - 优先挂在 caret 所属的不含作者节点的横向 flex 容器最前面，确保始终紧贴右上角 Grok / ··· 左侧；
   * - 跳过纵向 flex 容器与第三方空占位节点，绝不把原生按钮挤到下一行，也不再错误回退塞进作者容器末尾。
   */
  function findMountTarget(article, nameEl) {
    const caret = findCaret(article, nameEl);
    if (!caret) return null;
    let branch = caret;
    let rowFallback = null;
    let node = caret.parentElement;
    while (node && node !== article) {
      const containsName = Boolean(nameEl && (node === nameEl || node.contains?.(nameEl)));
      if (containsName) {
        if (rowFallback) {
          const firstVis = visibleSlotChildren(rowFallback)[0] || rowFallback.firstElementChild || null;
          if (firstVis) return { container: rowFallback, before: firstVis };
        }
        if (isRowFlex(node) && branch !== nameEl && !branch.contains?.(nameEl)) {
          return { container: node, before: branch };
        }
        return null;
      }
      const kids = visibleSlotChildren(node);
      if (kids.length >= 2 && isRowFlex(node)) {
        return { container: node, before: kids[0] };
      }
      if (isRowFlex(node)) rowFallback = node;
      branch = node;
      node = node.parentElement;
    }
    if (rowFallback) {
      const firstVis = visibleSlotChildren(rowFallback)[0] || rowFallback.firstElementChild || null;
      if (firstVis) return { container: rowFallback, before: firstVis };
    }
    return null;
  }

  /**
   * 读写分离批处理：
   * 1) Measure 阶段：一次性读取 theme 与所有需要首次定位的挂载点（已挂载角标直接跳过 findMountTarget / getComputedStyle）；
   * 2) Mutate 阶段：统一执行全部 DOM 写入，避免读写交替触发强制同步样式计算。
   */
  function scanPage() {
    if (!document.body) return;
    if (!isActive()) {
      cleanupDom();
      return;
    }
    const theme = isDarkPage() ? 'dark' : 'light';
    const plans = [];
    const missingIds = [];
    for (const article of XIRPage.tweetsOf(document)) {
      const nameEl = XIRPage.mainAuthorOf(article);
      if (!nameEl) continue;
      const tid = tweetIdOf(article, nameEl);
      const metric = tid ? XIRRel.tweetMetric?.(tid) : null;
      if (tid && (!metric || metric.views == null)) missingIds.push(tid);
      const res = metric ? computeVelocity(metric) : null;
      const existing = article.querySelectorAll ? [...article.querySelectorAll('.xir-vel')].find((el) => !isInsideQuote(el, article, nameEl)) : null;
      if (!res) {
        if (existing) plans.push({ remove: existing });
        continue;
      }
      // 已正确挂在推文右上角（非 User-Name 内）的角标无需重复走祖先链 + getComputedStyle 重定位
      const misplaced = Boolean(existing?.parentElement && nameEl.contains?.(existing));
      const mount = (existing?.parentElement && !misplaced) ? null : findMountTarget(article, nameEl);
      if (!existing?.parentElement && !mount) continue;
      if (misplaced && !mount) {
        plans.push({ remove: existing });
        continue;
      }
      plans.push({ badge: existing || null, res, mount, theme });
    }
    for (const p of plans) {
      if (p.remove) {
        p.remove.remove();
        continue;
      }
      const { res, mount } = p;
      let badge = p.badge;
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
      if (mount) {
        const { container, before } = mount;
        if (before) {
          if (badge.parentElement !== container || badge.nextElementSibling !== before) {
            container.insertBefore(badge, before);
          }
        } else if (badge.parentElement !== container) {
          container.appendChild(badge);
        }
      }
      const numEl = badge.querySelector?.('.xir-vel-num') || badge;
      if (numEl.textContent !== res.label) numEl.textContent = res.label;
      if (badge.dataset.xirV !== res.tier) badge.dataset.xirV = res.tier;
      if (badge.dataset.xirTheme !== p.theme) badge.dataset.xirTheme = p.theme;
      if (badge.title !== res.title) badge.title = res.title;
    }
    if (missingIds.length) XIRRel.requestHydrate?.(missingIds);
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-vel')) el.remove();
  }

  function syncObserver() {
    if (isActive() && document.body) {
      XIRPage.watchDom('velocity', scanPage);
    } else {
      XIRPage.unwatchDom('velocity');
    }
  }

  function applySnap(snap, sess) {
    account = sess?.account || null;
    enabled = Boolean(account && snap?.show?.velocity === true);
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

  globalThis.XIRVelocity = { computeVelocity, fmtCompactNum, snowflakeToTs, scanPage, cleanupDom };
})();
