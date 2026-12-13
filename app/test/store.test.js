'use strict';

// 运行：npm test（node --test test/）。不用 Electron，纯 Node 跑 main/store.js。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Dates = require('../shared/dates');
const TodoTasks = require('../shared/tasks');
const Store = require('../main/store');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticky-store-test-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('cleanText / cleanId / normalizeAppearance：空白合并、长度截断与外观兜底', () => {
  assert.equal(Store.cleanText('  hello   world \n\t '), 'hello world');
  assert.equal(Store.cleanText('a'.repeat(250)).length, 200);
  assert.equal(Store.cleanText(null), '');

  assert.equal(Store.cleanId('  abc  '), 'abc');
  assert.equal(Store.cleanId('   '), null);
  assert.equal(Store.cleanId('x'.repeat(60)).length, 48);

  assert.equal(Store.normalizeAppearance('dark'), 'dark');
  assert.equal(Store.normalizeAppearance('light'), 'light');
  assert.equal(Store.normalizeAppearance('sepia'), 'system');
});

test('parseStore：清洗遗留实验字段、夹取参数与兜底默认值', () => {
  assert.throws(() => Store.parseStore(null), SyntaxError);
  assert.throws(() => Store.parseStore([]), SyntaxError);

  const parsed = Store.parseStore({
    version: 1,
    tasks: [{ id: 't1', text: '  旧任务  ' }, { id: 't1', text: '重复 id' }, { text: '   ' }],
    archived: [{ id: 'a1', text: '旧归档' }],
    settings: {
      nativeGlassOn: true,
      nativeGlass: 'acrylic',
      glassCornersFix: true,
      showInTaskbar: false,
      railSide: 'top',
      railRatio: 3,
      hotkey: '   ',
      appearance: 'unknown',
      notifyAllDone: false,
      motionExpand: 100,
      motionCollapse: 9999,
      motionBounce: 8
    }
  });

  assert.equal(parsed.version, Store.STORE_VERSION);
  assert.equal(parsed.tasks.length, 1);
  assert.equal(parsed.tasks[0].text, '旧任务');
  assert.equal(parsed.tasks[0].due, Dates.todayStr());
  assert.equal(parsed.archived.length, 1);
  assert.equal(parsed.archived[0].due, null);
  assert.equal('nativeGlassOn' in parsed.settings, false);
  assert.equal('nativeGlass' in parsed.settings, false);
  assert.equal('glassCornersFix' in parsed.settings, false);
  assert.equal('showInTaskbar' in parsed.settings, false);
  assert.equal(parsed.settings.railSide, 'right');
  assert.equal(parsed.settings.railRatio, 1);
  assert.equal(parsed.settings.hotkey, Store.FALLBACK_HOTKEY);
  assert.equal(parsed.settings.appearance, 'system');
  assert.equal(parsed.settings.notifyAllDone, false);
  assert.equal(parsed.settings.motionExpand, 240);
  assert.equal(parsed.settings.motionCollapse, 700);
  assert.equal(parsed.settings.motionBounce, 2.5);
});

test('readStore：首次运行、正常读取、UTF-8 BOM 与 v1 迁移判定', async (t) => {
  const dir = makeTempDir(t);
  const svc = Store.createStore({ appDir: dir, readRetryWait: 10 });

  // 1) 文件不存在
  const missing = await svc.readStore();
  assert.equal(missing.tasks.length, 0);
  assert.equal(svc.isReadOnly(), false);
  assert.equal(svc.getNotice(), null);
  assert.equal(svc.isBootWriteNeeded(), false);

  // 2) 干净 v2
  fs.writeFileSync(svc.storeFile, JSON.stringify({
    version: 2,
    tasks: [{ id: 't1', text: '正常', p: 1, due: '2026-12-20', at: 10 }],
    archived: [],
    settings: { theme: 'mint' }
  }), 'utf8');
  const v2 = await svc.readStore();
  assert.equal(v2.tasks.length, 1);
  assert.equal(v2.settings.theme, 'mint');
  assert.equal(svc.isReadOnly(), false);
  assert.equal(svc.isBootWriteNeeded(), false);

  // 3) 带 UTF-8 BOM（记事本保存）
  fs.writeFileSync(svc.storeFile, '\uFEFF' + JSON.stringify({
    version: 2,
    tasks: [{ id: 'tb', text: '带 BOM', p: 0, due: '2026-12-21', at: 11 }],
    archived: [],
    settings: {}
  }), 'utf8');
  const bom = await svc.readStore();
  assert.equal(bom.tasks[0].text, '带 BOM');
  assert.equal(svc.isReadOnly(), false);
  assert.equal(svc.getNotice(), null);
  assert.equal(svc.isBootWriteNeeded(), false);

  // 4) v1 旧数据需要迁移写回
  fs.writeFileSync(svc.storeFile, JSON.stringify({
    version: 1,
    tasks: [{ id: 'tv1', text: '旧任务', p: 0, at: 5 }],
    archived: [],
    settings: {}
  }), 'utf8');
  const v1 = await svc.readStore();
  assert.equal(v1.tasks[0].due, Dates.todayStr());
  assert.equal(svc.isReadOnly(), false);
  assert.equal(svc.isBootWriteNeeded(), true);
});

