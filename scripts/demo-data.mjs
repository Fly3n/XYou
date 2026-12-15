// 仓库内长期维护的纯虚构演示数据：供 popup-preview 实时预览、录屏演示与商店/README 展示图共用。
// 所有账号、昵称、头像与回复内容均为 100% 虚构，不含任何真实用户信息，也不发起外部头像请求。

export const DEMO_ACCOUNT = {
  accountKey: 'uid-10001',
  userId: '10001',
  handle: 'xyou_demo',
  displayName: 'XYou 演示号',
};

function makeAvatarSvg(label, bgA, bgB) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgA}"/><stop offset="100%" stop-color="${bgB}"/></linearGradient></defs>
    <rect width="80" height="80" rx="40" fill="url(#g)"/>
    <text x="40" y="42" dominant-baseline="central" text-anchor="middle" fill="#fff" font-family="-apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif" font-size="30" font-weight="700">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const DEMO_USERS = [
  {
    id: '2001', handle: 'linzhixia_dev', name: '林知夏', rel: 'mutual',
    inCount: 41, outCount: 28,
    avatar: makeAvatarSvg('夏', '#f43f5e', '#fb7185'),
    samplesIn: [
      '这个零请求的思路太稳了，纯旁听本地统计完全不用担心风控。',
      '实测在通知页直接看到「互」和「M」标识，回重要评论快多了！',
      '刚升级到最新版，JSON 备份恢复非常顺滑。',
    ],
    samplesOut: ['谢谢反馈！零主动请求和本地存储是一开始就定死的底线。', '后面还会把排期和筛选继续打磨细。'],
  },
  {
    id: '2002', handle: 'chenyu_notes', name: '陈屿', rel: 'mutual',
    inCount: 34, outCount: 22,
    avatar: makeAvatarSvg('屿', '#0ea5e9', '#38bdf8'),
    samplesIn: [
      '双排显示「他回我」和「我回他」特别直观，能看出谁是真正双向互动的老朋友。',
      '一键复制原文也很顺手，记笔记省了一堆选字时间。',
    ],
    samplesOut: ['对，单看一方次数不够，双向放一起一眼就清楚。'],
  },
  {
    id: '2003', handle: 'mayalin_ux', name: 'Maya Lin', rel: 'mutual',
    inCount: 27, outCount: 19,
    avatar: makeAvatarSvg('M', '#8b5cf6', '#a78bfa'),
    samplesIn: [
      'Clean dark mode! The inline pill fits right next to the handle without feeling noisy.',
      'Love that the schedule window and step interval are customizable now.',
    ],
    samplesOut: ['Glad you like it! Keeping the UI lightweight was a top priority.'],
  },
  {
    id: '2004', handle: 'ache_builds', name: '阿澈', rel: 'fan',
    inCount: 19, outCount: 14,
    avatar: makeAvatarSvg('澈', '#f97316', '#fb923c'),
    samplesIn: [
      '排期快捷档期太省心了，点一下「下一空档」就能避开前面刚排的帖子。',
      '而且只帮填时间绝不代点确认，用着很踏实。',
    ],
    samplesOut: ['嗯嗯，所有写操作都留给本人点确认，插件只做本地辅助。'],
  },
  {
    id: '2005', handle: 'kenji_sato', name: 'Kenji Sato', rel: 'mutual',
    inCount: 15, outCount: 11,
    avatar: makeAvatarSvg('K', '#10b981', '#34d399'),
    samplesIn: [
      'Checked the manifest permissions — only storage and alarms, zero remote code. Respect.',
    ],
    samplesOut: ['Thanks Kenji! Everything is open-source and auditable.'],
  },
  {
    id: '2006', handle: 'zhou_mingyuan', name: '周明远', rel: 'fan',
    inCount: 11, outCount: 8,
    avatar: makeAvatarSvg('远', '#eab308', '#facc15'),
    samplesIn: [
      '全周期搜索真好用，以前没上榜的老朋友现在一搜就能查到互动记录。',
    ],
    samplesOut: ['是的，搜出来会标注「未上榜」，同样能点开看明细。'],
  },
  {
    id: '2007', handle: 'suhe_design', name: '苏禾', rel: 'mutual',
    inCount: 9, outCount: 6,
    avatar: makeAvatarSvg('禾', '#14b8a6', '#2dd4bf'),
    samplesIn: [
      '8 色分档配色在纯黑和浅色主题下都很清晰，辨识度刚刚好。',
    ],
    samplesOut: ['配色特意选了不依赖背景的实心高对比色块。'],
  },
  {
    id: '2008', handle: 'alexchen_io', name: 'Alex Chen', rel: 'fan',
    inCount: 6, outCount: 5,
    avatar: makeAvatarSvg('A', '#3b82f6', '#60a5fa'),
    samplesIn: [
      'Zero polling timers and idle observer disconnect is great for battery life.',
    ],
    samplesOut: ['Definitely — no background polling at all.'],
  },
  {
    id: '2009', handle: 'luxinghe_ai', name: '陆星河', rel: 'mutual',
    inCount: 4, outCount: 3,
    avatar: makeAvatarSvg('星', '#6366f1', '#818cf8'),
    samplesIn: [
      '换新电脑前导出一份 JSON，重装完导入一条都没少。',
    ],
    samplesOut: ['备份包含全部互动记录和设置，迁移很方便。'],
  },
  {
    id: '2010', handle: 'beiye_log', name: '北野', rel: 'fan',
    inCount: 3, outCount: 2,
    avatar: makeAvatarSvg('北', '#ec4899', '#f472b6'),
    samplesIn: [
      '支持开源本地工具，已推荐给身边几个做内容的朋友。',
    ],
    samplesOut: ['多谢支持！有任何建议欢迎随时提。'],
  },
];

