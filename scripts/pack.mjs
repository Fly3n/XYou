#!/usr/bin/env node
// 生成干净的开源/商店发行 zip 包：自动排除测试/文档/开发工具，并剥离维护期 127.0.0.1 权限与本机数据桥实现。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const version = manifest.version;
assert.match(version, /^\d+\.\d+\.\d+$/, `非法版本号: ${version}`);

const stage = mkdtempSync(path.join(os.tmpdir(), 'xir-pack-'));
try {
  // 1. 仅复制运行时所需目录与声明文件
  cpSync(path.join(ROOT, 'icons'), path.join(stage, 'icons'), { recursive: true });
  cpSync(path.join(ROOT, 'src'), path.join(stage, 'src'), { recursive: true });
  for (const doc of ['LICENSE', 'PRIVACY.md']) {
    if (existsSync(path.join(ROOT, doc))) cpSync(path.join(ROOT, doc), path.join(stage, doc));
  }

  // 2. 剥离维护期 127.0.0.1 权限与本机数据桥实现
  const cleanManifest = {
    ...manifest,
    host_permissions: (manifest.host_permissions || []).filter((h) => !/^http:\/\/127\.0\.0\.1\//.test(h)),
  };
  writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(cleanManifest, null, 2) + '\n', 'utf8');
  writeFileSync(
    path.join(stage, 'src/bridge.js'),
    '// 发行版占位模块：已剥离维护期本机数据桥。\nexport function queueBridgePush() {}\n',
    'utf8',
  );

  // 3. 校验打包目录内零 127.0.0.1 残留与语法合法
  for (const file of walkFiles(stage)) {
    if (file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.json') || file.endsWith('.html')) {
      const text = readFileSync(file, 'utf8');
      assert.equal(text.includes('127.0.0.1'), false, `发行包内不应残留 127.0.0.1: ${path.relative(stage, file)}`);
    }
    if (file.endsWith('.js')) {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    }
  }

  // 4. 打包到 dist/
  mkdirSync(DIST, { recursive: true });
  const zipPath = path.join(DIST, `x-inbound-rank-v${version}.zip`);
  rmSync(zipPath, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zipPath, '.'], { cwd: stage, stdio: 'inherit' });
  console.log(`发行包已生成（已剥离 127.0.0.1 与本机桥）: ${path.relative(ROOT, zipPath)}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
