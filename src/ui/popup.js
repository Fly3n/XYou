// 弹窗：榜单页、设置页。只和后台通信，不直接发任何 X 请求。
import {
  COLORS, LIMITS, DEFAULT_RULES, KEEP_DAYS, WARN_DAYS, DAY_MS,
  colorOf, hasBoardFilter, matchesBoardFilter,
} from '../rank.js';
import {
  COLOR_NAMES, SHOW_KEYS, STORAGE_WATCH,
  pad, fmtDay, fmtShortDay, fmtTime, fullTime, windowLabel,
  readSummary, stepRuleValue, fmtTapInline,
  profileUrl, displayHandle,
} from './popup-helpers.js';

const $ = (id) => document.getElementById(id);
const call = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });
const params = new URLSearchParams(location.search);
const isTabMode = params.get('mode') === 'tab' || location.protocol !== 'chrome-extension:';
if (params.get('mode') === 'tab') {
  document.documentElement.classList.add('is-tab');
  document.body.classList.add('is-tab');
}

const view = {
  account: null,
  selected: params.get('account') || undefined,
  tab: ['board', 'settings'].includes(params.get('tab')) ? params.get('tab') : null,
  rows: [],
  allRows: [],
  aiTags: {},
  rules: null,
  eventCount: 0,
  people: 0,
  replies: 0,
  tiersKey: '',
  priorityWindowsKey: '',
  open: null,
  detail: null,
  outCountable: false,
  onboardDismissed: false,
  inlineError: '',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_REPLY_D = 'M3 2h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H8.5L5 15v-3H3a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z';
const ICON_OUT_D = 'M1.5 2 15 8 1.5 14l2.2-6z';

function makeSvgIcon(d) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

function el(tag, props = {}, children = []) {
  const { dataset, ...rest } = props;
  const n = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(n.dataset, dataset);
  n.append(...children);
  return n;
}

function banners(items) {
  $('banners').replaceChildren(...items.map(({ kind, text, action, onClose }) => {
    const children = [el('span', { textContent: text })];
    if (action) {
      const btn = el('button', { type: 'button', className: 'banner-action', textContent: action.label });
      btn.addEventListener('click', action.onClick);
      children.push(btn);
    }
    if (onClose) {
      const btn = el('button', { type: 'button', className: 'icon-close', title: '关闭提示', textContent: '×' });
      btn.addEventListener('click', onClose);
      children.push(btn);
    }
    return el('div', { className: `banner ${kind}` }, children);
  }));
}

async function reloadCurrentX() {
  const res = await call('reloadActiveXTab').catch(() => ({ error: '无法刷新当前 X 页面，请手动刷新。' }));
  if (res?.error) {
    view.inlineError = res.error;
    await render();
    return;
  }
  setTimeout(render, 800);
}

/** 用户正在输入的框不去覆盖它的值。 */
function setValue(input, value) {
  if (document.activeElement !== input) input.value = String(value);
}

/** 构造头像节点：无头像或图片加载失败时退回首字母圆标，避免裂图。 */
function makeAvatar(r) {
  const initial = String(r.name || r.handle || '?').trim().slice(0, 1).toUpperCase() || '?';
  const fallback = () => el('span', { className: 'avatar-fallback', textContent: initial, ariaHidden: 'true' });
  if (!r.avatar) return fallback();
  const img = el('img', { src: r.avatar, alt: '', referrerPolicy: 'no-referrer', loading: 'lazy' });
  img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
  return img;
}

// ---------- 榜单页 ----------

async function loadDetail() {
  const { account, open: actorId } = view;
  if (!actorId) return;
  const detail = await call('getReplies', { account, actorId }).catch(() => ({ error: true }));
  if (view.account === account && view.open === actorId) view.detail = detail;
}

function replyColumn(label, data, ready = true) {
  const heading = ready ? `${label} · ${data.total} 次` : label;
  return el('div', { className: 'reply-column' }, [
    el('div', { className: 'reply-heading', textContent: heading }),
    ...(ready ? data.items.map((it) => {
      const link = el('a', {
        className: 'reply',
        href: `https://x.com/i/status/${it.id}`,
        target: '_blank',
        rel: 'noreferrer',
        textContent: fmtTime(it.created_at),
        title: [label, fullTime(it.created_at), it.text ? `摘要：${it.text}` : ''].filter(Boolean).join('\n'),
      });
      return el('div', { className: 'reply-item' }, [
        link,
        ...(it.text ? [el('span', { className: 'reply-snip', textContent: it.text })] : []),
      ]);
    }) : []),
    ...(!ready ? [el('p', { className: 'hint', textContent: '尚未读取' })]
      : !data.items.length ? [el('p', { className: 'hint', textContent: '暂无记录' })] : []),
    ...(ready && data.total > data.items.length ? [el('p', { className: 'hint', textContent: `仅显示最近 ${data.items.length} 条` })] : []),
  ]);
}

/** 点开某个人后，他那一行下面展开的回复列表。每条点了跳到 X 上的那条回复。 */
function detailRow(row) {
  const d = view.detail;
  if (!d) return el('li', { className: 'detail hint', textContent: '读取中…' });
  if (d.error) return el('li', { className: 'detail hint', textContent: '读取明细失败，收起后再试。' });
  const isAi = Boolean(view.aiTags?.[row.actor_id]);
  const aiBtn = view.rules?.showAiTag ? [
    (() => {
      const tipText = isAi ? '已标记为 AI 账号，点击取消' : '点击标记为 AI 账号';
      const btn = el('button', {
        type: 'button',
        className: `detail-ai-btn${isAi ? ' is-on' : ''}`,
        ariaLabel: tipText,
        ariaPressed: String(isAi),
      }, [
        el('span', { className: 'detail-ai-ico', textContent: '🤖', ariaHidden: 'true' }),
        el('span', { className: 'pop-tip pop-tip-right', role: 'tooltip', textContent: tipText }),
      ]);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        act('setAiTag', {
          targetUserId: row.actor_id,
          handle: row.handle,
          name: row.name,
          tagged: !isAi,
        });
      });
      return btn;
    })(),
  ] : [];
  return el('li', { className: 'detail' }, [
    ...aiBtn,
    el('div', { className: 'reply-columns' }, [
      replyColumn('他回我', d),
      replyColumn('我回他', d.outbound, view.outCountable),
    ]),
  ]);
}

