'use strict';

/*
 * 打包入口：默认走国内镜像，避免 electron / winCodeSign 的 zip 从 GitHub 拉取过慢。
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

console.log('[dist] electron mirror  :', env.ELECTRON_MIRROR);
console.log('[dist] builder mirror   :', env.ELECTRON_BUILDER_BINARIES_MIRROR);

const args = [cli, '--win', 'portable', ...process.argv.slice(2)];
const r = spawnSync(process.execPath, args, { stdio: 'inherit', env, cwd: root });
process.exit(r.status === null ? 1 : r.status);
