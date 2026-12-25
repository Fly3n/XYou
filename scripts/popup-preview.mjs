#!/usr/bin/env node
// 开发与演示用预览服务：仅监听 127.0.0.1，读取真实 popup.html 并注入全虚构模拟数据，
// 同时提供 /demo/feed（时间线小药丸演示）与 /demo/schedule（排期弹窗演示），供日常开发、录屏与生成展示图共用。

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEMO_ACCOUNT, DEMO_FEED_ITEMS, buildDemoRecords, buildDemoAiTags, buildDemoUserMeta } from './demo-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ROOT = path.join(ROOT, 'src');
const ICONS_ROOT = path.join(ROOT, 'icons');
const DEFAULT_PORT = 17322;

const MIME = {
  '.html': 'text/html;charset=utf-8',
  '.js': 'application/javascript;charset=utf-8',
  '.css': 'text/css;charset=utf-8',
  '.json': 'application/json;charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildMockShim(version) {
  const now = Date.now();
  const { inbound, outbound } = buildDemoRecords(now);
  const aiTags = buildDemoAiTags(now);
  const userMeta = buildDemoUserMeta(now);
  const initialData = JSON.stringify({
    now,
    accountKey: DEMO_ACCOUNT.accountKey,
    userId: DEMO_ACCOUNT.userId,
    handle: DEMO_ACCOUNT.handle,
    inbound,
    outbound,
    aiTags,
    userMeta,
  });

  return `<script type="module">
import { cleanRules, DEFAULT_RULES, ranking, repliesOf, WINDOWS } from '../rank.js';

const DEMO = ${initialData};
const NOW = DEMO.now;
const accountKey = DEMO.accountKey;
const state = {
  accounts: {
    [accountKey]: { handle: DEMO.handle, userId: DEMO.userId, enabled: true, activation: 1 },
  },
  settings: {
    [accountKey]: { ...DEFAULT_RULES, showAiTag: true, showVelocity: true },
  },
  aiTags: {
    [accountKey]: { ...DEMO.aiTags },
  },
  inbound: DEMO.inbound,
  outbound: DEMO.outbound,
  cursor: {
    [accountKey]: {
      inLastTapAt: NOW - 12 * 60_000,
      inLastTapCounts: { read: 18, added: 2, timeline: 'All' },
      outLastTapAt: NOW - 19 * 60_000,
      outLastTapCounts: { read: 9, added: 1, source: 'replies_timeline' },
    },
  },
};

const listeners = new Set();
const span = (rows) => rows.reduce((d, e) => ({ count: d.count + 1, from: Math.min(d.from ?? e.created_at, e.created_at), to: Math.max(d.to ?? e.created_at, e.created_at) }), { count: 0, from: null, to: null });

window.chrome = {
  runtime: {
    getManifest: () => ({ version: ${JSON.stringify(version)} }),
    async sendMessage(msg) {
      const account = msg.account || accountKey;
      const settings = state.settings[account] || { ...DEFAULT_RULES };
      const cur = state.cursor[account] || {};
      switch (msg.type) {
        case 'getState':
          return { accounts: state.accounts, active: { userId: DEMO.userId, handle: DEMO.handle, account: accountKey }, online: [accountKey], stalePage: false };
        case 'dismissAlert':
          return { ok: true };
        case 'getAccountState':
          return { settings, cursor: cur, alert: null, aiTags: state.aiTags[account] || {}, db: { in: span(state.inbound), out: span(state.outbound) }, domWarning: null };
        case 'getBoard': {
          const tags = state.aiTags[account] || {};
          const excluded = settings.showAiTag && settings.aiExcludeBoard && Object.keys(tags).length ? new Set(Object.keys(tags)) : null;
          return ranking(state.inbound, settings, NOW, state.outbound, true, excluded, { userMeta: DEMO.userMeta });
        }
        case 'setAiTag': {
          const tags = state.aiTags[account] || (state.aiTags[account] = {});
          const uid = String(msg.targetUserId || '');
          const nextTagged = typeof msg.tagged === 'boolean' ? msg.tagged : !tags[uid];
          if (nextTagged && uid) {
            tags[uid] = { userId: uid, handle: msg.handle || tags[uid]?.handle || '', name: msg.name || tags[uid]?.name || msg.handle || '', taggedAt: Date.now() };
          } else if (uid) {
            delete tags[uid];
          }
          for (const fn of listeners) fn({ [\`aiTags:\${account}\`]: { newValue: tags } }, 'local');
          return { ok: true, tagged: nextTagged, aiTags: tags };
        }
        case 'getReplies':
          return repliesOf(state.inbound, msg.actorId, settings, NOW, 50, state.outbound);
        case 'exportBackup':
          return {
            format: 'xyou-backup',
            version: 1,
            exportedAt: Date.now(),
            account: { userId: DEMO.userId, handle: DEMO.handle },
            settings,
            aiTags: state.aiTags[account] || {},
            inbound: state.inbound,
            out: state.outbound,
          };
        case 'importBackup': {
          const b = msg.backup;
          if (!b || b.format !== 'xyou-backup' || b.version !== 1 || !Array.isArray(b.inbound) || !Array.isArray(b.out)) {
            return { error: '备份文件格式不正确，请选择 XYou 导出的 JSON 备份文件。' };
          }
          return { ok: true, inTotal: b.inbound.length, inAdded: 0, outTotal: b.out.length, outAdded: 0, settingsRestored: !!b.settings };
        }
        case 'exportDebugLogs':
          return {
            format: 'xyou-debug-logs',
            version: 1,
            exportedAt: Date.now(),
            exportedAtISO: new Date().toISOString(),
            retentionHours: 72,
            account: { id: account, userId: DEMO.userId, handle: DEMO.handle },
            settings,
            cursor: cur,
            lastPostAt: null,
            scheduledSummary: null,
            count: 0,
            logs: [],
          };
        case 'clearDebugLogs':
          return { ok: true };
        case 'setSettings': {
          if ('windowDays' in msg.patch && !WINDOWS.includes(msg.patch.windowDays)) return { error: '无效的榜单范围' };
          const merged = { ...settings, ...msg.patch };
          state.settings[account] = cleanRules(merged);
          for (const fn of listeners) fn({ [\`settings:\${account}\`]: { newValue: state.settings[account] } }, 'local');
          return { ok: true };
        }
        default:
          return { ok: true };
      }
    },
  },
  storage: {
    onChanged: { addListener: (fn) => listeners.add(fn) },
  },
};
</script>`;
}