function renderBoardSummary(q, matchedCount, stats) {
  const hint = $('boardHint');
  if (!view.rules || (!view.eventCount && !view.allRows.length)) {
    hint.hidden = true;
    return;
  }
  const text = q
    ? `找到 ${matchedCount} 位互动成员`
    : `${stats.people} 人回复 ${stats.replies} 次 · 上榜 ${stats.ranked} 人`;
  hint.textContent = text;
  hint.title = text;
  hint.hidden = false;
}

function activeFilterLabel() {
  const parts = [];
  if (view.rules?.filterBlue) parts.push('蓝 V');
  if (view.rules?.filterMutual && view.rules?.filterFan) parts.push('关注我');
  else if (view.rules?.filterMutual) parts.push('互关');
  else if (view.rules?.filterFan) parts.push('粉丝');
  return parts.join('且');
}

function renderList() {
  const { eventCount } = view;
  const q = $('search').value.trim().toLowerCase().replace(/^@/, '');
  const excludeAi = Boolean(view.rules?.showAiTag && view.rules?.aiExcludeBoard);
  const filtering = hasBoardFilter(view.rules);
  const stats = { people: view.people, replies: view.replies, ranked: view.rows.length };
  const source = q
    ? (filtering ? view.allRows.filter((r) => matchesBoardFilter(r, view.rules)) : view.allRows)
    : view.rows;
  const rows = q ? source.filter((r) => `${r.handle || ''} ${r.name || ''} ${r.actor_id || ''}`.toLowerCase().includes(q)) : source;
  renderBoardSummary(q, rows.length, stats);
  const filterLabel = activeFilterLabel();
  const empty = !eventCount && !view.allRows.length
    ? '还没有数据，去刷一下 X 通知页即可零请求自动收集'
    : filtering
      ? (q ? `当前周期内没有匹配的${filterLabel}成员` : `当前范围内暂无已记录为${filterLabel}的上榜成员（刷 X 页面或通知页会自动补齐）`)
      : q
        ? '当前周期内没有匹配的人'
        : `这个范围内还没有人回复我 ${view.rules.minCount} 次及以上`;
  $('list').replaceChildren(
    ...(rows.length
      ? rows.flatMap((r) => {
          const isOpen = view.open === r.actor_id;
          const isRanked = r.rank != null;
          const rankClass = !isRanked ? 'rank unranked' : r.rank <= 3 ? `rank top${r.rank}` : 'rank';
          const unrankedReason = isRanked
            ? ''
            : (excludeAi && view.aiTags?.[r.actor_id])
              ? '已标记为 AI 账号，不计入榜单'
              : r.count <= 0
                ? '仅有我回复对方的记录'
                : r.count < view.rules.minCount
                  ? `未达到上榜最少次数（${view.rules.minCount} 次）`
                  : `超出榜单前 ${view.rules.topN} 名`;
          const subId = displayHandle(r.actor_id, r.handle);
          const outText = view.outCountable ? String(r.replied) : '—';
          const outTipText = view.outCountable ? `${r.replied} 次` : '—';
          return [
            el('li', { className: 'person', dataset: { actor: r.actor_id } }, [
              isRanked
                ? el('span', { className: rankClass, textContent: r.rank })
                : el('span', { className: `${rankClass} has-pop-tip`, ariaLabel: unrankedReason }, [
                  '未上榜',
                  el('span', { className: 'pop-tip pop-tip-right', role: 'tooltip', textContent: unrankedReason }),
                ]),
              // 只有头像是去他主页的链接，这一行其他地方点了都是展开回复列表
              el('a', {
                className: 'avatar',
                href: profileUrl(r.actor_id, r.handle),
                target: '_blank',
                rel: 'noreferrer',
                title: `打开 ${subId} 的主页`,
              }, [makeAvatar(r)]),
              el('div', { className: 'who', title: '点开看双方的回复记录' }, [
                el('div', { className: 'name-line' }, [
                  el('span', { className: 'name', textContent: r.name }),
                  ...(view.rules?.showAiTag && view.aiTags?.[r.actor_id] ? [
                    el('span', { className: 'ai-pill has-pop-tip', ariaLabel: '已手动标记为 AI 账号' }, [
                      '🤖',
                      el('span', { className: 'pop-tip pop-tip-bottom', role: 'tooltip', textContent: '已手动标记为 AI 账号' }),
                    ]),
                  ] : []),
                ]),
                el('span', { className: 'sub', textContent: `${subId} · 最近 ${fmtTime(r.last)}` }),
              ]),
              el('span', { className: 'board-pill', dataset: { xirC: r.color } }, [
                el('span', { className: 'bp-part bp-in' }, [makeSvgIcon(ICON_REPLY_D), el('span', { className: 'bp-num', textContent: String(r.count) })]),
                el('span', { className: 'bp-sep', ariaHidden: 'true' }),
                el('span', { className: `bp-part bp-out${!view.outCountable || !r.replied ? ' is-dim' : ''}` }, [makeSvgIcon(ICON_OUT_D), el('span', { className: 'bp-num', textContent: outText })]),
                el('span', { className: 'bp-tip', role: 'tooltip' }, [
                  el('span', { textContent: `他回我：${r.count} 次` }),
                  el('span', { textContent: `我回他：${outTipText}` }),
                ]),
              ]),
              el('span', { className: 'chev', textContent: isOpen ? '▾' : '▸', ariaHidden: 'true' }),
            ]),
            ...(isOpen ? [detailRow(r)] : []),
          ];
        })
      : [el('li', { className: 'empty', textContent: empty })]),
  );
}

// ---------- 设置页：颜色档位 ----------

function swatches(current, onPick) {
  return el(
    'span',
    { className: 'swatches' },
    COLORS.map((c) => {
      const b = el('button', { type: 'button', className: c === current ? 'on' : '', title: COLOR_NAMES[c], dataset: { xirC: c } });
      b.addEventListener('click', () => onPick(c));
      return b;
    }),
  );
}

const saveRules = (patch, account = view.account) => act('setSettings', { patch }, account);

