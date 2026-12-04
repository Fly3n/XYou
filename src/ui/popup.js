// 弹窗：榜单页、设置页。只和后台通信，不直接发任何 X 请求。
import {
  COLORS, LIMITS, DEFAULT_RULES, KEEP_DAYS, WARN_DAYS, DAY_MS,
  colorOf,
} from '../rank.js';
import {
  COLOR_NAMES, SHOW_KEYS, STORAGE_WATCH,
  pad, fmtDay, fmtShortDay, fmtTime, fullTime, windowLabel,
  jobText, readSummary, formatDurationLabel, suggestFetchWindow, stepRuleValue,
  fmtCompactTime, latestOf, inTaskPhase, inIncStatusText, outTaskState,
  profileUrl, displayHandle,
  buildCsv, buildBoardExportRows, buildAllExportRows,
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
  tab: ['board', 'settings'].includes(params.get('tab')) ? params.get('tab') : null,
  rows: [],
  rules: null,
  eventCount: 0,
  people: 0,
  replies: 0,
  tiersKey: '',
  open: null,
  detail: null,
  outCountable: false,
  fetchTouched: false,
  onboardDismissed: false,
  inlineError: '',
};

function el(tag, props = {}, children = []) {
  const { dataset, ...rest } = props;
  const n = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(n.dataset, dataset);
  n.append(...children);
  return n;
}

