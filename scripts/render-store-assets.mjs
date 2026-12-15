#!/usr/bin/env node
// 一键渲染 4 张 1280x800 无马赛克展示图（同时输出到 docs/assets/ 与 dist/store-assets/）。
// 所有界面均基于真实 popup.html / badge.css 与 scripts/demo-data.mjs 纯虚构数据实时渲染。

import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdir, copyFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPreviewServer } from './popup-preview.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_ASSETS = path.join(ROOT, 'docs', 'assets');
const STORE_ASSETS = path.join(ROOT, 'dist', 'store-assets');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'google-chrome',
  'chromium',
].filter(Boolean);

async function findChrome() {
  for (const bin of CHROME_CANDIDATES) {
    try {
      await execFileAsync(bin, ['--version'], { timeout: 5000 });
      return bin;
    } catch {}
  }
  throw new Error('未找到可用的 Chrome / Chromium 可执行文件，可通过环境变量 CHROME_PATH 指定');
}

function buildSlideHtml({ baseUrl, badge, titleLines, desc, bullets, rightHtml }) {
  const bulletsHtml = bullets.map((b) => `<li><span class="dot" style="background:${b.color || '#1d9bf0'}"></span><span>${b.text}</span></li>`).join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 1280px; height: 800px; overflow: hidden;
    background:
      radial-gradient(circle at 82% 24%, rgba(29, 155, 240, 0.16), transparent 44%),
      radial-gradient(circle at 18% 76%, rgba(56, 189, 248, 0.08), transparent 42%),
      linear-gradient(135deg, #0b111b 0%, #0f1724 52%, #0a0f18 100%);
    color: #f1f5f9;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
  }
  .canvas {
    width: 1280px; height: 800px;
    padding: 56px 64px;
    display: grid;
    grid-template-columns: 488px 1fr;
    align-items: center;
    gap: 56px;
  }
  .brand {
    display: flex; align-items: center; gap: 14px; margin-bottom: 26px;
  }
  .brand img {
    width: 44px; height: 44px; border-radius: 12px;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.35);
  }
  .brand-name { font-size: 24px; font-weight: 800; letter-spacing: -0.01em; color: #f8fafc; }
  .brand-pill {
    padding: 4px 12px; border-radius: 999px;
    border: 1px solid rgba(56, 189, 248, 0.35);
    background: rgba(29, 155, 240, 0.14);
    color: #7dd3fc; font-size: 13px; font-weight: 600;
  }
  h1 {
    margin: 0 0 22px; font-size: 46px; line-height: 1.24; font-weight: 800;
    letter-spacing: -0.02em; color: #f8fafc;
  }
  .desc {
    margin: 0 0 28px; font-size: 17px; line-height: 1.72; color: #94a3b8;
  }
  .bullets {
    list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 13px;
  }
  .bullets li {
    display: flex; align-items: center; gap: 11px;
    font-size: 16px; line-height: 1.5; color: #cbd5e1;
  }
  .bullets .dot {
    width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto;
  }
  .stage {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
  }
  .window-frame {
    border-radius: 18px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: #000;
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
  }
  .window-frame iframe {
    display: block; border: 0; background: transparent;
  }
  .legend-grid {
    width: 608px;
    margin-top: 18px;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  .legend-card {
    padding: 14px 15px;
    border-radius: 12px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(15, 23, 36, 0.72);
  }
  .legend-badge-row { margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
  .pill-demo {
    display: inline-flex; align-items: center; padding: 0 8px; height: 20px; border-radius: 10px;
    background: #e11d48; color: #fff; font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums;
  }
  .chip-demo {
    display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px;
    border-radius: 10px; border: 1px solid currentColor; font-size: 11px; font-weight: 700;
  }
  .legend-title { font-size: 14px; font-weight: 700; color: #f1f5f9; margin-bottom: 4px; }
  .legend-desc { font-size: 12px; line-height: 1.5; color: #94a3b8; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="copy">
      <div class="brand">
        <img src="${baseUrl}/icons/icon128.png" alt="XYou">
        <span class="brand-name">XYou</span>
        <span class="brand-pill">${badge}</span>
      </div>
      <h1>${titleLines.join('<br>')}</h1>
      <p class="desc">${desc}</p>
      <ul class="bullets">${bulletsHtml}</ul>
    </div>
    <div class="stage">${rightHtml}</div>
  </div>
</body>
</html>`;
}

function getSlides(baseUrl) {
  return [
    {
      name: '01-leaderboard.jpg',
      html: buildSlideHtml({
        baseUrl,
        badge: '开源 · 纯本地',
        titleLines: ['一眼看清谁最常', '在你的帖子下回复'],
        desc: '纯旁听统计双向第一层真实互动，按回复次数 8 色分档配色，点开即可查看双方最近 50 条互动明细。',
        bullets: [
          { text: '7 天 / 30 天 / 90 天自由切换，切换零请求' },
          { text: '支持「蓝 V / 互关 / 粉丝」组合筛选与全周期检索' },
          { text: '同屏展示「他回我 / 我回他」双向次数与 JSON 备份' },
        ],
        rightHtml: `
          <div class="window-frame" style="width:494px;height:562px;">
            <iframe src="${baseUrl}/src/ui/popup-preview.html?tab=board&theme=dark" width="494" height="562"></iframe>
          </div>`,
      }),
    },
    {
      name: '02-inline-badges.jpg',
      html: buildSlideHtml({
        baseUrl,
        badge: '零额外请求',
        titleLines: ['刷时间线与通知时', '直接看见互动标签'],
        desc: '仅读本机快照与页面已有数据，不发任何额外网络请求，深浅主题自动适配，互动关系一目了然。',
        bullets: [
          { color: '#e11d48', text: '小药丸：名次 · 他回我 · 我回他（按次数分档配色）' },
          { color: '#1d9bf0', text: '互 / 粉：全站标注互关与粉丝关系，M 标识别我帖下回复' },
          { color: '#f97316', text: '可选浏览量还原（中/英文）、推文流速角标与 🤖 AI 标记' },
        ],
        rightHtml: `
          <div class="window-frame" style="width:608px;height:316px;">
            <iframe src="${baseUrl}/demo/feed?theme=dark" width="608" height="316"></iframe>
          </div>
          <div class="legend-grid">
            <div class="legend-card">
              <div class="legend-badge-row"><span class="pill-demo">1 · 41 · 28</span></div>
              <div class="legend-title">互动小药丸</div>
              <div class="legend-desc">榜上第 1 名，他回我 41 次，我回他 28 次</div>
            </div>
            <div class="legend-card">
              <div class="legend-badge-row">
                <span class="chip-demo" style="color:#1d9bf0;">互</span>
                <span class="chip-demo" style="color:#e0245e;">粉</span>
              </div>
              <div class="legend-title">关系小标</div>
              <div class="legend-desc">「互」代表互关，「粉」代表他关注我、我未关注他</div>
            </div>
            <div class="legend-card">
              <div class="legend-badge-row"><span class="chip-demo" style="color:#ea580c;">M</span></div>
              <div class="legend-title">通知归属</div>
              <div class="legend-desc">快速分辨哪条通知发生在你自己的帖子下</div>
            </div>
          </div>`,
      }),
    },
    {
      name: '03-settings-privacy.jpg',
      html: buildSlideHtml({
        baseUrl,
        badge: '100% 零主动请求',
        titleLines: ['纯旁听零抓取', '所有功能独立可控'],
        desc: '绝不带 Cookie 主动请求任何 X 接口，正常浏览即自动攒记录；全部数据仅存本机，支持一键 JSON 备份与恢复。',
        bullets: [
          { text: '双向旁听收集，行内直观展示最近旁听进度' },
          { text: '8 项页面辅助独立开关：复制原文、浏览量、流速、AI 标记与排期' },
          { text: '全仓零轮询定时，多账号按数字 ID 严格隔离' },
        ],
        rightHtml: `
          <div class="window-frame" style="width:494px;height:562px;">
            <iframe src="${baseUrl}/src/ui/popup-preview.html?tab=settings&theme=dark" width="494" height="562"></iframe>
          </div>`,
      }),
    },
    {
      name: '04-schedule.jpg',
      html: buildSlideHtml({
        baseUrl,
        badge: '可选效率工具',
        titleLines: ['发帖排期快捷档期', '自动防撞不重发'],
        desc: '在 X 原生排期弹窗内插入快捷时间档，纯旁听本地维护已排期列表，只帮填时间绝不代点确认。',
        bullets: [
          { text: '自定义时段窗口与步长，一键跳「下一空档」' },
          { text: '实时展示前后间隔并自动避开已排期与刚发主帖' },
          { text: '独立总开关控制，不需要时随时关闭' },
        ],
        rightHtml: `
          <div class="window-frame" style="width:576px;height:476px;">
            <iframe src="${baseUrl}/demo/schedule?theme=dark" width="576" height="476"></iframe>
          </div>`,
      }),
    },
  ];
}

async function main() {
  const chrome = await findChrome();
  const preview = await createPreviewServer({ port: 0 });
  const baseUrl = `http://127.0.0.1:${preview.port}`;
  const slides = getSlides(baseUrl);
  const slideMap = new Map(slides.map((s) => [`/${s.name}.html`, s.html]));

  const slideServer = http.createServer((req, res) => {
    const html = slideMap.get(req.url);
    if (!html) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  });

  await new Promise((resolve) => slideServer.listen(0, '127.0.0.1', resolve));
  const slidePort = slideServer.address().port;
  const tmpDir = path.join(os.tmpdir(), `xyou-assets-${Date.now()}`);

  try {
    await mkdir(tmpDir, { recursive: true });
    await mkdir(DOCS_ASSETS, { recursive: true });
    await mkdir(STORE_ASSETS, { recursive: true });

    for (const slide of slides) {
      const pngPath = path.join(tmpDir, slide.name.replace(/\.jpg$/, '.png'));
      const jpgPath = path.join(DOCS_ASSETS, slide.name);
      const slideUrl = `http://127.0.0.1:${slidePort}/${slide.name}.html`;

      await execFileAsync(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        '--force-color-profile=srgb',
        '--default-background-color=0b111b',
        '--window-size=1280,800',
        '--virtual-time-budget=2500',
        `--screenshot=${pngPath}`,
        slideUrl,
      ], { timeout: 25_000 });

      await execFileAsync('sips', [
        '-s', 'format', 'jpeg',
        '-s', 'formatOptions', '92',
        pngPath,
        '--out', jpgPath,
      ], { timeout: 10_000 });

      await copyFile(jpgPath, path.join(STORE_ASSETS, slide.name));
      console.log(`[assets:render] generated ${slide.name}`);
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    await new Promise((resolve) => slideServer.close(() => resolve()));
    await preview.close();
  }
}

main().catch((e) => {
  console.error(`[assets:render] failed: ${e?.message || e}`);
  process.exitCode = 1;
});
