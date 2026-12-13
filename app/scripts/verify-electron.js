'use strict';

/*
 * Electron 集成回归入口：依次运行 SMOKE / SELFTEST / UITEST。
 * 每次使用独立临时目录作 STICKY_DATA_DIR，并清理 PWD / ELECTRON_RUN_AS_NODE，
 * 同时校验退出码与结果标记（hooks 失败时仍会正常 quit()，只看退出码不够）。
 *
 * 用法：
 *   npm run test:e2e                  # 跑全部（smoke / selftest / uitest）
 *   node scripts/verify-electron.js smoke selftest   # 只跑指定项
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const appDir = path.join(__dirname, '..');

const CASES = [
  { name: 'smoke', env: { STICKY_SMOKE: '1' }, expect: /\bSMOKE_OK\b/, timeoutMs: 20000 },
  { name: 'selftest', env: { STICKY_SELFTEST: '1' }, expect: /\bSELFTEST_OK\b/, timeoutMs: 45000 },
  { name: 'uitest', env: { STICKY_UITEST: '1' }, expect: /\bUITEST_PASS\b/, timeoutMs: 45000 }
];

function resolveElectron() {
  try {
    return require('electron');
  } catch (e) {
    const fallback = path.join(
      appDir, 'node_modules', 'electron', 'dist',
      process.platform === 'win32' ? 'electron.exe' : 'electron'
    );
    if (fs.existsSync(fallback)) return fallback;
    throw new Error('找不到 Electron 运行时，请先执行 npm ci && node node_modules/electron/install.js');
  }
}

function runCase(electronBin, item) {
  return new Promise((resolve, reject) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `sticky-e2e-${item.name}-`));
    const env = Object.assign({}, process.env, item.env, { STICKY_DATA_DIR: dataDir });
    delete env.PWD;
    delete env.ELECTRON_RUN_AS_NODE;

    console.log(`\n[e2e] === ${item.name} ===`);
    const child = spawn(electronBin, ['.'], {
      cwd: appDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`[e2e] ${item.name} timed out after ${item.timeoutMs}ms`);
      try { child.kill(); } catch (_) { /* ignore */ }
    }, item.timeoutMs);

    child.stdout.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      out += s;
      process.stdout.write(s);
    });
    child.stderr.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      out += s;
      process.stderr.write(s);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      fs.rmSync(dataDir, { recursive: true, force: true });
      reject(err);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      fs.rmSync(dataDir, { recursive: true, force: true });
      if (timedOut) {
        reject(new Error(`${item.name} 超时未退出（>${item.timeoutMs}ms）`));
        return;
      }
      if (code !== 0) {
        reject(new Error(`${item.name} 异常退出（code=${code}, signal=${signal || 'none'}）`));
        return;
      }
      if (!item.expect.test(out)) {
        reject(new Error(`${item.name} 未输出预期成功标记 ${item.expect}`));
        return;
      }
      console.log(`[e2e] ${item.name} PASS`);
      resolve();
    });
  });
}

async function main() {
  const args = process.argv.slice(2).map((s) => s.toLowerCase());
  const selected = args.length
    ? CASES.filter((c) => args.includes(c.name))
    : CASES;

  if (!selected.length) {
    console.error('[e2e] 未匹配到任何用例，可选：' + CASES.map((c) => c.name).join(', '));
    process.exit(1);
  }

  const electronBin = resolveElectron();
  for (const item of selected) {
    await runCase(electronBin, item);
  }
  console.log('\n[e2e] 全部通过（' + selected.map((c) => c.name).join(', ') + '）');
}

main().catch((err) => {
  console.error('\n[e2e] FAIL:', err && err.message ? err.message : err);
  process.exit(1);
});