function banners(items) {
  $('banners').replaceChildren(...items.map(({ kind, text, onClose }) => {
    const children = [el('span', { textContent: text })];
    if (onClose) {
      const btn = el('button', { type: 'button', className: 'icon-close', title: '关闭提示', textContent: '×' });
      btn.addEventListener('click', onClose);
      children.push(btn);
    }
    return el('div', { className: `banner ${kind}` }, children);
  }));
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
function detailRow() {
  const d = view.detail;
  if (!d) return el('li', { className: 'detail hint', textContent: '读取中…' });
  if (d.error) return el('li', { className: 'detail hint', textContent: '读取明细失败，收起后再试。' });
  return el('li', { className: 'detail reply-columns' }, [
    replyColumn('他回我', d),
    replyColumn('我回他', d.outbound, view.outCountable),
  ]);
}

function renderBoardSummary(q, matchedCount) {
  const bar = $('boardSummary');
  if (!view.rules) {
    bar.hidden = true;
    return;
  }
  const label = windowLabel(view.rules.windowDays);
  const base = `最近${label} · ${view.people} 人回复 ${view.replies} 次 · 上榜 ${view.rows.length} 人`;
  $('boardHint').textContent = q ? `${base} · 匹配 ${matchedCount} 人` : base;
  bar.hidden = !view.eventCount;
}

function renderList() {
  const { eventCount } = view;
  const q = $('search').value.trim().toLowerCase().replace(/^@/, '');
  const rows = q ? view.rows.filter((r) => `${r.handle || ''} ${r.name || ''} ${r.actor_id || ''}`.toLowerCase().includes(q)) : view.rows;
  renderBoardSummary(q, rows.length);
  const empty = !eventCount
    ? '还没有数据，刷一下 X 通知页即可旁听收集，或在「设置」手动补读'
    : q
      ? '榜上没有匹配的人'
      : `这个范围内还没有人回复我 ${view.rules.minCount} 次及以上`;
  $('list').replaceChildren(
    ...(rows.length
      ? rows.flatMap((r) => {
          const isOpen = view.open === r.actor_id;
          const rankClass = r.rank <= 3 ? `rank top${r.rank}` : 'rank';
          const subId = displayHandle(r.actor_id, r.handle);
          return [
            el('li', { className: 'person', title: '点开看双方的回复记录', dataset: { actor: r.actor_id } }, [
              el('span', { className: rankClass, textContent: r.rank }),
              // 只有头像是去他主页的链接，这一行其他地方点了都是展开回复列表
              el('a', {
                className: 'avatar',
                href: profileUrl(r.actor_id, r.handle),
                target: '_blank',
                rel: 'noreferrer',
                title: `打开 ${subId} 的主页`,
              }, [makeAvatar(r)]),
              el('div', { className: 'who' }, [
                el('span', { className: 'name', textContent: r.name }),
                el('span', { className: 'sub', textContent: `${subId} · 最近 ${fmtTime(r.last)}` }),
              ]),
              ...(view.outCountable
                ? [el('span', { className: `mine${r.replied ? '' : ' zero'}`, title: '同一范围内，本机已读取的直接评论次数', textContent: `我回 ${r.replied}` })]
                : [el('span', { className: 'mine zero', textContent: '我回 —' })]),
              el('span', { className: 'chip', dataset: { xirC: r.color }, title: '榜单范围内他在我的帖子下回复我几次，颜色和时间线标签一致', textContent: `${r.count} 次` }),
              el('span', { className: 'chev', textContent: isOpen ? '▾' : '▸', ariaHidden: 'true' }),
            ]),
            ...(isOpen ? [detailRow()] : []),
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

const saveRules = (patch) => act('setSettings', { patch });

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

// ---------- 内联二次确认（彻底取代原生 confirm / alert） ----------

function bindInlineConfirm(triggerId, confirmId, cancelId, onConfirm) {
  const trigger = $(triggerId);
  const okBtn = $(confirmId);
  const cancelBtn = $(cancelId);
  let timer = null;
  const reset = () => {
    clearTimeout(timer);
    timer = null;
    trigger.hidden = false;
    okBtn.hidden = true;
    cancelBtn.hidden = true;
  };
  trigger.addEventListener('click', () => {
    trigger.hidden = true;
    okBtn.hidden = false;
    cancelBtn.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(reset, 5000);
  });
  cancelBtn.addEventListener('click', reset);
  okBtn.addEventListener('click', async () => {
    reset();
    await onConfirm();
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
  const g = await call('getState');
  if (!g || g.error || !g.accounts) {
    document.body.classList.add('is-bind');
    return banners([{ kind: 'err', text: g?.error || '无法连接插件后台，请刷新扩展后重试。' }]);
  }
  renderAccountPicker(g);
  if (!view.account) {
    const items = [];
    if (g.stalePage) items.push({ kind: 'info', text: '插件已更新，请刷新当前 X 页面后生效。' });
    if (view.inlineError) items.push({ kind: 'err', text: view.inlineError, onClose: () => { view.inlineError = ''; render(); } });
    return banners(items);
  }

  const { handle, userId } = g.accounts[view.account];
  const disableAccount = $('disableAccount');
  disableAccount.textContent = `关闭 ${handle ? `@${handle}` : `用户 ID ${userId}`} 的 XYou`;
  disableAccount.dataset.account = view.account;

  const s = await call('getAccountState', { account: view.account });
  if (s.error) return banners([{ kind: 'warn', text: s.error }]);
  const rules = s.settings;
  const isSession = g.online.includes(view.account);
  const isVisibleSession = Array.isArray(g.visibleOnline) ? g.visibleOnline.includes(view.account) : isSession;
  renderBanners(s, { isSession, stalePage: !!g.stalePage });
  renderTabs(s);

  const outState = outTaskState(s.cursor.out);
  await renderBoardPage(s, rules, { handle, isSession, outState });
  renderDataSettings(s, rules, { isSession, isVisibleSession, outState });
  renderRuleSettings(rules);
}

/** 账号下拉与「开启 X 友」引导；决定 view.account。 */
function renderAccountPicker(g) {
  const handles = Object.keys(g.accounts);
  const inactivePage = !!g.active && !g.active.account;
  if (view.selected === undefined || (view.selected ? !g.accounts[view.selected] : !inactivePage)) {
    view.selected = g.active?.account || (inactivePage ? null : handles[0] || null);
  }
  if (view.account !== view.selected) {
    $('updateStatus').textContent = '';
    $('updateOutStatus').textContent = '';
    $('clearStatus').textContent = '';
    $('backupStatus').textContent = '';
    view.fetchTouched = false;
    view.inlineError = '';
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

function renderBanners(s, { isSession, stalePage }) {
  const items = [];
  if (stalePage) items.push({ kind: 'info', text: '插件已更新，请刷新当前 X 页面后生效。' });
  if (!isSession) items.push({ kind: 'warn', text: '此账号暂无已连接的 X 页面。打开该账号的 X 页面即可旁听收集或手动补读。' });
  if (s.domWarning) items.push({ kind: 'warn', text: 'X 页面结构可能变了，暂时无法显示时间线标签。' });
  if (s.alert) {
    const canDismiss = !s.cursor?.circuitBroken;
    items.push({
      kind: 'err',
      text: `${fmtTime(s.alert.at)} ${s.alert.message}`,
      ...(canDismiss ? { onClose: () => act('dismissAlert') } : {}),
    });
  }
  if (view.inlineError) {
    items.push({ kind: 'err', text: view.inlineError, onClose: () => { view.inlineError = ''; render(); } });
  }
  banners(items);
}

function renderTabs(s) {
  view.tab ??= s.db.in.count || s.job ? 'board' : 'settings';
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.tab === view.tab);
  $('view-board').hidden = view.tab !== 'board';
  $('view-settings').hidden = view.tab !== 'settings';
}

/** 榜单页：引导卡、汇总条、保存期限提示、任务状态行与名单。 */
async function renderBoardPage(s, rules, { handle, isSession, outState }) {
  const { rows, people, replies } = await call('getBoard', { account: view.account });
  const out = s.cursor.out;
  const outHasData = s.db.out.count > 0 || !!out?.lastAt;
  Object.assign(view, { rows, people, replies, rules, eventCount: s.db.in.count, outCountable: outHasData });

  $('onboardCard').hidden = view.onboardDismissed || s.db.in.count > 0;

  // 保存期限：最早的数据存满 80 天时挂红字提示先导出；合并清理与覆盖起始提示
  const oldest = Math.min(s.db.in.from ?? Infinity, s.db.out.from ?? Infinity);
  const age = Number.isFinite(oldest) ? (Date.now() - oldest) / DAY_MS : 0;
  const warn = !s.cursor.prunedAt && age >= WARN_DAYS;
  $('keepWarn').hidden = !warn;
  if (warn) $('keepWarnText').textContent = `本机最早数据为 ${fmtDay(oldest)}，约 ${Math.max(0, Math.ceil(KEEP_DAYS - age))} 天后自动清理（保留最近 3 个月），需要留底请先导出。`;

  const metaParts = [];
  const inOldest = s.db.in.from;
  if (inOldest && inOldest > Date.now() - rules.windowDays * DAY_MS + DAY_MS) {
    metaParts.push(`最早数据始于 ${fmtDay(inOldest)}`);
  }
  if (s.cursor.prunedAt) metaParts.push('仅保留最近 3 个月数据');
  $('boardMeta').textContent = metaParts.join(' · ');
  $('boardMeta').hidden = !metaParts.length;

  // 「我回别人」提示与直达回复页链接
  const { progress: outProgress, error: outBad } = outState;
  $('outIssue').textContent = outBad + (out?.limitReached && out?.attemptCoverTs ? ` 实际最早读到 ${fmtDay(out.attemptCoverTs)}。` : '');
  $('outIssue').hidden = !outBad;
  view.handle = handle;
  const outLink = $('outRepliesLink');
  outLink.hidden = !(isSession && out?.status === 'need_tpl' && /^[A-Za-z0-9_]{1,15}$/.test(handle || ''));
  if (!outLink.hidden) outLink.href = `https://x.com/${handle}/with_replies`;
  $('outLine').textContent = outProgress || outBad ? `我回别人 · ${outProgress}${outBad}` : '';
  $('outLine').hidden = !$('outLine').textContent;
  $('outNotice').hidden = $('outIssue').hidden && outLink.hidden;

  $('window').value = String(rules.windowDays);
  $('exportBoard').disabled = !rows.length;
  $('exportAll').disabled = !s.db.in.count && !s.db.out.count;

  const job = s.job;
  const unfinishedJob = job && job.status !== 'done';
  const incText = inIncStatusText(s.cursor);
  $('jobLine').textContent = unfinishedJob
    ? `别人回我 · ${jobText(job)}`
    : incText;
  $('jobLine').hidden = !$('jobLine').textContent;

  await loadDetail();
  renderList();
}

/** 设置页「数据」与「页面显示」区。 */
function renderDataSettings(s, rules, { isSession, isVisibleSession, outState }) {
  const out = s.cursor.out;
  const lbIn = s.cursor.lastBackfill;
  const job = s.job;
  const incText = inIncStatusText(s.cursor);
  const showJobStatus = (job && job.status !== 'done') || !!incText;
  const needInTpl = !!(job?.needTpl || s.cursor.incNeedTpl);

  $('jobStatus').hidden = !showJobStatus;
  if (job && job.status !== 'done') $('jobStatus').textContent = jobText(job);
  else if (incText) $('jobStatus').textContent = incText;
  $('inNotificationsLink').hidden = !needInTpl;
  $('pause').hidden = !(job && ['running', 'waiting_tab'].includes(job.status)) && !(job && job.status === 'paused' && job.auto);
  $('resume').hidden = !(job && (job.status === 'error' || (job.status === 'paused' && !job.auto)));
  $('jobControls').hidden = $('jobStatus').hidden && $('inNotificationsLink').hidden;

  const inPhase = inTaskPhase(job, s.cursor);
  $('resume').disabled = !isVisibleSession;

  const inboundAt = s.cursor.inLastReadAt ?? s.cursor.lastIncrementalAt;
  const inboundTapAt = s.cursor.inLastTapAt || null;
  const outboundAt = out?.lastReadAt ?? out?.lastAt;
  const outboundTapAt = s.cursor.outLastTapAt || null;
  const inTapTag = { All: '全部', Mentions: '提及', Verified: '已认证' }[s.cursor.inLastTapCounts?.timeline] || '';
  const outTapTag = s.cursor.outLastTapCounts?.source === 'replies_timeline' ? '回复栏' : s.cursor.outLastTapCounts?.source === 'create_tweet' ? '发帖' : '';
  $('inLastAt').textContent = inboundTapAt ? fmtCompactTime(inboundTapAt) : '暂无旁听';
  $('outLastAt').textContent = outboundTapAt ? fmtCompactTime(outboundTapAt) : '暂无旁听';
  $('inReadSummary').textContent = inboundTapAt
    ? `${inTapTag ? `${inTapTag} · ` : ''}${readSummary(inboundTapAt, s.cursor.inLastTapCounts, true)}`
    : '暂无记录';
  $('outReadSummary').textContent = outboundTapAt
    ? `${outTapTag ? `${outTapTag} · ` : ''}${readSummary(outboundTapAt, s.cursor.outLastTapCounts, true)}`
    : '暂无记录';
  $('manualInSummary').textContent = inboundAt ? readSummary(inboundAt, s.cursor.inLastReadCounts, true) : '暂无记录';
  $('manualOutSummary').textContent = outboundAt ? readSummary(outboundAt, out?.lastReadCounts, true) : '暂无记录';

  const suggest = suggestFetchWindow(latestOf(inboundAt, inboundTapAt, outboundAt, outboundTapAt));
  $('fetchSuggest').textContent = suggest.note;
  if (!view.fetchTouched) {
    $('fetchUnit').value = suggest.unit;
    $('fetchAmount').max = suggest.unit === 'd' ? '15' : '24';
    setValue($('fetchAmount'), suggest.amount);
  }

  const visHint = $('fetchVisibilityHint');
  if (isSession && !isVisibleSession) {
    visHint.textContent = '请先切回此账号的 X 页面（当前在后台标签页），再点击手动补读。';
    visHint.hidden = false;
  } else {
    visHint.hidden = true;
  }

  const inLastLabel = lbIn?.hours ? formatDurationLabel(lbIn.hours) : lbIn?.rangeDays ? `${lbIn.rangeDays} 天` : '';
  const outLastLabel = out?.lastFullHours ? formatDurationLabel(out.lastFullHours) : out?.lastFullDays ? `${out.lastFullDays} 天` : '';
  renderDataStatus('coverage', s.db.in, lbIn?.finishedAt, inLastLabel, inboundAt, s.cursor.inLastReadCounts, inboundTapAt, s.cursor.inLastTapCounts);
  renderDataStatus('outStatus', s.db.out, out?.lastFullAt, outLastLabel, outboundAt, out?.lastReadCounts, outboundTapAt, s.cursor.outLastTapCounts);

  navigator.storage?.estimate?.().then(
    (e) => ($('storage').textContent = `本机共存 ${s.db.in.count + s.db.out.count} 条回复，插件数据约占 ${(e.usage / 1048576).toFixed(1)} MB。只保留最近 3 个月。`),
    () => {},
  );

  $('tapInEnabled').checked = rules.tapInEnabled;
  $('tapOutEnabled').checked = rules.tapOutEnabled;
  $('fetchInBtn').disabled = !isVisibleSession || !!inPhase || updatingNow;
  $('fetchInBtn').textContent = updatingNow ? '补读中…' : inPhase ? `别人回我（${inPhase}）` : '补读 [别人回我]';
  $('fetchOutBtn').disabled = !isVisibleSession || outState.pending || updatingOutNow;
  $('fetchOutBtn').textContent = updatingOutNow ? '补读中…' : outState.phase ? `我回别人（${outState.phase}）` : '补读 [我回别人]';

  for (const k of SHOW_KEYS) {
    const box = $(k);
    if (box) box.checked = rules[k];
  }
}

function renderRuleSettings(rules) {
  setValue($('topN'), rules.topN);
  setValue($('minCount'), rules.minCount);
  renderTiers(rules);
}

function renderDataStatus(id, data, initializedAt, spanLabel, readAt, counts, tapAt, tapCounts) {
  const fields = [
    ['本机条数', `${data.count} 条`],
    ['记录日期', data.count ? `${fmtShortDay(data.from)} – ${fmtShortDay(data.to)}` : '暂无记录'],
    ['上次补读', initializedAt ? `${fmtTime(initializedAt)}${spanLabel ? `（${spanLabel}）` : ''}` : '未补读'],
    ['上次手动补读', readSummary(readAt, counts)],
  ];
  if (tapAt) fields.push(['上次旁听', readSummary(tapAt, tapCounts)]);
  renderFields(id, fields);
}

function renderFields(id, fields) {
  $(id).replaceChildren(...fields.flatMap(([label, value]) => [
    el('dt', { textContent: label }),
    el('dd', { textContent: value }),
  ]));
}

async function act(type, extra) {
  const r = await call(type, { account: view.account, ...extra });
  view.inlineError = r?.error || '';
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

function readSelectedHours() {
  const unit = $('fetchUnit').value === 'd' ? 'd' : 'h';
  const max = unit === 'd' ? 15 : 24;
  const raw = Math.round(Number($('fetchAmount').value));
  const clamped = Number.isFinite(raw) ? Math.min(max, Math.max(1, raw)) : 1;
  $('fetchAmount').value = String(clamped);
  return unit === 'd' ? clamped * 24 : clamped;
}
$('fetchUnit').addEventListener('change', () => {
  view.fetchTouched = true;
  const max = $('fetchUnit').value === 'd' ? 15 : 24;
  $('fetchAmount').max = String(max);
  readSelectedHours();
});
$('fetchAmount').addEventListener('change', () => {
  view.fetchTouched = true;
  readSelectedHours();
});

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

bindInlineConfirm('reset', 'resetConfirm', 'resetCancel', async () => {
  const { topN, minCount, tiers, baseColor } = DEFAULT_RULES;
  await saveRules({ topN, minCount, tiers, baseColor });
});

bindInlineConfirm('clear', 'clearConfirm', 'clearCancel', async () => {
  const r = await act('clearData');
  $('clearStatus').textContent = r?.error ? '' : '已清空该账号的本机数据。';
});

bindInlineConfirm('disableAccount', 'disableConfirm', 'disableCancel', async () => {
  const button = $('disableAccount');
  const { account } = button.dataset;
  if (!account) return;
  button.disabled = true;
  try {
    const result = await call('setAccountEnabled', { enabled: false, account });
    if (result?.error) {
      view.inlineError = result.error;
      await render();
      return;
    }
    if (view.selected === account) Object.assign(view, { selected: undefined, tab: null, open: null });
    await render();
  } finally {
    button.disabled = false;
  }
});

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

function downloadCsv(name, lines) {
  const csv = buildCsv(lines);
  triggerDownload(
    new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    `${name}_${view.handle || 'X'}_${dateStamp()}.csv`,
  );
}

$('exportBoard').addEventListener('click', () => {
  downloadCsv(`回复榜_${view.rules.windowDays}天`, buildBoardExportRows(view.rows, view.outCountable));
  $('backupStatus').textContent = `已导出当前榜单（${view.rows.length} 人）。`;
});

$('exportAll').addEventListener('click', async () => {
  const { account } = view;
  const { inbound, out: outAll } = await call('exportAll', { account });
  if (view.account !== account || !Array.isArray(inbound) || !Array.isArray(outAll)) return;
  const rows = buildAllExportRows(inbound, outAll);
  downloadCsv('全量数据', rows);
  $('backupStatus').textContent = `已导出全量 CSV（共 ${rows.length - 1} 条）。`;
});

$('backupExport').addEventListener('click', async () => {
  const { account } = view;
  const res = await call('exportBackup', { account });
  if (view.account !== account) return;
  if (res?.error) {
    view.inlineError = res.error;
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
});

$('backupImport').addEventListener('click', () => {
  // Chrome 扩展弹窗打开系统文件选择器会失焦自动关闭，先切到普通标签页再选文件
  if (!isTabMode && chrome.runtime?.getURL) {
    window.open(chrome.runtime.getURL('src/ui/popup.html?mode=tab&tab=settings&focus=backup'), '_blank');
    return;
  }
  $('backupFile').value = '';
  $('backupFile').click();
});

$('backupFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const { account } = view;
  const status = $('backupStatus');
  status.textContent = '正在校验并恢复备份…';
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    status.textContent = '';
    view.inlineError = '备份文件不是有效的 JSON，无法恢复。';
    await render();
    return;
  }
  const res = await call('importBackup', { account, backup: parsed });
  if (view.account !== account) return;
  if (res?.error) {
    status.textContent = '';
    view.inlineError = res.error;
    await render();
    return;
  }
  view.inlineError = '';
  status.textContent = `恢复完成：别人回我新增 ${res.inAdded} 条（共 ${res.inTotal} 条），我回别人新增 ${res.outAdded} 条（共 ${res.outTotal} 条）${res.settingsRestored ? '，设置已同步' : ''}。`;
  await render();
});

$('account').addEventListener('change', (e) => {
  view.selected = e.target.value || null;
  view.tab = null;
  view.open = null;
  view.fetchTouched = false;
  render();
});

let updatingNow = false;
let updatingOutNow = false;
async function runManualFetch({ buttonId, statusId, isBusy, setBusy, rpc, okText }) {
  const button = $(buttonId);
  const { account } = view;
  const status = $(statusId);
  if (isBusy() || button.disabled) return;
  const hours = readSelectedHours();
  setBusy(true);
  button.disabled = true;
  button.textContent = '补读中…';
  button.setAttribute('aria-busy', 'true');
  status.textContent = `正在补读最近 ${formatDurationLabel(hours)}…`;
  const visible = new Promise((resolve) => setTimeout(resolve, 600));
  let message;
  try {
    const result = await call(rpc, { account, hours });
    if (result?.ok) {
      message = okText(hours);
    } else {
      message = result?.error || result?.message || '未收到本次补读结果，请重新加载扩展再试。';
    }
  } catch {
    message = '未能确认补读结果，请重新加载扩展再试。';
  } finally {
    await visible;
    if (view.account === account) status.textContent = message;
    button.removeAttribute('aria-busy');
    setBusy(false);
    await render();
  }
}

$('fetchInBtn').addEventListener('click', () => runManualFetch({
  buttonId: 'fetchInBtn',
  statusId: 'updateStatus',
  isBusy: () => updatingNow,
  setBusy: (v) => { updatingNow = v; },
  rpc: 'manualFetchIn',
  okText: (h) => h > 24 ? `已启动别人回我补读（最近 ${formatDurationLabel(h)}）。` : `别人回我已补读完成（最近 ${formatDurationLabel(h)}）。`,
}));
$('fetchOutBtn').addEventListener('click', () => runManualFetch({
  buttonId: 'fetchOutBtn',
  statusId: 'updateOutStatus',
  isBusy: () => updatingOutNow,
  setBusy: (v) => { updatingOutNow = v; },
  rpc: 'manualFetchOut',
  okText: (h) => `已启动我回别人补读（最近 ${formatDurationLabel(h)}）。`,
}));
$('keepExport').addEventListener('click', async () => {
  view.tab = 'settings';
  await render();
  $('exportBackupCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
$('pause').addEventListener('click', () => act('pauseJob'));
$('resume').addEventListener('click', () => act('resumeJob'));
for (const k of SHOW_KEYS) {
  $(k)?.addEventListener('change', (e) => saveRules(
    k === 'showRank' ? { showRank: e.target.checked, showOut: e.target.checked } : { [k]: e.target.checked },
  ));
}
$('tapInEnabled').addEventListener('change', (e) => saveRules({ tapInEnabled: e.target.checked }));
$('tapOutEnabled').addEventListener('change', (e) => saveRules({ tapOutEnabled: e.target.checked }));

$('bindBtn').addEventListener('click', async () => {
  const button = $('bindBtn');
  button.disabled = true;
  try {
    const result = await call('setAccountEnabled', { enabled: true, userId: view.activationUserId });
    if (result?.error) {
      view.inlineError = result.error;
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
