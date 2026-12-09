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
  const ICON_VEL_D = 'M9.5 1.5 3.5 9h4l-1 5.5 6-7.5h-4z';
  const TWITTER_EPOCH = 1288834974657n;
  const MIN_VIEWS = 100;
  const MIN_AGE_HOURS = 0.25; // 15 分钟平滑下限
  const MAX_VELOCITY_AGE_HOURS = 72; // 72 小时活跃窗口
  const TIER_LABEL = { cool: '普通流速', warm: '起量中', hot: '正在火', viral: '爆款破圈' };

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
    const tier = vph >= 10_000 ? 'viral' : vph >= 3_000 ? 'hot' : vph >= 1_000 ? 'warm' : 'cool';
    const label = `${fmtCompactNum(vph)}/h`;
    const title = `发布 ${fmtAge(ageHours)} · 浏览 ${fmtCompactNum(views)} · 流速 ${label}（${TIER_LABEL[tier]}）`;

    return { vph, tier, ageHours, label, title };
  }

  // ---------- DOM 渲染（推文右上角 · 低噪、零主动请求） ----------

  function makeVelIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICON_VEL_D);
    svg.appendChild(path);
    return svg;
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
   * 找到推文右上角挂载点（主帖 `···` 按钮所在操作组的正左侧），与左侧用户名区“人”的标签物理分离。
   * 若页面结构异常找不到右上角操作组，回退到 User-Name 末尾。
   */
  function findMountTarget(article, nameEl) {
    const carets = article.querySelectorAll ? [...article.querySelectorAll(SEL.caret)] : [];
    const caret = carets.find((el) => !isInsideQuote(el, article));
    if (caret) {
      let branch = caret;
      let parent = caret.parentElement;
      while (parent && parent !== article) {
        if (parent.contains?.(nameEl)) {
          if (branch !== nameEl && !branch.contains?.(nameEl)) {
            return { container: parent, before: branch };
          }
          break;
        }
        branch = parent;
        parent = parent.parentElement;
      }
    }
    return { container: nameEl.lastElementChild || nameEl, before: null };
  }

  function renderArticle(article) {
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
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'xir-vel';
      const textEl = document.createElement('span');
      textEl.className = 'xir-vel-num';
      badge.append(makeVelIcon(), textEl);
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
