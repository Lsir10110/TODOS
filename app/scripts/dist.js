'use strict';

/*
 * 打包入口：默认走国内镜像，避免 electron / winCodeSign 的 zip 从 GitHub 拉取过慢。
 * 用法：
 *   npm.cmd run dist              # 便携版（单文件，每次启动自解压，首次启动慢）
 *   npm.cmd run dist:nsis         # NSIS 安装版（推荐分发）
 *   npm.cmd run dist:portable     # 显式打便携版
 *   node scripts/dist.js nsis     # 直接指定目标
 * 想换回官方源：ELECTRON_MIRROR=... ELECTRON_BUILDER_BINARIES_MIRROR=... npm.cmd run dist
 */

const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const cli = path.join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');

const env = Object.assign({}, process.env, {
  ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR:
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/'
});

const argv = process.argv.slice(2);
const first = (argv[0] || '').toLowerCase();
const target = first === 'nsis' || first === 'portable' ? first : 'portable';
const rest = ['nsis', 'portable'].includes(first) ? argv.slice(1) : argv;

console.log('[dist] target          :', target);
console.log('[dist] electron mirror :', env.ELECTRON_MIRROR);
console.log('[dist] builder mirror  :', env.ELECTRON_BUILDER_BINARIES_MIRROR);

// package.json build.electronDist 已指向解包好的 electron，不再重复下载 zip
const args = [cli, '--win', target, ...rest];
const r = spawnSync(process.execPath, args, { stdio: 'inherit', env, cwd: root });
process.exit(r.status === null ? 1 : r.status);