test('readStore：更高版本只读不写、损坏备份、不可读时只读兜底', async (t) => {
  const dir = makeTempDir(t);
  const svc = Store.createStore({ appDir: dir, readRetries: 1, readRetryWait: 5 });

  // 1) 更高版本只读，writeStoreNow 不能改写原文件
  const newerRaw = JSON.stringify({
    version: 99,
    tasks: [{ id: 'n1', text: '未来任务', p: 0, due: '2026-12-20', at: 1 }]
  });
  fs.writeFileSync(svc.storeFile, newerRaw, 'utf8');
  const newer = await svc.readStore();
  svc.set(newer);
  assert.equal(svc.isReadOnly(), true);
  assert.match(svc.getNotice().message, /更新版本/);
  assert.equal(svc.writeStoreNow(), true);
  assert.equal(fs.readFileSync(svc.storeFile, 'utf8'), newerRaw);

  // 2) JSON 损坏：另存 .corrupt-* 备份并用空清单启动，标记需要写回
  fs.writeFileSync(svc.storeFile, '{"version":2,"tasks":[{"id":"bad"', 'utf8');
  const corrupt = await svc.readStore();
  assert.equal(corrupt.tasks.length, 0);
  assert.equal(svc.isReadOnly(), false);
  assert.equal(svc.isBootWriteNeeded(), true);
  assert.match(svc.getNotice().message, /损坏/);
  assert.equal(fs.readdirSync(dir).some((f) => /^tasks\.json\.corrupt-\d+$/.test(f)), true);

  // 3) 读不了（把目录放到 storeFile 位置）
  fs.unlinkSync(svc.storeFile);
  fs.mkdirSync(svc.storeFile);
  const unreadable = await svc.readStore();
  assert.equal(unreadable.tasks.length, 0);
  assert.equal(svc.isReadOnly(), true);
  assert.match(svc.getNotice().message, /读取失败/);
});

test('writeStoreNow / dailyBackup：原子写、7 天备份清理、写失败重试与通知回调', async (t) => {
  const dir = makeTempDir(t);
  const fixedNow = new Date(2026, 11, 13, 12, 0, 0).getTime(); // 2026-12-13
  const events = [];
  const svc = Store.createStore({
    appDir: dir,
    now: () => fixedNow,
    writeRetryDelays: [1000, 3000],
    onWriteState: (ev) => events.push(ev)
  });
  t.after(() => svc.test.cancelWriteRetry());

  // 写入初版文件，再写入第二版触发 dailyBackup + 清理 7 天前备份
  const s = Store.emptyStore();
  s.tasks.push(TodoTasks.toTask({ id: 'w1', text: '第一次写', due: '2026-12-13', at: 1 }));
  svc.set(s);
  assert.equal(svc.writeStoreNow(), true);
  assert.equal(fs.existsSync(svc.storeFile + '.tmp'), false);

  fs.writeFileSync(path.join(dir, 'backup-2026-12-01.json'), '{}'); // > 7 天，应被删
  fs.writeFileSync(path.join(dir, 'backup-2026-12-10.json'), '{}'); // 7 天内，应保留

  s.tasks.push(TodoTasks.toTask({ id: 'w2', text: '第二次写', due: '2026-12-13', at: 2 }));
  assert.equal(svc.writeStoreNow(), true);
  assert.equal(fs.existsSync(path.join(dir, 'backup-2026-12-13.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'backup-2026-12-01.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'backup-2026-12-10.json')), true);

  // 连续写失败：第 1 次静默，第 2 次通知失败，恢复后通知成功
  svc.test.resetWrites();
  fs.mkdirSync(svc.storeFile + '.tmp');
  assert.equal(svc.writeStoreNow(), false);
  svc.test.cancelWriteRetry();
  assert.equal(svc.test.writes().fails, 1);
  assert.equal(events.length, 0);

  assert.equal(svc.writeStoreNow(), false);
  svc.test.cancelWriteRetry();
  assert.equal(svc.test.writes().fails, 2);
  assert.equal(svc.test.writes().notified, true);
  assert.deepEqual(events[0], { ok: false, file: 'tasks.json', error: svc.getWriteLastError() });

  fs.rmdirSync(svc.storeFile + '.tmp');
  assert.equal(svc.writeStoreNow(), true);
  assert.equal(svc.test.writes().fails, 0);
  assert.equal(svc.test.writes().notified, false);
  assert.equal(svc.test.writes().dirty, false);
  assert.deepEqual(events[1], { ok: true, file: 'tasks.json', error: null });

  // abandonWrites 放弃未写改动时直接返回 true 且不再写盘
  s.tasks.push(TodoTasks.toTask({ id: 'w3', text: '被放弃的改动', due: '2026-12-13', at: 3 }));
  svc.setAbandonWrites(true);
  assert.equal(svc.writeStoreNow(), true);
  const disk = JSON.parse(fs.readFileSync(svc.storeFile, 'utf8'));
  assert.equal(disk.tasks.some((x) => x.id === 'w3'), false);
});

