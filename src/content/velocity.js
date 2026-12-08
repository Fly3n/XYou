// 内容脚本：推文流速与破圈倍数角标（纯旁听、零主动请求、受设置页独立开关与门槛控制）。
// - 流速：views / max(ageHours, 0.25)，15 分钟平滑防止刚发帖虚高，仅展示 72 小时活跃窗内且浏览 >= 300 的非回复主帖；
// - 破圈倍数：views / max(followers, 500)，500 粉平滑防止极小号误报；
// - 低噪原则：仅满足流速或破圈门槛之一时才渲染角标，普通推文零注入；关闭开关立刻 disconnect()。
/* global XIRRel */

(() => {
  const SEL = {
    tweet: 'article[data-testid="tweet"]',
    userName: '[data-testid="User-Name"]',
    statusLink: 'a[href*="/status/"]',
  };
  const TWITTER_EPOCH = 1288834974657n;
  const MIN_VIEWS = 300;
  const MIN_AGE_HOURS = 0.25; // 15 分钟平滑下限
  const MAX_VELOCITY_AGE_HOURS = 72; // 72 小时活跃窗口
  const MIN_FOLLOWERS_BASE = 500; // 500 粉平滑基线

  const alive = () => !!globalThis.chrome?.runtime?.id;

  let account = null;
  let enabled = false;
  let config = { minVph: 1000, minBreakout: 3 };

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
   * 计算单条推文的流速与破圈倍数。不满足门槛或非活跃主帖返回 null。
   * @param {{ id?: string, views?: number|null, createdAt?: number|null, followers?: number|null, isReply?: boolean }} metric
   * @param {{ minVph?: number, minBreakout?: number }} cfg
   * @param {number} [now]
   */
  function computeVelocity(metric, cfg = {}, now = Date.now()) {
    if (!metric || metric.isReply) return null;
    const views = Number(metric.views);
    if (!Number.isFinite(views) || views < MIN_VIEWS) return null;

    const minVph = Number(cfg.minVph) || 1000;
    const minBreakout = Number(cfg.minBreakout) || 3;

    const createdAt = Number.isFinite(metric.createdAt) ? metric.createdAt : snowflakeToTs(metric.id);
    const ageHours = createdAt ? Math.max(0, (now - createdAt) / 3_600_000) : null;
    const vph = ageHours !== null && ageHours <= MAX_VELOCITY_AGE_HOURS
      ? views / Math.max(ageHours, MIN_AGE_HOURS)
      : null;

    const hasFollowers = metric.followers !== null && metric.followers !== undefined && Number.isFinite(Number(metric.followers)) && Number(metric.followers) >= 0;
    const followers = hasFollowers ? Number(metric.followers) : null;
    const breakout = hasFollowers ? views / Math.max(followers, MIN_FOLLOWERS_BASE) : null;

    const hitVph = vph !== null && vph >= minVph;
    const hitBreakout = breakout !== null && breakout >= minBreakout;
    if (!hitVph && !hitBreakout) return null;

    const parts = [];
    if (hitVph) parts.push(`${fmtCompactNum(vph)}/h`);
    if (hitBreakout) parts.push(`${breakout >= 10 ? Math.round(breakout) : breakout.toFixed(1)}x`);

    const tier = (vph !== null && vph >= 10_000) || (breakout !== null && breakout >= 10)
      ? 'hot'
      : (vph !== null && vph >= 3_000) || (breakout !== null && breakout >= 5)
        ? 'warm'
        : 'cool';

    const titleParts = [];
    if (ageHours !== null) titleParts.push(`发布 ${fmtAge(ageHours)}`);
    titleParts.push(`浏览 ${fmtCompactNum(views)}`);
    if (vph !== null) titleParts.push(`流速 ${fmtCompactNum(vph)}/h`);
    if (hasFollowers) titleParts.push(`粉丝 ${fmtCompactNum(followers)} · 破圈 ${breakout.toFixed(1)}x`);

    return {
      vph,
      breakout,
      hitVph,
      hitBreakout,
      tier,
      ageHours,
      label: parts.join(' · '),
      title: titleParts.join(' · '),
    };
  }

  // ---------- DOM 渲染（低噪、零主动请求） ----------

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

  function renderArticle(article) {
    const nameEl = article.querySelector(SEL.userName);
    if (!nameEl) return;
    const tid = tweetIdOf(article);
    const metric = tid ? XIRRel.tweetMetric?.(tid) : null;
    const res = isActive() && metric ? computeVelocity(metric, config) : null;
    let badge = nameEl.querySelector('.xir-vel');
    if (!res) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'xir-vel';
    }
    const host = nameEl.lastElementChild || nameEl;
    if (badge.parentElement !== host) host.appendChild(badge);
    if (badge.textContent !== res.label) badge.textContent = res.label;
    badge.dataset.xirV = res.tier;
    badge.title = res.title;
  }

  function scanPage() {
    if (!document.body) return;
    if (!isActive()) {
      cleanupDom();
      return;
    }
    for (const article of document.querySelectorAll(SEL.tweet)) {
      renderArticle(article);
    }
  }

  function cleanupDom() {
    for (const el of document.querySelectorAll('.xir-vel')) el.remove();
  }

  let scanScheduled = false;
  function scheduleScan() {
    if (scanScheduled || !isActive()) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      scanPage();
    });
  }

  const domObserver = new MutationObserver(() => scheduleScan());

  function applySnap(snap) {
    enabled = snap?.show?.velocity === true;
    config = {
      minVph: snap?.velocityConfig?.minVph || 1000,
      minBreakout: snap?.velocityConfig?.minBreakout || 3,
    };
    if (isActive() && document.body) {
      domObserver.observe(document.body, { childList: true, subtree: true });
      scheduleScan();
    } else {
      domObserver.disconnect();
      cleanupDom();
    }
  }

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