function renderTiers(rules) {
  const key = JSON.stringify([rules.tiers, rules.baseColor, rules.minCount]);
  if (key === view.tiersKey) return; // 没变就不重建，免得打断正在输入的框
  view.tiersKey = key;

  const rows = rules.tiers.map((t, i) => {
    const input = el('input', { type: 'number', min: 1, value: t.min });
    input.addEventListener('change', () => saveRules({ tiers: rules.tiers.map((x, j) => (j === i ? { ...x, min: Number(input.value) } : x)) }));
    const del = el('button', { type: 'button', className: 'icon', title: '删掉这一档', textContent: '×' });
    del.addEventListener('click', () => saveRules({ tiers: rules.tiers.filter((_, j) => j !== i) }));
    return el('div', { className: 'row tier' }, [
      el('span', { className: 'cond' }, ['≥ ', input, ' 次']),
      swatches(t.color, (c) => saveRules({ tiers: rules.tiers.map((x, j) => (j === i ? { ...x, color: c } : x)) })),
      del,
    ]);
  });
  rows.push(
    el('div', { className: 'row tier' }, [
      el('span', { className: 'cond', textContent: '其余上榜的' }),
      swatches(rules.baseColor, (c) => saveRules({ baseColor: c })),
      el('span', { className: 'icon' }),
    ]),
  );
  $('tiers').replaceChildren(...rows);
  $('addTier').disabled = rules.tiers.length >= LIMITS.maxTiers;

  const belowMin = rules.tiers.filter((t) => t.min < rules.minCount);
  $('tierHint').hidden = !belowMin.length;
  if (belowMin.length) {
    $('tierHint').textContent = `部分颜色门槛低于上榜最少次数（${rules.minCount} 次），不会在预览中生效。`;
  }

  // 预览：每一档拿它的门槛次数当例子
  const samples = [...rules.tiers.map((t) => t.min), rules.minCount].filter((n, i, a) => a.indexOf(n) === i && n >= rules.minCount);
  $('preview').replaceChildren(
    ...samples.map((n) => el('span', { className: 'chip', dataset: { xirC: colorOf(n, rules) }, textContent: `${n} 次起` })),
  );
}

// ---------- 内联二次确认（彻底取代原生 confirm / alert，强制绑定发起时的账号） ----------

const inlineConfirmResets = [];
function resetAllInlineConfirms() {
  for (const fn of inlineConfirmResets) fn();
}

function accountDisplayName() {
  if (view.handle) return `@${view.handle}`;
  return view.account ? String(view.account) : '当前账号';
}

function bindInlineConfirm(triggerId, confirmId, cancelId, onConfirm, { formatConfirmLabel = null } = {}) {
  const trigger = $(triggerId);
  const okBtn = $(confirmId);
  const cancelBtn = $(cancelId);
  const defaultOkLabel = okBtn.textContent;
  let timer = null;
  let armedAccount = null;
  const reset = () => {
    clearTimeout(timer);
    timer = null;
    armedAccount = null;
    okBtn.textContent = defaultOkLabel;
    trigger.hidden = false;
    okBtn.hidden = true;
    cancelBtn.hidden = true;
  };
  inlineConfirmResets.push(reset);
  trigger.addEventListener('click', () => {
    if (!view.account) return;
    armedAccount = view.account;
    if (formatConfirmLabel) okBtn.textContent = formatConfirmLabel(accountDisplayName());
    trigger.hidden = true;
    okBtn.hidden = false;
    cancelBtn.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(reset, 5000);
  });
  cancelBtn.addEventListener('click', reset);
  okBtn.addEventListener('click', async () => {
    const targetAccount = armedAccount;
    reset();
    if (!targetAccount || targetAccount !== view.account) return;
    await onConfirm(targetAccount);
  });
}

// ---------- 整体渲染 ----------

let drawing = null;
let again = false;
function render() {
  if (drawing) {
    again = true;
    return drawing;
  }
  drawing = (async () => {
    try {
      do {
        again = false;
        await draw();
      } while (again);
    } finally {
      drawing = null;
    }
  })();
  return drawing;
}

async function draw() {
  const g = await call('getState').catch((e) => ({ error: String(e?.message || e) }));
  if (!g || g.error || !g.accounts) {
    document.body.classList.add('is-bind');
    return banners([{ kind: 'err', text: g?.error || '无法连接插件后台，请刷新扩展后重试。' }]);
  }
  renderAccountPicker(g);
  if (!view.account) {
    const items = [];
    if (g.stalePage) {
      items.push(g.activeStale
        ? {
          kind: 'info',
          text: '插件已更新，请刷新当前 X 页面后生效。',
          action: { label: '立即刷新', onClick: reloadCurrentX },
        }
        : {
          kind: 'info',
          text: '插件已更新，后台还有未刷新的 X 标签页，切过去手动刷新即可生效。',
        });
    }
    if (view.inlineError) items.push({ kind: 'err', text: view.inlineError, onClose: () => { view.inlineError = ''; render(); } });
    return banners(items);
  }

  const targetAccount = view.account;
  const { handle, userId } = g.accounts[targetAccount];
  view.handle = handle || '';
  const disableAccount = $('disableAccount');
  disableAccount.textContent = `关闭 ${handle ? `@${handle}` : `用户 ID ${userId}`} 的 XYou`;
  disableAccount.dataset.account = targetAccount;

  const s = await call('getAccountState', { account: targetAccount }).catch((e) => ({ error: String(e?.message || e) }));
  if (view.account !== targetAccount || view.selected !== targetAccount) return;
  if (!s || s.error) {
    $('list').replaceChildren(el('li', { className: 'empty', textContent: s?.error || '读取账号状态失败，请稍后重试。' }));
    return banners([{ kind: 'warn', text: s?.error || '读取账号状态失败，请稍后重试。' }]);
  }
  const rules = s.settings;
  view.rules = rules;
  view.aiTags = s.aiTags || {};
  const isSession = g.online.includes(targetAccount);
  const bannerCtx = { isSession, stalePage: !!g.stalePage, activeStale: !!g.activeStale };
  renderBanners(s, bannerCtx);
  renderTabs(s);

  const boardOk = await renderBoardPage(s, rules, { handle, targetAccount });
  if (view.account !== targetAccount || view.selected !== targetAccount) return;
  if (!boardOk) renderBanners(s, bannerCtx);
  renderDataSettings(s, rules, { handle, targetAccount });
  renderRuleSettings(rules);
}

function resetAccountViewState() {
  Object.assign(view, {
    rows: [],
    allRows: [],
    aiTags: {},
    rules: null,
    eventCount: 0,
    people: 0,
    replies: 0,
    tiersKey: '',
    priorityWindowsKey: '',
    open: null,
    detail: null,
    outCountable: false,
    handle: '',
    inlineError: '',
  });
  $('search').value = '';
  if ($('aiListSearch')) $('aiListSearch').value = '';
  $('list').replaceChildren();
  $('boardHint').hidden = true;
  $('keepWarn').hidden = true;
  $('onboardCard').hidden = true;
  $('clearStatus').textContent = '';
  $('backupStatus').textContent = '';
  $('debugLogStatus').textContent = '';
  resetBackupConfirm();
  resetAllInlineConfirms();
}