test('sanitizeList / readImportFile：格式校验、BOM 兼容、稳定指纹与幂等导入', (t) => {
  const dir = makeTempDir(t);

  // 无 id 导入 item 产生确定性指纹，且同文件内部去重、重复导入幂等
  const raw = {
    tasks: [
      { text: '  无 id 任务  ', p: 1, due: '2026-12-20', at: 123 },
      { text: '无   id   任务', p: 1, due: '2026-12-20', at: 123 },
      { text: '   ' }
    ],
    archived: [
      { text: '无 id 归档', due: '2026-12-01', doneAt: 456 },
      { text: '无 id 归档', due: '2026-12-01', doneAt: 456 }
    ]
  };
  const s1 = Store.sanitizeList(raw);
  const s2 = Store.sanitizeList(raw);
  assert.equal(s1.tasks.length, 1);
  assert.equal(s1.archived.length, 1);
  assert.equal(s1.tasks[0].id, s2.tasks[0].id);
  assert.equal(s1.archived[0].id, s2.archived[0].id);

  const m1 = TodoTasks.mergeImport([], [], s1);
  const m2 = TodoTasks.mergeImport(m1.tasks, m1.archived, s2);
  assert.equal(m1.added, 2);
  assert.equal(m2.added, 0);

  // readImportFile 校验分支
  const p = (name) => path.join(dir, name);
  fs.writeFileSync(p('bom.json'), '\uFEFF' + JSON.stringify([{ text: 'BOM 纯数组' }]), 'utf8');
  const okBom = Store.readImportFile(p('bom.json'));
  assert.equal(okBom.ok, true);
  assert.equal(okBom.tasks.length, 1);

  fs.writeFileSync(p('newer.json'), JSON.stringify({ version: 99, tasks: [{ text: '未来' }] }), 'utf8');
  const errVer = Store.readImportFile(p('newer.json'));
  assert.equal(errVer.ok, false);
  assert.match(errVer.error, /v99/);

  fs.writeFileSync(p('bad.json'), '{bad', 'utf8');
  const errJson = Store.readImportFile(p('bad.json'));
  assert.equal(errJson.ok, false);
  assert.match(errJson.error, /合法的 JSON/);

  fs.writeFileSync(p('empty.json'), '{"tasks":[{"text":"   "}]}', 'utf8');
  const errEmpty = Store.readImportFile(p('empty.json'));
  assert.equal(errEmpty.ok, false);
  assert.match(errEmpty.error, /没有可识别的任务/);

  fs.writeFileSync(p('big.json'), '{}', 'utf8');
  fs.truncateSync(p('big.json'), Store.IMPORT_MAX_BYTES + 1);
  const errBig = Store.readImportFile(p('big.json'));
  assert.equal(errBig.ok, false);
  assert.match(errBig.error, /8 MB/);
});

test('rememberedDialogDir / rememberDialogDir / exportDefaultPath：目录记忆与失效回退', (t) => {
  const dir = makeTempDir(t);
  const docsDir = path.join(dir, 'docs');
  const savedDir = path.join(dir, 'saved');
  fs.mkdirSync(docsDir);
  fs.mkdirSync(savedDir);

  const svc = Store.createStore({
    appDir: dir,
    getDocumentsDir: () => docsDir,
    now: () => new Date(2026, 11, 13, 9, 0, 0).getTime()
  });
  t.after(() => svc.test.cancelWriteRetry());

  svc.set(Store.emptyStore());
  svc.rememberDialogDir(path.join(savedDir, 'todo.json'));
  assert.equal(svc.rememberedDialogDir(), savedDir);
  assert.equal(svc.exportDefaultPath(), path.join(savedDir, '便签TODO-2026-12-13.json'));

  fs.rmdirSync(savedDir);
  assert.equal(svc.rememberedDialogDir(), '');
  assert.equal(svc.get().settings.lastDialogDir, '');
  assert.equal(svc.exportDefaultPath(), path.join(docsDir, '便签TODO-2026-12-13.json'));
});