const BADGE_ICON_RANK = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1" y="9" width="3.2" height="6" rx="0.8"/><rect x="6.4" y="4" width="3.2" height="11" rx="0.8"/><rect x="11.8" y="6.5" width="3.2" height="8.5" rx="0.8"/></svg>';
const BADGE_ICON_IN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5h11A1.5 1.5 0 0 1 15 4v6.5A1.5 1.5 0 0 1 13.5 12H6.6L3.2 14.7A.45.45 0 0 1 2.5 14.35V12H2.5A1.5 1.5 0 0 1 1 10.5V4A1.5 1.5 0 0 1 2.5 2.5Z"/></svg>';
const BADGE_ICON_OUT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 2.6a.6.6 0 0 1 .85-.54l11.4 5.4a.6.6 0 0 1 0 1.08l-11.4 5.4A.6.6 0 0 1 2 13.4V9.4l7.2-1.4L2 6.6V2.6Z"/></svg>';

const ICON_REPLY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M1.751 10c0-4.42 3.584-8 8.005-8h4.366c4.49 0 8.129 3.64 8.129 8.13 0 2.96-1.607 5.68-4.196 7.11l-8.054 4.46v-3.69h-.067c-4.49.1-8.183-3.51-8.183-8.01zm8.005-6c-3.317 0-6.005 2.69-6.005 6 0 3.37 2.77 6.08 6.138 6.01l.351-.01h1.761v2.3l5.087-2.81c1.951-1.08 3.163-3.13 3.163-5.36 0-3.39-2.744-6.13-6.129-6.13H9.756z"/></svg>';
const ICON_REPOST = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4.5 3.88l4.432 4.14-1.364 1.46L5.5 7.55V16c0 1.1.896 2 2 2H13v2H7.5c-2.209 0-4-1.79-4-4V7.55L1.432 9.48.068 8.02 4.5 3.88zM16.5 6H11V4h5.5c2.209 0 4 1.79 4 4v8.45l2.068-1.93 1.364 1.46-4.432 4.14-4.432-4.14 1.364-1.46 2.068 1.93V8c0-1.1-.896-2-2-2z"/></svg>';
const ICON_LIKE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M16.697 5.5c-1.222-.06-2.679.51-3.89 2.16l-.805 1.09-.806-1.09C9.984 6.01 8.526 5.44 7.304 5.5c-1.243.07-2.349.78-2.91 1.91-.552 1.12-.633 2.78.479 4.82 1.074 1.97 3.257 4.27 7.129 6.61 3.87-2.34 6.052-4.64 7.126-6.61 1.111-2.04 1.03-3.7.477-4.82-.561-1.13-1.666-1.84-2.908-1.91zm4.187 7.69c-1.351 2.48-4.001 5.12-8.379 7.67l-.503.3-.504-.3c-4.379-2.55-7.029-5.19-8.382-7.67-1.36-2.5-1.41-4.86-.514-6.67.887-1.79 2.647-2.91 4.601-3.01 1.651-.09 3.368.56 4.798 2.01 1.429-1.45 3.146-2.1 4.796-2.01 1.954.1 3.714 1.22 4.601 3.01.896 1.81.846 4.17-.514 6.67z"/></svg>';
const ICON_VIEW = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z"/></svg>';