/** 账号下拉与「开启 X 友」引导；决定 view.account。 */
function renderAccountPicker(g) {
  const handles = Object.keys(g.accounts);
  const inactivePage = !!g.active && !g.active.account;
  if (view.selected === undefined || (view.selected ? !g.accounts[view.selected] : !inactivePage)) {
    view.selected = g.active?.account || (inactivePage ? null : handles[0] || null);
  }
  if (view.account !== view.selected) {
    resetAccountViewState();
  }
  view.account = view.selected;
  view.activationUserId = inactivePage ? g.active.userId : null;

  $('bind').hidden = !!view.account;
  document.body.classList.toggle('is-bind', !view.account);
  $('bindBtn').hidden = !inactivePage;
  $('openXLink').hidden = inactivePage;
  $('bindStatus').textContent = inactivePage
    ? `${g.active.handle ? '@' + g.active.handle : '当前 X 账号'}尚未开启 XYou。`
    : '请打开或刷新一个已登录的 X 页面，再为该账号开启 XYou。';
  $('main').hidden = !view.account;

  const accountOptions = handles.map((h) => el('option', {
    value: h, textContent: g.accounts[h].handle ? `@${g.accounts[h].handle}` : 'X 账号', selected: h === view.account,
  }));
  if (inactivePage) accountOptions.unshift(el('option', { value: '', selected: !view.account, textContent: g.active.handle ? `@${g.active.handle}（未开启）` : '当前账号（未开启）' }));
  const showSelect = accountOptions.length >= 2;
  $('account').hidden = !showSelect;
  $('account').replaceChildren(...accountOptions);

  const badge = $('accountBadge');
  if (!showSelect && view.account && g.accounts[view.account]) {
    const curAcc = g.accounts[view.account];
    badge.textContent = curAcc.handle ? `@${curAcc.handle}` : `ID ${curAcc.userId}`;
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function renderBanners(s, { isSession, stalePage, activeStale }) {
  const items = [];
  if (stalePage) {
    items.push(activeStale
      ? {
        kind: 'info',
        text: '插件已更新，请刷新当前 X 页面后生效。',
        action: { label: '立即刷新', onClick: reloadCurrentX },
      }
      : {
        kind: 'info',
        text: '插件已更新，后台还有未刷新的 X 标签页，切过去手动刷新即可生效。',
      });
  } else if (!isSession) {
    items.push({ kind: 'warn', text: '此账号暂无已连接的 X 页面。打开该账号的 X 页面即可零请求旁听收集。' });
  }
  if (s.domWarning) items.push({ kind: 'warn', text: 'X 页面结构可能变了，暂时无法显示时间线标签。' });
  if (s.alert) {
    items.push({
      kind: 'err',
      text: `${fmtTime(s.alert.at)} ${s.alert.message}`,
      onClose: () => act('dismissAlert'),
    });
  }
  if (view.inlineError) {
    items.push({ kind: 'err', text: view.inlineError, onClose: () => { view.inlineError = ''; render(); } });
  }
  banners(items);
}

function renderTabs(s) {
  view.tab ??= s.db.in.count ? 'board' : 'settings';
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.tab === view.tab);
  $('view-board').hidden = view.tab !== 'board';
  $('view-settings').hidden = view.tab !== 'settings';
}

/** 榜单页：引导卡、汇总条、保存期限提示与名单。 */
async function renderBoardPage(s, rules, { handle, targetAccount = view.account }) {
  const b = await call('getBoard', { account: targetAccount }).catch((e) => ({ error: String(e?.message || e) }));
  if (view.account !== targetAccount || view.selected !== targetAccount) return false;
  if (!b || b.error || !Array.isArray(b.rows)) {
    const msg = b?.error || '读取榜单失败，请稍后重试。';
    view.rows = [];
    view.allRows = [];
    view.open = null;
    view.detail = null;
    view.inlineError = msg;
    $('boardHint').hidden = true;
    $('list').replaceChildren(el('li', { className: 'empty', textContent: msg }));
    return false;
  }
  const { rows, allRows, people, replies } = b;
  const out = s.cursor.out;
  const outHasData = s.db.out.count > 0 || !!s.cursor.outLastTapAt || !!out?.lastAt;
  Object.assign(view, { rows, allRows: allRows || rows, people, replies, rules, eventCount: s.db.in.count, outCountable: outHasData, handle });

  $('onboardCard').hidden = view.onboardDismissed || s.db.in.count > 0;

  // 保存期限：最早的数据存满 80 天时挂红字提示先备份
  const oldest = Math.min(s.db.in.from ?? Infinity, s.db.out.from ?? Infinity);
  const age = Number.isFinite(oldest) ? (Date.now() - oldest) / DAY_MS : 0;
  const warn = !s.cursor.prunedAt && age >= WARN_DAYS;
  $('keepWarn').hidden = !warn;
  if (warn) $('keepWarnText').textContent = `本机最早数据为 ${fmtDay(oldest)}，约 ${Math.max(0, Math.ceil(KEEP_DAYS - age))} 天后自动清理（保留最近 3 个月），需要留底请先备份。`;

  const metaParts = [];
  if (s.db.in.from) metaParts.push(`全部记录始于 ${fmtDay(s.db.in.from)}`);
  if (s.cursor.prunedAt) metaParts.push('仅保留最近 3 个月');
  $('boardMeta').textContent = metaParts.join(' · ');
  $('boardMetaTip').hidden = !metaParts.length;

  $('window').value = String(rules.windowDays);
  syncFilterBtns();

  await loadDetail();
  renderList();
  return true;
}

/** 设置页「旁听收集」与「页面显示」区。 */
function renderDataSettings(s, rules, { handle, targetAccount = view.account }) {
  const inboundTapAt = s.cursor.inLastTapAt || null;
  const outboundTapAt = s.cursor.outLastTapAt || null;
  $('inLastAt').textContent = fmtTapInline(inboundTapAt, s.cursor.inLastTapCounts);
  $('outLastAt').textContent = fmtTapInline(outboundTapAt, s.cursor.outLastTapCounts);

  const repliesLink = $('myRepliesLink');
  repliesLink.href = /^[A-Za-z0-9_]{1,15}$/.test(handle || '') ? `https://x.com/${handle}/with_replies` : 'https://x.com/home';

  renderDataStatus('coverage', s.db.in, inboundTapAt, s.cursor.inLastTapCounts);
  renderDataStatus('outStatus', s.db.out, outboundTapAt, s.cursor.outLastTapCounts);

  navigator.storage?.estimate?.().then(
    (e) => {
      if (view.account !== targetAccount || view.selected !== targetAccount) return;
      $('storage').textContent = `本机共存 ${s.db.in.count + s.db.out.count} 条回复，插件数据约占 ${((e?.usage || 0) / 1048576).toFixed(1)} MB。只保留最近 3 个月。`;
    },
    () => {},
  );

  $('tapInEnabled').checked = rules.tapInEnabled;
  $('tapOutEnabled').checked = rules.tapOutEnabled;
  $('debugLog').checked = !!rules.debugLog;

  for (const k of SHOW_KEYS) {
    const box = $(k);
    if (box) box.checked = rules[k];
  }
  $('viewsOpts').hidden = !rules.showViews;
  $('viewsFormat').value = rules.viewsFormat === 'en' ? 'en' : 'zh';
  $('viewsDemoNum').textContent = rules.viewsFormat === 'en' ? '17.4K' : '1.7万';

  $('scheduleOpts').hidden = !rules.showSchedule;
  $('scheduleStartHour').value = String(rules.scheduleStartHour);
  syncScheduleEndOptions(rules.scheduleStartHour, rules.scheduleEndHour);
  $('scheduleStepMin').value = String(rules.scheduleStepMin);
  renderPriorityWindows(rules);

  $('aiTagOpts').hidden = !rules.showAiTag;
  $('aiHideHome').checked = !!rules.aiHideHome;
  $('aiHideNotifications').checked = !!rules.aiHideNotifications;
  $('aiHideReplies').checked = !!rules.aiHideReplies;
  renderAiTagList();
}

function syncScheduleEndOptions(startHour, selectedEndHour) {
  const endSelect = $('scheduleEndHour');
  if (!endSelect) return;
  const opts = [];
  for (let h = startHour + 1; h <= 24; h++) {
    opts.push({ value: h, label: `${pad(h)}:00` });
  }
  for (let h = 1; h < startHour; h++) {
    opts.push({ value: h, label: `次日 ${pad(h)}:00` });
  }
  endSelect.replaceChildren(
    ...opts.map((o) => el('option', { value: String(o.value), textContent: o.label, selected: o.value === selectedEndHour })),
  );
  if (opts.some((o) => o.value === selectedEndHour)) endSelect.value = String(selectedEndHour);
}

// ---------- 设置页：排期重点窗口 ----------

const PRIORITY_TIME_PRESETS = [
  { startMin: 1200, endMin: 1320 }, // 20:00–22:00
  { startMin: 480, endMin: 570 },   // 08:00–09:30
  { startMin: 720, endMin: 810 },   // 12:00–13:30
  { startMin: 1080, endMin: 1170 }, // 18:00–19:30
  { startMin: 1320, endMin: 60 },   // 22:00–次日 01:00（跨午夜英文区常见高峰）
  { startMin: 600, endMin: 660 },   // 10:00–11:00
  { startMin: 900, endMin: 960 },   // 15:00–16:00
  { startMin: 1320, endMin: 1410 }, // 22:00–23:30
  { startMin: 540, endMin: 600 },   // 09:00–10:00
];

function fmtMinuteOfDay(min) {
  if (min >= 1440) return '24:00';
  return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
}

function makeMinuteSelect(currentMin, ariaLabel, onChange) {
  const vals = [];
  for (let m = 0; m <= 1440; m += 15) vals.push(m);
  if (Number.isInteger(currentMin) && currentMin >= 0 && currentMin <= 1440 && !vals.includes(currentMin)) {
    vals.push(currentMin);
    vals.sort((a, b) => a - b);
  }
  const select = el(
    'select',
    { ariaLabel },
    vals.map((m) => el('option', { value: String(m), textContent: fmtMinuteOfDay(m), selected: m === currentMin })),
  );
  select.addEventListener('change', () => onChange(Number(select.value)));
  return select;
}

function makePriorityEndSelect(startMin, currentEndMin, onChange) {
  const sameDay = [];
  const nextDay = [];
  for (let m = 0; m <= 1440; m += 15) {
    if (m >= startMin) sameDay.push(m);
    else if (!(startMin === 1440 && m === 0)) nextDay.push(m);
  }
  if (Number.isInteger(currentEndMin) && currentEndMin >= 0 && currentEndMin <= 1440) {
    if (currentEndMin >= startMin && !sameDay.includes(currentEndMin)) {
      sameDay.push(currentEndMin);
      sameDay.sort((a, b) => a - b);
    } else if (currentEndMin < startMin && !nextDay.includes(currentEndMin)) {
      nextDay.push(currentEndMin);
      nextDay.sort((a, b) => a - b);
    }
  }
  const opts = [
    ...sameDay.map((m) => el('option', { value: String(m), textContent: fmtMinuteOfDay(m), selected: m === currentEndMin })),
    ...nextDay.map((m) => el('option', { value: String(m), textContent: `次日 ${fmtMinuteOfDay(m)}`, selected: m === currentEndMin })),
  ];
  const select = el('select', { ariaLabel: '重点窗口结束时间' }, opts);
  select.addEventListener('change', () => onChange(Number(select.value)));
  return select;
}

function isPresetInMainWindow(preset, startHour, endHour) {
  const winStart = startHour * 60;
  const winEnd = endHour * 60;
  const spansMidnight = endHour < startHour;
  if (!spansMidnight) {
    return preset.startMin <= preset.endMin && preset.startMin >= winStart && preset.endMin <= winEnd;
  }
  const inOvernight = (m) => m >= winStart || m <= winEnd;
  if (preset.startMin <= preset.endMin) {
    return (preset.startMin >= winStart && preset.endMin <= 1440) || (preset.startMin >= 0 && preset.endMin <= winEnd);
  }
  return inOvernight(preset.startMin) && inOvernight(preset.endMin);
}

function pickNextPriorityPreset(existing, startHour, endHour) {
  const used = new Set(existing.map((w) => `${w.startMin}-${w.endMin}`));
  const inRange = PRIORITY_TIME_PRESETS.find(
    (p) => isPresetInMainWindow(p, startHour, endHour) && !used.has(`${p.startMin}-${p.endMin}`),
  );
  if (inRange) return inRange;
  const anyPreset = PRIORITY_TIME_PRESETS.find((p) => !used.has(`${p.startMin}-${p.endMin}`));
  if (anyPreset) return anyPreset;
  const winStart = startHour * 60;
  for (let off = 0; off < 1440; off += 30) {
    const startMin = (winStart + off) % 1440;
    const endMin = (startMin + 60) % 1440;
    if (!used.has(`${startMin}-${endMin}`)) return { startMin, endMin };
  }
  return { startMin: winStart, endMin: (winStart + 60) % 1440 };
}

function renderPriorityWindows(rules) {
  const list = Array.isArray(rules.schedulePriorityWindows) ? rules.schedulePriorityWindows : [];
  const key = JSON.stringify(list);
  const addBtn = $('addPriorityWindow');
  if (addBtn) addBtn.disabled = list.length >= LIMITS.maxPriorityWindows;
  if (key === view.priorityWindowsKey) return;
  view.priorityWindowsKey = key;

  const container = $('schedulePriorityList');
  if (!container) return;
  if (!list.length) {
    container.replaceChildren(
      el('p', { className: 'sched-priority-empty', textContent: '未设置（添加后在排期弹窗以醒目颜色高亮，支持跨次日，起止相同为单节点）' }),
    );
    return;
  }

  container.replaceChildren(
    ...list.map((w, idx) => {
      const startSel = makeMinuteSelect(w.startMin, '重点窗口开始时间', (nextStart) => {
        const next = list.map((it, j) => (
          j === idx ? { startMin: nextStart, endMin: it.endMin } : it
        ));
        saveRules({ schedulePriorityWindows: next });
      });
      const endSel = makePriorityEndSelect(w.startMin, w.endMin, (nextEnd) => {
        const next = list.map((it, j) => (
          j === idx ? { startMin: it.startMin, endMin: nextEnd } : it
        ));
        saveRules({ schedulePriorityWindows: next });
      });
      const del = el('button', { type: 'button', className: 'sched-priority-del', title: '删除该重点窗口', textContent: '×' });
      del.addEventListener('click', () => {
        saveRules({ schedulePriorityWindows: list.filter((_, j) => j !== idx) });
      });
      return el('div', { className: 'sched-priority-row' }, [
        el('span', { className: 'sched-priority-dot', ariaHidden: 'true' }),
        startSel,
        el('span', { className: 'dim-label', textContent: '–' }),
        endSel,
        del,
      ]);
    }),
  );
}

function renderAiTagList() {
  const entries = Object.values(view.aiTags || {}).sort((a, b) => (b.taggedAt || 0) - (a.taggedAt || 0));
  $('aiListSummary').textContent = `已标名单（${entries.length} 人）`;
  const q = ($('aiListSearch')?.value || '').trim().toLowerCase().replace(/^@/, '');
  const filtered = q
    ? entries.filter((x) => `${x.handle || ''} ${x.name || ''} ${x.userId || ''}`.toLowerCase().includes(q))
    : entries;
  $('aiList').replaceChildren(
    ...(filtered.length
      ? filtered.map((item) => {
          const btn = el('button', { type: 'button', textContent: '移除' });
          btn.addEventListener('click', () => act('setAiTag', { targetUserId: item.userId, tagged: false }));
          const sub = displayHandle(item.userId, item.handle);
          return el('li', {}, [
            el('div', { className: 'ai-who' }, [
              el('a', {
                href: profileUrl(item.userId, item.handle),
                target: '_blank',
                rel: 'noreferrer',
                textContent: item.name || sub,
              }),
              el('span', { textContent: sub }),
            ]),
            btn,
          ]);
        })
      : [el('li', { className: 'hint', textContent: entries.length ? '没有匹配的已标账号' : '暂无已标 AI 账号（可在推文「···」菜单中标记）' })]),
  );
}

function renderRuleSettings(rules) {
  setValue($('topN'), rules.topN);
  setValue($('minCount'), rules.minCount);
  renderTiers(rules);
}

function renderDataStatus(id, data, tapAt, tapCounts) {
  const fields = [
    ['本机条数', `${data.count} 条`],
    ['记录日期', data.count ? `${fmtShortDay(data.from)} – ${fmtShortDay(data.to)}` : '暂无记录'],
    ['上次旁听', readSummary(tapAt, tapCounts)],
  ];
  renderFields(id, fields);
}

function renderFields(id, fields) {
  $(id).replaceChildren(...fields.flatMap(([label, value]) => [
    el('dt', { textContent: label }),
    el('dd', { textContent: value }),
  ]));
}

async function act(type, extra, targetAccount = view.account) {
  if (!targetAccount) return { error: '未选择有效账号。' };
  const r = await call(type, { account: targetAccount, ...extra }).catch((e) => ({ error: String(e?.message || e) }));
  if (view.account === targetAccount) view.inlineError = r?.error || '';
  await render();
  return r;
}

// ---------- 事件 ----------

$('tabs').addEventListener('click', (e) => {
  const tab = e.target.dataset.tab;
  if (!tab) return;
  view.tab = tab;
  render();
});
$('dismissOnboard').addEventListener('click', () => {
  view.onboardDismissed = true;
  $('onboardCard').hidden = true;
});
$('window').addEventListener('change', (e) => saveRules({ windowDays: Number(e.target.value) }));

// 小问号展开/收起
document.addEventListener('click', (e) => {
  const q = e.target.closest('.q');
  if (!q) return;
  e.preventDefault();
  e.stopPropagation();
  const tip = $(q.dataset.tip);
  tip.hidden = !tip.hidden;
  q.classList.toggle('on', !tip.hidden);
});

$('search').addEventListener('input', renderList);
$('list').addEventListener('click', async (e) => {
  if (e.target.closest('a')) return;
  const li = e.target.closest('li.person');
  if (!li) return;
  view.open = view.open === li.dataset.actor ? null : li.dataset.actor;
  view.detail = null;
  renderList();
  if (view.open) {
    await loadDetail();
    renderList();
  }
});

for (const box of document.querySelectorAll('.stepper')) {
  const key = box.dataset.key;
  const input = box.querySelector('input');
  box.addEventListener('click', (e) => {
    const dir = Number(e.target.dataset.dir);
    if (dir) saveRules({ [key]: stepRuleValue(key, view.rules[key], dir) });
  });
  input.addEventListener('change', async () => {
    await saveRules({ [key]: Number(input.value) });
    input.value = String(view.rules[key]);
  });
}

$('addTier').addEventListener('click', () => {
  const { tiers, minCount } = view.rules;
  const min = tiers.length ? tiers[0].min * 2 : Math.max(5, minCount + 1);
  const used = new Set([...tiers.map((t) => t.color), view.rules.baseColor]);
  saveRules({ tiers: [{ min, color: COLORS.find((c) => !used.has(c)) || 'red' }, ...tiers] });
});

bindInlineConfirm('reset', 'resetConfirm', 'resetCancel', async (account) => {
  const { topN, minCount, tiers, baseColor } = DEFAULT_RULES;
  await saveRules({ topN, minCount, tiers, baseColor }, account);
});

bindInlineConfirm('clear', 'clearConfirm', 'clearCancel', async (account) => {
  const r = await act('clearData', {}, account);
  if (view.account === account) {
    $('clearStatus').textContent = r?.error ? '' : '已清空该账号的本机数据。';
  }
}, { formatConfirmLabel: (who) => `确认清空 ${who}` });

bindInlineConfirm('disableAccount', 'disableConfirm', 'disableCancel', async (account) => {
  const button = $('disableAccount');
  if (!account) return;
  button.disabled = true;
  try {
    const result = await call('setAccountEnabled', { enabled: false, account }).catch((e) => ({ error: String(e?.message || e) }));
    if (!result || result.error) {
      if (view.account === account) view.inlineError = result?.error || '关闭账号失败，请重试。';
      await render();
      return;
    }
    if (view.selected === account) Object.assign(view, { selected: undefined, tab: null, open: null });
    await render();
  } finally {
    button.disabled = false;
  }
}, { formatConfirmLabel: (who) => `确认关闭 ${who}` });

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function dateStamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

$('backupExport').addEventListener('click', async () => {
  const btn = $('backupExport');
  const { account } = view;
  if (!account || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await call('exportBackup', { account }).catch((e) => ({ error: String(e?.message || e) }));
    if (view.account !== account) return;
    if (!res || res.error) {
      view.inlineError = res?.error || '生成备份失败，请重试。';
      await render();
      return;
    }
    const json = JSON.stringify(res, null, 2);
    triggerDownload(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      `XYou备份_${view.handle || 'X'}_${dateStamp()}.json`,
    );
    const outCount = res.out.filter((o) => !o.own).length;
    $('backupStatus').textContent = `已生成备份：别人回我 ${res.inbound.length} 条，我回别人 ${outCount} 条，含规则设置。`;
  } finally {
    btn.disabled = false;
  }
});

$('backupImport').addEventListener('click', () => {
  // Chrome 扩展弹窗打开系统文件选择器会失焦自动关闭，先切到普通标签页再选文件（携带当前所选账号）
  if (!isTabMode && chrome.runtime?.getURL) {
    const q = new URLSearchParams({ mode: 'tab', tab: 'settings', focus: 'backup' });
    if (view.account) q.set('account', view.account);
    window.open(chrome.runtime.getURL(`src/ui/popup.html?${q.toString()}`), '_blank');
    return;
  }
  $('backupFile').value = '';
  $('backupFile').click();
});

let pendingBackupImport = null;

function resetBackupConfirm() {
  pendingBackupImport = null;
  const row = $('backupConfirmRow');
  if (row) row.hidden = true;
}

async function runBackupImport(account, parsed, { allowMissingAccountId = false } = {}) {
  const status = $('backupStatus');
  const btn = $('backupImport');
  btn.disabled = true;
  status.textContent = '正在校验并恢复备份…';
  try {
    if (view.account !== account) return;
    const res = await call('importBackup', { account, backup: parsed, allowMissingAccountId }).catch((err) => ({ error: String(err?.message || err) }));
    if (view.account !== account) return;
    if (res?.needsConfirm) {
      status.textContent = '';
      view.inlineError = '';
      pendingBackupImport = { account, backup: parsed };
      $('backupConfirmText').textContent = res.error || '这份备份缺少账号 ID，确认合并到当前账号吗？';
      $('backupConfirmRow').hidden = false;
      return;
    }
    resetBackupConfirm();
    if (!res || res.error) {
      status.textContent = '';
      view.inlineError = res?.error || '恢复备份失败，请重试。';
      await render();
      return;
    }
    view.inlineError = '';
    const skipped = (res.inSkipped || 0) + (res.outSkipped || 0);
    status.textContent = `恢复完成：别人回我新增 ${res.inAdded} 条（共 ${res.inTotal} 条），我回别人新增 ${res.outAdded} 条（共 ${res.outTotal} 条）${res.settingsRestored ? '，设置已同步' : ''}${skipped ? `，跳过 ${skipped} 条无效记录` : ''}。`;
    await render();
  } finally {
    btn.disabled = false;
  }
}

$('backupFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const { account } = view;
  if (!account) return;
  resetBackupConfirm();
  const status = $('backupStatus');
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    status.textContent = '';
    view.inlineError = '备份文件不是有效的 JSON，无法恢复。';
    await render();
    return;
  }
  await runBackupImport(account, parsed);
});