// 虚构的已标 AI 账号（供本地预览设置页「已标名单」、榜单排除与 /demo/feed 共用）
export const DEMO_AI_USERS = [
  {
    id: '9901',
    handle: 'auto_reply_bot',
    name: '增长快评 Bot',
    avatar: makeAvatarSvg('AI', '#7c3aed', '#a855f7'),
    inCount: 12,
    samplesIn: [
      '太有启发了！非常认同你的观点，期待后续更多干货分享！',
      '感谢博主分享，已一键三连收藏学习！',
    ],
  },
  {
    id: '9902',
    handle: 'ai_comment_daily',
    name: 'AI 互动助手',
    avatar: makeAvatarSvg('机', '#6d28d9', '#9333ea'),
    inCount: 0,
    samplesIn: [],
  },
];

export function buildDemoAiTags(now = Date.now()) {
  const HOUR = 3600_000;
  return Object.fromEntries(
    DEMO_AI_USERS.map((u, idx) => [
      u.id,
      { userId: u.id, handle: u.handle, name: u.name, taggedAt: now - (idx + 1) * 6 * HOUR },
    ]),
  );
}

export function buildDemoUserMeta(now = Date.now()) {
  return Object.fromEntries(
    DEMO_USERS.map((u, idx) => [
      u.id,
      { blue: idx % 2 === 0, rel: u.rel || 'none', at: now },
    ]),
  );
}

// 生成确定性的模拟 inbound / outbound 记录，保证弹窗真实走 rank.js 统计口径。
export function buildDemoRecords(now = Date.now()) {
  const inbound = [];
  const outbound = [];
  const HOUR = 3600_000;
  let inId = 900001;
  let outId = 950001;

  for (let uIdx = 0; uIdx < DEMO_USERS.length; uIdx++) {
    const u = DEMO_USERS[uIdx];
    for (let i = 0; i < u.inCount; i++) {
      const hoursAgo = 0.5 + i * 3.4 + uIdx * 0.6;
      inbound.push({
        id: String(inId++),
        actor_id: u.id,
        actor_handle: u.handle,
        actor_name: u.name,
        actor_avatar: u.avatar,
        created_at: now - Math.min(hoursAgo, 6.5 * 24) * HOUR,
        target_post_id: String(1000 + (i % 6)),
        conversation_id: String(1000 + (i % 6)),
        root_mine: true,
        text: u.samplesIn[i % u.samplesIn.length],
      });
    }
    for (let j = 0; j < u.outCount; j++) {
      const hoursAgo = 1 + j * 4.5 + uIdx * 0.8;
      outbound.push({
        id: String(outId++),
        created_at: now - Math.min(hoursAgo, 6.5 * 24) * HOUR,
        reply_to_id: String(7000 + uIdx * 100 + j),
        conversation_id: String(7000 + uIdx * 100 + j),
        root_user_id: u.id,
        root_handle: u.handle,
        text: u.samplesOut[j % u.samplesOut.length],
      });
    }
  }
  for (const bot of DEMO_AI_USERS) {
    for (let i = 0; i < bot.inCount; i++) {
      const hoursAgo = 1 + i * 5;
      inbound.push({
        id: String(inId++),
        actor_id: bot.id,
        actor_handle: bot.handle,
        actor_name: bot.name,
        actor_avatar: bot.avatar,
        created_at: now - Math.min(hoursAgo, 6.5 * 24) * HOUR,
        target_post_id: String(1000 + (i % 4)),
        conversation_id: String(1000 + (i % 4)),
        root_mine: true,
        text: bot.samplesIn[i % bot.samplesIn.length],
      });
    }
  }
  return { inbound, outbound };
}

// 模拟 X 通知 / 时间线里的互动推文（供 /demo/feed 与 02-inline-badges.png 共用）
export const DEMO_FEED_ITEMS = [
  {
    user: DEMO_USERS[0],
    rank: 1,
    color: 'red',
    timeLabel: '4分钟',
    replyingTo: `@${DEMO_ACCOUNT.handle}`,
    text: '这个纯旁听零请求的思路太稳了！在通知页一眼就能分清哪些是老朋友在自己帖子下回复，回重要评论快多了。',
    isMineRoot: true,
    stats: { reply: 3, repost: 2, like: 18, view: 426 },
  },
  {
    user: DEMO_USERS[3],
    rank: 4,
    color: 'orange',
    timeLabel: '18分钟',
    replyingTo: `@${DEMO_ACCOUNT.handle}`,
    text: '刚试了下发帖排期的快捷档期，点「下一空档」直接避开刚排好的主帖，而且只帮填时间绝不代点确认，用着很踏实。',
    isMineRoot: true,
    stats: { reply: 1, repost: 0, like: 9, view: 215 },
  },
  {
    user: DEMO_USERS[1],
    rank: 2,
    color: 'red',
    timeLabel: '2小时',
    replyingTo: '',
    text: '整理了一套纯本地浏览器插件的零请求旁听架构笔记，不碰 Cookie、不跑轮询，完整开源可以直接拿去抄作业。',
    isMineRoot: false,
    velocity: {
      label: '4.8K/h',
      tier: 'hot',
      title: '发布 2.5 小时 · 浏览 12K · 流速 4.8K/h',
    },
    stats: { reply: 28, repost: 64, like: 312, view: '1.2万' },
  },
  {
    user: DEMO_AI_USERS[0],
    rank: null,
    color: null,
    timeLabel: '35分钟',
    replyingTo: `@${DEMO_ACCOUNT.handle}`,
    text: '太有启发了！非常认同你的观点，期待后续更多干货分享！',
    isMineRoot: true,
    isAi: true,
    stats: { reply: 0, repost: 0, like: 1, view: 42 },
  },
];