function renderDemoFeedHtml(theme = 'dark') {
  const isDark = theme !== 'light';
  const cards = DEMO_FEED_ITEMS.map((item) => {
    const badge = item.rank != null
      ? `<span class="xir-badge" data-xir-c="${escHtml(item.color)}">
            <span class="xir-rank">${BADGE_ICON_RANK}${item.rank}</span>
            ${BADGE_ICON_IN}${item.user.inCount}
            <span class="xir-out">${BADGE_ICON_OUT}${item.user.outCount}</span>
          </span>`
      : '';
    const relChip = item.user.rel === 'mutual'
      ? '<span class="xir-chip" data-xir-k="mutual" title="互相关注">互</span>'
      : item.user.rel === 'fan'
        ? '<span class="xir-chip" data-xir-k="fan" title="对方关注了你">粉</span>'
        : '';
    const meChip = item.isMineRoot
      ? '<span class="xir-chip" data-xir-k="me" title="回复在你的帖子下">M</span>'
      : '';
    const aiChip = item.isAi
      ? '<span class="xir-chip xir-ai-chip" data-xir-k="ai" title="已手动标记为 AI 账号">🤖</span>'
      : '';
    const velIcon = item.velocity?.tier === 'cool'
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';
    const velChip = item.velocity
      ? `<span class="xir-vel" style="margin-left:auto" data-xir-v="${escHtml(item.velocity.tier)}" title="${escHtml(item.velocity.title)}">${velIcon}<span class="xir-vel-num">${escHtml(item.velocity.label)}</span></span>`
      : '';
    const replyLine = item.replyingTo
      ? `<div class="reply-to">回复 <span class="mention">${escHtml(item.replyingTo)}</span></div>`
      : '';
    return `<article class="tweet">
      <img class="avatar" src="${item.user.avatar}" alt="${escHtml(item.user.name)}">
      <div class="tweet-body">
        <div class="tweet-head">
          <span class="name">${escHtml(item.user.name)}</span>
          <span class="handle">@${escHtml(item.user.handle)}</span>
          <span class="dot">·</span>
          <span class="time">${escHtml(item.timeLabel)}</span>
          ${badge}${relChip}${meChip}${aiChip}${velChip}
        </div>
        ${replyLine}
        <div class="tweet-text">${escHtml(item.text)}</div>
        <div class="tweet-actions">
          <span>${ICON_REPLY} ${item.stats.reply}</span>
          <span>${ICON_REPOST} ${item.stats.repost}</span>
          <span>${ICON_LIKE} ${item.stats.like}</span>
          <span>${ICON_VIEW} ${item.stats.view}</span>
        </div>
      </div>
    </article>`;
  }).join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>XYou · 时间线与通知小药丸演示</title>
<link rel="stylesheet" href="/src/content/badge.css">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: ${isDark ? '#000000' : '#ffffff'};
    color: ${isDark ? '#e7e9ea' : '#0f1419'};
    font: 15px/1.45 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  .feed { width: 100%; border-radius: 16px; overflow: hidden; }
  .tweet {
    display: flex; gap: 12px; padding: 14px 16px;
    border-bottom: 1px solid ${isDark ? '#2f3336' : '#eff3f4'};
  }
  .tweet:last-child { border-bottom: 0; }
  .avatar { width: 42px; height: 42px; border-radius: 50%; flex: 0 0 auto; }
  .tweet-body { flex: 1 1 auto; min-width: 0; }
  .tweet-head { display: flex; align-items: center; flex-wrap: nowrap; min-width: 0; }
  .name { font-weight: 700; color: ${isDark ? '#e7e9ea' : '#0f1419'}; margin-right: 5px; white-space: nowrap; }
  .handle, .dot, .time { color: ${isDark ? '#71767b' : '#536471'}; font-size: 14px; white-space: nowrap; }
  .dot { margin: 0 4px; }
  .reply-to { margin-top: 2px; font-size: 13px; color: ${isDark ? '#71767b' : '#536471'}; }
  .mention { color: #1d9bf0; }
  .tweet-text { margin-top: 5px; font-size: 15px; line-height: 1.5; color: ${isDark ? '#e7e9ea' : '#0f1419'}; }
  .tweet-actions {
    margin-top: 10px; display: flex; justify-content: space-between; max-width: 360px;
    font-size: 13px; color: ${isDark ? '#71767b' : '#536471'}; font-variant-numeric: tabular-nums;
  }
  .tweet-actions span { display: inline-flex; align-items: center; gap: 5px; }
</style>
</head>
<body>
  <section class="feed">${cards}</section>
</body>
</html>`;
}

function renderDemoScheduleHtml(theme = 'dark') {
  const isDark = theme !== 'light';
  const slots = [
    { label: '10:30', hour: false, busy: true },
    { label: '11:00', hour: true, busy: false, picked: true },
    { label: '11:30', hour: false, busy: false },
    { label: '12:00', hour: true, busy: true },
    { label: '12:30', hour: false, busy: false, priority: true },
    { label: '13:00', hour: true, busy: false, priority: true },
  ];
  const slotBtns = slots.map((s) => {
    const cls = ['xir-sched-slot', s.hour ? 'is-hour' : '', s.busy ? 'is-busy' : '', !s.busy && s.priority ? 'is-priority' : '', s.picked ? 'is-picked' : ''].filter(Boolean).join(' ');
    return `<button type="button" class="${cls}" data-slot="${s.label}" ${s.busy ? 'disabled' : ''}>${s.label}</button>`;
  }).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>XYou · 发帖排期快捷档期演示</title>
<link rel="stylesheet" href="/src/content/badge.css">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: ${isDark ? '#000000' : '#ffffff'};
    color: ${isDark ? '#e7e9ea' : '#0f1419'};
    font: 14px/1.45 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  .modal { padding: 14px 18px 18px; }
  .modal-head { display: flex; align-items: center; gap: 14px; margin-bottom: 12px; }
  .close { font-size: 18px; color: ${isDark ? '#e7e9ea' : '#0f1419'}; opacity: 0.85; }
  .modal-title { font-size: 18px; font-weight: 700; flex: 1; }
  .confirm-btn {
    padding: 6px 16px; border: 0; border-radius: 999px; font: 700 13px/1.2 inherit;
    background: ${isDark ? '#eff3f4' : '#0f1419'}; color: ${isDark ? '#0f1419' : '#ffffff'};
  }
  .sched-summary {
    display: flex; align-items: center; gap: 8px; margin-bottom: 12px;
    font-size: 13px; color: ${isDark ? '#8b98a5' : '#536471'};
  }
  .group-label { font-size: 13px; color: ${isDark ? '#8b98a5' : '#536471'}; margin: 12px 0 6px; }
  .select-row { display: grid; gap: 10px; }
  .select-row.date { grid-template-columns: 2fr 1fr 1.2fr; }
  .select-row.time { grid-template-columns: 1fr 1fr; }
  .field {
    border: 1px solid ${isDark ? '#333639' : '#cfd9de'};
    border-radius: 6px; padding: 6px 10px; display: flex; flex-direction: column; gap: 2px;
    background: ${isDark ? '#000000' : '#ffffff'};
  }
  .field-k { font-size: 11px; color: ${isDark ? '#71767b' : '#536471'}; }
  .field-v { font-size: 15px; font-weight: 500; display: flex; justify-content: space-between; align-items: center; }
  .chev { font-size: 12px; opacity: 0.65; }
</style>
</head>
<body>
  <div class="modal">
    <div class="modal-head">
      <span class="close">✕</span>
      <span class="modal-title">安排表</span>
      <button type="button" class="confirm-btn">确认</button>
    </div>
    <div class="sched-summary">🗓️ 将于 2026年12月6日周日 上午<span id="pickedLabel">11:00</span> 发布</div>

    <div class="xir-sched" data-xir-theme="${isDark ? 'dark' : 'light'}">
      <div class="xir-sched-head">
        <span class="xir-sched-title">快捷档期</span>
        <span class="xir-sched-stat is-ok">本地记录 · 2 条待发 · 已自动避开冲突</span>
      </div>
      <div class="xir-sched-timeline">
        <span class="xir-sched-node"><span class="xir-sched-node-label">上一条</span><span class="xir-sched-node-val">10:30</span></span>
        <span class="xir-sched-gap"><span class="xir-sched-gap-text">+30分</span></span>
        <span class="xir-sched-node is-current"><span class="xir-sched-node-label">当前</span><span class="xir-sched-node-val" id="curNode">11:00</span></span>
        <span class="xir-sched-gap"><span class="xir-sched-gap-text">+60分</span></span>
        <span class="xir-sched-node"><span class="xir-sched-node-label">下一条</span><span class="xir-sched-node-val">12:00</span></span>
      </div>
      <div class="xir-sched-nav">
        <button type="button" class="xir-sched-step" disabled>← 上一档</button>
        <button type="button" class="xir-sched-step is-primary" id="nextSlotBtn">下一空档 →</button>
      </div>
      <div class="xir-sched-row">
        ${slotBtns}
        <button type="button" class="xir-sched-more">更多档期 ▾</button>
      </div>
    </div>

    <div class="group-label">日期</div>
    <div class="select-row date">
      <div class="field"><span class="field-k">月</span><span class="field-v">12 月 <span class="chev">⌄</span></span></div>
      <div class="field"><span class="field-k">日</span><span class="field-v">6 <span class="chev">⌄</span></span></div>
      <div class="field"><span class="field-k">年</span><span class="field-v">2026 <span class="chev">⌄</span></span></div>
    </div>
    <div class="group-label">时间</div>
    <div class="select-row time">
      <div class="field"><span class="field-k">时</span><span class="field-v"><span id="hourVal">11</span> <span class="chev">⌄</span></span></div>
      <div class="field"><span class="field-k">分</span><span class="field-v"><span id="minVal">00</span> <span class="chev">⌄</span></span></div>
    </div>
  </div>
  <script>
    const buttons = Array.from(document.querySelectorAll('.xir-sched-slot:not(:disabled)'));
    const pick = (btn) => {
      buttons.forEach((b) => b.classList.toggle('is-picked', b === btn));
      const [h, m] = btn.dataset.slot.split(':');
      document.getElementById('hourVal').textContent = h;
      document.getElementById('minVal').textContent = m;
      document.getElementById('curNode').textContent = btn.dataset.slot;
      document.getElementById('pickedLabel').textContent = btn.dataset.slot;
    };
    buttons.forEach((b) => b.addEventListener('click', () => pick(b)));
    document.getElementById('nextSlotBtn').addEventListener('click', () => {
      const idx = buttons.findIndex((b) => b.classList.contains('is-picked'));
      pick(buttons[(idx + 1) % buttons.length]);
    });
  </script>
</body>
</html>`;
}

export async function createPreviewServer({ host = '127.0.0.1', port = DEFAULT_PORT } = {}) {
  if (host !== '127.0.0.1') throw new Error('popup-preview only allows 127.0.0.1');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid preview port');

  const manifest = JSON.parse(await readFile(path.join(ROOT, 'manifest.json'), 'utf8'));

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${host}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname === '/') {
        res.writeHead(302, { Location: '/src/ui/popup-preview.html' });
        res.end();
        return;
      }

      if (pathname === '/src/ui/popup-preview.html') {
        const rawHtml = await readFile(path.join(SRC_ROOT, 'ui', 'popup.html'), 'utf8');
        const marker = '<script type="module" src="popup.js"></script>';
        if (!rawHtml.includes(marker)) throw new Error('popup.html script marker missing');
        const darkStyle = reqUrl.searchParams.get('theme') === 'dark'
          ? `<style>:root{--fg:#e7e9ea;--dim:#8b98a5;--line:#2f3336;--bg:#000;--card:#16181c;--hover:#202327;--accent-soft:rgba(29,155,240,0.2);--warn-bg:#3a2a0d;--warn-fg:#ffd28a;--err-bg:#3b1212;--err-fg:#ffb4b4;--switch-off:#3e444a;}</style>`
          : '';
        const html = rawHtml.replace(marker, `${darkStyle}\n  ${buildMockShim(manifest.version)}\n  ${marker}`);
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (pathname === '/demo/feed') {
        const theme = reqUrl.searchParams.get('theme') === 'light' ? 'light' : 'dark';
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderDemoFeedHtml(theme));
        return;
      }

      if (pathname === '/demo/schedule') {
        const theme = reqUrl.searchParams.get('theme') === 'light' ? 'light' : 'dark';
        res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderDemoScheduleHtml(theme));
        return;
      }

      if (pathname.startsWith('/icons/')) {
        const rel = pathname.slice('/icons/'.length);
        const filePath = path.resolve(ICONS_ROOT, rel);
        if (filePath !== ICONS_ROOT && !filePath.startsWith(ICONS_ROOT + path.sep)) {
          res.writeHead(403, { 'Content-Type': 'text/plain;charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        const body = await readFile(filePath);
        const ext = path.extname(filePath);
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(body);
        return;
      }

      if (!pathname.startsWith('/src/')) {
        res.writeHead(403, { 'Content-Type': 'text/plain;charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const rel = pathname.slice('/src/'.length);
      const filePath = path.resolve(SRC_ROOT, rel);
      if (filePath !== SRC_ROOT && !filePath.startsWith(SRC_ROOT + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain;charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const body = await readFile(filePath);
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (e) {
      if (e?.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain;charset=utf-8' });
        res.end('Not Found');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain;charset=utf-8' });
      res.end(String(e?.message || e));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : port;
  const url = `http://${host}:${actualPort}/src/ui/popup-preview.html`;

  return {
    server,
    port: actualPort,
    url,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const port = Number(process.env.PORT || DEFAULT_PORT);
  createPreviewServer({ port }).then(
    ({ url, port: p }) => {
      console.log(`[xir-popup-preview] popup:    ${url}`);
      console.log(`[xir-popup-preview] feed:     http://127.0.0.1:${p}/demo/feed`);
      console.log(`[xir-popup-preview] schedule: http://127.0.0.1:${p}/demo/schedule`);
    },
    (e) => {
      console.error(`[xir-popup-preview] failed: ${e?.message || e}`);
      process.exitCode = 1;
    },
  );
}