$('backupConfirmOk').addEventListener('click', async () => {
  const pending = pendingBackupImport;
  if (!pending || pending.account !== view.account) return resetBackupConfirm();
  resetBackupConfirm();
  await runBackupImport(pending.account, pending.backup, { allowMissingAccountId: true });
});

$('backupConfirmCancel').addEventListener('click', () => {
  resetBackupConfirm();
  $('backupStatus').textContent = '已取消恢复备份。';
});

$('account').addEventListener('change', (e) => {
  view.selected = e.target.value || null;
  view.tab = null;
  view.open = null;
  resetAccountViewState();
  syncFilterBtns();
  render();
});

function syncFilterBtns() {
  const blueOn = Boolean(view.rules?.filterBlue);
  const mutualOn = Boolean(view.rules?.filterMutual);
  const fanOn = Boolean(view.rules?.filterFan);
  const blueBtn = $('blueOnly');
  if (blueBtn) {
    blueBtn.classList.toggle('on', blueOn);
    blueBtn.setAttribute('aria-pressed', String(blueOn));
    blueBtn.setAttribute('aria-label', blueOn ? '已启用蓝 V 筛选，点击取消' : '只看蓝 V 账号');
  }
  const mutualBtn = $('relMutual');
  if (mutualBtn) {
    mutualBtn.classList.toggle('on', mutualOn);
    mutualBtn.setAttribute('aria-pressed', String(mutualOn));
    mutualBtn.setAttribute('aria-label', mutualOn ? '已启用互关筛选，点击取消' : '只看互关账号');
  }
  const fanBtn = $('relFan');
  if (fanBtn) {
    fanBtn.classList.toggle('on', fanOn);
    fanBtn.setAttribute('aria-pressed', String(fanOn));
    fanBtn.setAttribute('aria-label', fanOn ? '已启用单向粉丝筛选，点击取消' : '只看单向粉丝');
  }
  const botBtn = $('excludeAi');
  if (botBtn) {
    const showBot = Boolean(view.rules?.showAiTag);
    const botOn = showBot && view.rules?.aiExcludeBoard !== false;
    const tipText = botOn ? '已排除 AI 账号（点击允许进榜）' : '未排除 AI 账号（点击从榜单与小药丸排除）';
    botBtn.hidden = !showBot;
    botBtn.classList.toggle('on', botOn);
    botBtn.setAttribute('aria-pressed', String(botOn));
    botBtn.setAttribute('aria-label', tipText);
    const botTip = $('excludeAiTip');
    if (botTip) botTip.textContent = tipText;
  }
}

$('blueOnly').addEventListener('click', () => {
  if (!view.rules) return;
  saveRules({ filterBlue: !view.rules.filterBlue });
});

$('relMutual').addEventListener('click', () => {
  if (!view.rules) return;
  saveRules({ filterMutual: !view.rules.filterMutual });
});

$('relFan').addEventListener('click', () => {
  if (!view.rules) return;
  saveRules({ filterFan: !view.rules.filterFan });
});

$('excludeAi').addEventListener('click', () => {
  if (!view.rules) return;
  saveRules({ aiExcludeBoard: !(view.rules.aiExcludeBoard !== false) });
});

$('keepExport').addEventListener('click', async () => {
  view.tab = 'settings';
  await render();
  $('exportBackupCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

// 初始化排期起止小时下拉选项（开始 00:00–23:00，结束按开始时间动态列出当天与次日整点）
$('scheduleStartHour').replaceChildren(
  ...Array.from({ length: 24 }, (_, h) => el('option', { value: String(h), textContent: `${pad(h)}:00` })),
);
syncScheduleEndOptions(DEFAULT_RULES.scheduleStartHour, DEFAULT_RULES.scheduleEndHour);
$('scheduleStartHour').addEventListener('change', (e) => {
  const start = Number(e.target.value);
  const curEnd = Number($('scheduleEndHour').value);
  const nextEnd = curEnd === start ? Math.min(24, start + 1) : curEnd;
  syncScheduleEndOptions(start, nextEnd);
  saveRules({ scheduleStartHour: start, ...(curEnd === start ? { scheduleEndHour: nextEnd } : {}) });
});
$('scheduleEndHour').addEventListener('change', (e) => {
  saveRules({ scheduleEndHour: Number(e.target.value) });
});
$('scheduleStepMin').addEventListener('change', (e) => {
  const raw = e.target.value.trim();
  const [lo, hi] = LIMITS.scheduleStepMin;
  const n = raw === '' ? DEFAULT_RULES.scheduleStepMin : Math.round(Number(raw));
  const step = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : DEFAULT_RULES.scheduleStepMin;
  e.target.value = String(step);
  saveRules({ scheduleStepMin: step });
});
$('addPriorityWindow').addEventListener('click', () => {
  if (!view.rules) return;
  const cur = Array.isArray(view.rules.schedulePriorityWindows) ? view.rules.schedulePriorityWindows : [];
  if (cur.length >= LIMITS.maxPriorityWindows) return;
  const next = pickNextPriorityPreset(cur, view.rules.scheduleStartHour, view.rules.scheduleEndHour);
  saveRules({ schedulePriorityWindows: [...cur, next] });
});

for (const k of SHOW_KEYS) {
  $(k)?.addEventListener('change', (e) => saveRules({ [k]: e.target.checked }));
}
$('viewsFormat').addEventListener('change', (e) => saveRules({ viewsFormat: e.target.value }));
$('aiHideHome').addEventListener('change', (e) => saveRules({ aiHideHome: e.target.checked }));
$('aiHideNotifications').addEventListener('change', (e) => saveRules({ aiHideNotifications: e.target.checked }));
$('aiHideReplies').addEventListener('change', (e) => saveRules({ aiHideReplies: e.target.checked }));
$('aiListSearch').addEventListener('input', renderAiTagList);
$('tapInEnabled').addEventListener('change', (e) => saveRules({ tapInEnabled: e.target.checked }));
$('tapOutEnabled').addEventListener('change', (e) => saveRules({ tapOutEnabled: e.target.checked }));
$('debugLog').addEventListener('change', (e) => saveRules({ debugLog: e.target.checked }));

$('debugLogExport').addEventListener('click', async () => {
  const btn = $('debugLogExport');
  const { account } = view;
  if (!account || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await call('exportDebugLogs', { account }).catch((e) => ({ error: String(e?.message || e) }));
    if (view.account !== account) return;
    if (!res || res.error) {
      view.inlineError = res?.error || '导出日志失败，请重试。';
      await render();
      return;
    }
    const json = JSON.stringify(res, null, 2);
    triggerDownload(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      `XYou日志_${view.handle || 'X'}_${dateStamp()}.json`,
    );
    $('debugLogStatus').textContent = res.count
      ? `已导出最近 ${res.retentionHours} 小时内的 ${res.count} 条调试日志。`
      : '已导出（当前暂无调试日志，请先开启「记录调试日志」开关）。';
  } finally {
    btn.disabled = false;
  }
});

$('debugLogClear').addEventListener('click', async () => {
  const btn = $('debugLogClear');
  const { account } = view;
  if (!account || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await call('clearDebugLogs', { account }).catch((e) => ({ error: String(e?.message || e) }));
    if (view.account !== account) return;
    if (!res || res.error) {
      view.inlineError = res?.error || '清空日志失败，请重试。';
      await render();
      return;
    }
    $('debugLogStatus').textContent = '已清空该账号的调试日志。';
  } finally {
    btn.disabled = false;
  }
});

$('bindBtn').addEventListener('click', async () => {
  const button = $('bindBtn');
  button.disabled = true;
  try {
    const result = await call('setAccountEnabled', { enabled: true, userId: view.activationUserId }).catch((e) => ({ error: String(e?.message || e) }));
    if (!result || result.error) {
      view.inlineError = result?.error || '开启账号失败，请重试。';
      await render();
      return;
    }
    Object.assign(view, { selected: result.account, tab: null, open: null });
    await render();
  } finally {
    button.disabled = false;
  }
});

$('version').textContent = `v${chrome.runtime.getManifest().version}`;

let redrawTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !Object.keys(changes).some((k) => STORAGE_WATCH.test(k))) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(render, 200);
});
render().then(() => {
  if (params.get('focus') === 'backup' && view.account) {
    $('backupStatus').textContent = '已在新标签页打开，点击「恢复备份」选择 JSON 文件即可。';
    $('exportBackupCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('backupImport')?.focus();
  }
});
