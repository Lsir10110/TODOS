'use strict';

/*
 * 开发自检钩子：SMOKE / SHOT / MOTIONTEST / MOTIONSTRIP / SELFTEST / UITEST / CRASHTEST / DESK / AUTOTEST。
 * 只在带对应 STICKY_* 环境变量时由 main.js 装上，平时一行都不执行。
 * 刻意留在安装包里（package.json 的 files 含 dev/）：打包后的程序也能跑同一套回归。
 *
 * ctx 是 main.js 交出来的内部句柄（见 devContext()），这里不直接碰 main.js 的模块状态。
 */

const { app, BrowserWindow, screen, desktopCapturer, globalShortcut } = require('electron');
const fs = require('fs');
const path = require('path');
const TodoDates = require('../shared/dates');
const TodoTasks = require('../shared/tasks');

const PERF = process.env.STICKY_PERF === '1';

/* 测试里的"今天"和主进程/渲染层保持一致：STICKY_TODAY 合法时用它 */
function testToday() {
  return TodoDates.isValidDate(process.env.STICKY_TODAY) ? process.env.STICKY_TODAY : TodoDates.todayStr();
}

module.exports.install = function install(ctx) {
  const {
    win, store, APP_DIR, STORE_FILE, EXPANDED,
    readStore, writeStoreNow, test, normalizeList, sanitizeList, readImportFile, IMPORT_MAX_BYTES,
    rememberedDialogDir, exportDefaultPath,
    applyHotkey, registerAccel, applyAutostart, shouldNotifyAllDone,
    normalizeAppearance, clampNumber, zetaFromBounce, setCollapsed, setMode
  } = ctx;

  if (process.env.STICKY_SMOKE === '1') {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        // 顺带报出数据状态：启动后清单为空、却是只读/带异常提示的，一眼能看出来
        const rf = test.readFlags();
        console.log('SMOKE_OK tasks=' + store.tasks.length + ' readOnly=' + rf.readOnly +
          (rf.notice ? ' notice=' + rf.notice.message : ''));
        ctx.quit();
      }, 2500);
    });
  }

  // 开发辅助：STICKY_SHOT=输出目录 → 依次截展开态与三种收起态，然后退出
  if (process.env.STICKY_SHOT) {
    const outDir = process.env.STICKY_SHOT;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (name) => {
      console.log('[shot]', name, JSON.stringify(win.getBounds()));
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    };
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          fs.mkdirSync(outDir, { recursive: true });
          // 截图铺一层柔和底，导出的 PNG 不透明，避免看图软件把透明角当黑块
          await win.webContents.executeJavaScript("document.body.classList.add('shot'); true");
          await sleep(120);
          await shot('shot-expanded');
          await win.webContents.executeJavaScript("document.getElementById('btnDue').click(); true");
          await sleep(260);
          await shot('shot-due');
          await win.webContents.executeJavaScript("document.getElementById('btnDue').click(); true");
          await sleep(120);
          await win.webContents.executeJavaScript("document.querySelector('.due-chip:not(.today)').click(); true");
          await sleep(260);
          await shot('shot-due-row');
          await win.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true");
          await win.webContents.executeJavaScript("document.getElementById('openOverdue').click(); true");
          await sleep(500);
          await shot('shot-overdue');
          await win.webContents.executeJavaScript("document.getElementById('closeOverdue').click(); true");
          await sleep(420);
          await sleep(120);
          await win.webContents.executeJavaScript("document.getElementById('btnOpenSettings').click(); true");
          await sleep(650);
          await shot('shot-settings');
          await win.webContents.executeJavaScript("document.querySelector('#settings .sheet-body').scrollTop = 360; true");
          await sleep(320);
          await shot('shot-settings-window');
          await win.webContents.executeJavaScript("document.querySelector('#settings .sheet-body').scrollTop = 560; true");
          await sleep(320);
          await shot('shot-settings-keys');
          await win.webContents.executeJavaScript("document.querySelector('#settings .sheet-body').scrollTop = 0; true");
          await win.webContents.executeJavaScript("document.getElementById('closeSettings').click(); true");
          await sleep(500);
          setCollapsed(true, 'pill');
          await sleep(800);
          await shot('shot-pill');
          setMode('orb');
          await sleep(800);
          await shot('shot-orb');
          setMode('rail');
          await sleep(800);
          await shot('shot-rail');
          console.log('SHOT_OK');
        } catch (err) {
          console.error('[shot]', err);
        }
        ctx.quit();
      }, 1500);
    });
  }

  // 开发辅助：STICKY_MOTIONTEST=1 → 自动收起/展开各一次，配合 STICKY_PERF=1 采样
  if (process.env.STICKY_MOTIONTEST === '1') {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const m2 = process.env.STICKY_MOTION2 !== '0';
        const run = (code) => win.webContents.executeJavaScript(code);
        const digest = async (tag) => {
          if (!PERF) return;
          try {
            const d = await run('window.__perfDigest ? window.__perfDigest() : null');
            if (d && d.n) console.log('[perf:m2] %s rAF n=%d p50=%sms p95=%sms max=%sms', tag, d.n, d.p50, d.p95, d.max);
          } catch (_) { /* ignore */ }
        };
        await sleep(1200);
        if (m2) await run('window.__motion2 && window.__motion2.collapse(), true');
        else setCollapsed(true, store.settings.mode || 'pill');
        await sleep(1500);
        await digest('collapse');
        if (m2) await run('window.__motion2 && window.__motion2.expand(), true');
        else setCollapsed(false, store.settings.mode || 'pill');
        await sleep(1600);
        await digest('expand');
        ctx.quit();
      }, 600);
    });
  }

  // 开发辅助：STICKY_MOTIONSTRIP=目录 → MOTION2 收起/展开各逐帧 capturePage，供方案评审
  if (process.env.STICKY_MOTIONSTRIP && process.env.STICKY_MOTION2 !== '0') {
    const outDir = process.env.STICKY_MOTIONSTRIP;
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const fsx = require('fs');
        try { fsx.mkdirSync(outDir, { recursive: true }); } catch (_) { /* ignore */ }
        const run = (code) => win.webContents.executeJavaScript(code);
        console.log('[strip] url=%s slowProbe=%s', win.webContents.getURL(),
          await run('JSON.stringify({ slow: window.__motion2 && window.__motion2.slow, cls: document.body.className })'));
        const grab = async (tag, n, step) => {
          const t0 = Date.now();
          for (let i = 0; i < n; i++) {
            await sleep(step);
            try {
              const img = await win.webContents.capturePage();
              const ms = Date.now() - t0;
              const size = img.getSize();
              fsx.writeFileSync(path.join(outDir, `${tag}-${String(ms).padStart(4, '0')}ms.png`), img.toPNG());
              if (i === 0) console.log('[strip] %s first=%dms size=%dx%d', tag, ms, size.width, size.height);
            } catch (e) {
              console.log('[strip] grab failed', String(e && e.message));
            }
          }
        };
        const snap = async (name) => {
          try {
            const img = await win.webContents.capturePage();
            fsx.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
          } catch (_) { /* ignore */ }
        };
        await sleep(900);
        win.show();
        win.focus();
        try { await win.webContents.capturePage(); } catch (_) { /* warm up */ }
        await sleep(200);
        await run('window.__motion2 && window.__motion2.collapse(), true');
        await grab('collapse', 12, 28);
        await sleep(600);
        await snap('collapse-final-1');
        await sleep(400);
        await snap('collapse-final-2');
        await sleep(500);
        await run('window.__motion2 && window.__motion2.expand(), true');
        await grab('expand', 18, 28);
        await sleep(900);
        await snap('expand-final-1');
        await sleep(600);
        await snap('expand-final-2');
        await sleep(300);
        ctx.flush();
        console.log('STRIP_OK');
        ctx.quit();
      }, 700);
    });
  }

  // 开发辅助：STICKY_SELFTEST=1 → 通过渲染层真实 IPC 走一遍收起/展开/换形态/保存
  if (process.env.STICKY_SELFTEST === '1') {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const results = [];
        const check = (name, ok, extra) => {
          results.push((ok ? 'PASS ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
        };
        try {
          const run = (code) => win.webContents.executeJavaScript(code);
          if (win.getBounds().width !== EXPANDED.width) {
            await run("window.api.collapse({collapsed:false})");
            await sleep(750);
          }
          let b = win.getBounds();
          check('expanded-size', b.width === 320 && b.height === 452, JSON.stringify(b));
          const radius = await run("getComputedStyle(document.querySelector('.floater')).borderRadius");
          const cs = await run("CSS.supports('corner-shape','superellipse(1.6)')");
          check('css-radius', radius === '30px', radius + ' corner-shape=' + cs);
          await run("window.api.collapse({collapsed:true, mode:'orb'})");
          await sleep(750);
          b = win.getBounds();
          check('orb-size', b.width === 56 && b.height === 56, JSON.stringify(b));
          // 收起后面板必须真正从命中测试中退场，否则 header 的 OS 拖拽区会吞掉圆钮/边缘条的点击
          const panelVis = await run("getComputedStyle(document.querySelector('.panel')).visibility");
          check('panel-retired-when-collapsed', panelVis === 'hidden', panelVis);
          await run("window.api.setMode('rail')");
          await sleep(750);
          b = win.getBounds();
          check('rail-size', b.width === 12 && b.height === 132, JSON.stringify(b));
          const wa = screen.getPrimaryDisplay().workArea;
          await run(`window.api.railDrag({x:${wa.x + 40}, y:${wa.y + 240}})`);
          await run('window.api.railDragEnd()');
          await sleep(200);
          b = win.getBounds();
          check('rail-left-edge', b.x === wa.x && b.width === 12, JSON.stringify(b));
          check('rail-side-left', store.settings.railSide === 'left');
          await run(`window.api.railDrag({x:${wa.x + wa.width - 40}, y:${wa.y + 240}})`);
          await run('window.api.railDragEnd()');
          await sleep(200);
          b = win.getBounds();
          check('rail-right-edge', b.x + b.width === wa.x + wa.width, JSON.stringify(b));
          await run("window.api.collapse({collapsed:false})");
          await sleep(750);
          b = win.getBounds();
          check('expand-back', b.width === 320 && b.height === 452, JSON.stringify(b));
          // 托盘收起形态：展开态点「圆钮」交给渲染层走 MOTION2，窗口和内容在结束时一起换；
          // 已收起时换形态走瞬时回退，不留下"窗口动了、内容还没动"的中间态
          const trayPicked = ctx.trayPick('orb');
          await sleep(1000);
          b = win.getBounds();
          const trayShape = await run("document.body.dataset.shape");
          const trayState = await run("window.api.getState()");
          check('tray-motion2-collapse', trayPicked === true && b.width === 56 && b.height === 56 &&
            trayShape === 'orb' && trayState.collapsed === true && trayState.mode === 'orb',
            JSON.stringify({ b, trayShape, collapsed: trayState.collapsed, mode: trayState.mode }));
          await run("window.api.collapse({collapsed:false})");
          await sleep(900);
          const trayPicked2 = ctx.trayPick('rail');
          await sleep(260);
          b = win.getBounds();
          const railShape = await run("document.body.dataset.shape");
          const railState = await run("window.api.getState()");
          check('tray-mode-instant', trayPicked2 === true && b.width === 12 && b.height === 132 &&
            railShape === 'rail' && railState.mode === 'rail',
            JSON.stringify({ b, railShape, mode: railState.mode }));
          await run("window.api.collapse({collapsed:false})");
          await sleep(900);
          await run("window.api.setMode('pill', {instant:true})");
          // 系统「减少动态效果」：弹簧不再逐帧跑，收起要在一个 rAF 内落终态
          const canReduce = await run('!!(window.__motion2 && window.__motion2.reduce)');
          if (canReduce) {
            await run("window.__motion2.reduce(true); window.__motion2.collapse(); true");
            await sleep(260);
            b = win.getBounds();
            check('reduced-motion-instant', b.width === 274 && b.height === 52, JSON.stringify(b));
            await run("window.__motion2.reduce(false); window.api.collapse({collapsed:false}); true");
            await sleep(900);
          }
          // 窗口隐藏时托盘点形态：没有动画可看，直接瞬移到位，并记住展开位置
          win.hide();
          const hiddenPick = ctx.trayPick('orb');
          await sleep(300);
          b = win.getBounds();
          const hiddenState = await run("window.api.getState()");
          check('tray-hidden-instant', hiddenPick === true && b.width === 56 && b.height === 56 &&
            hiddenState.mode === 'orb' && hiddenState.collapsed === true,
            JSON.stringify({ b, mode: hiddenState.mode, collapsed: hiddenState.collapsed }));
          win.show();
          await run("window.api.collapse({collapsed:false})");
          await sleep(900);
          await run("window.api.setMode('pill', {instant:true})");
          await run("window.api.save({tasks:[{id:'x1',text:'自检任务',p:1,due:'2026-12-05'},{id:'x2',text:'坏日期',p:0,due:'2026-02-31'}],archived:[{id:'a9',text:'旧事',p:0,due:'2026-12-01',doneAt:1}],settings:{mode:'pill',theme:'mint',glass:70}})");
          await sleep(700);
          const st = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'tasks.json'), 'utf8'));
          check('save-tasks', st.tasks.length === 2 && st.tasks[0].text === '自检任务' && st.tasks[1].text === '坏日期');
          check('save-archived', st.archived.length === 1);
          check('save-settings', st.settings.theme === 'mint' && st.settings.glass === 70);
          const todayForTest = testToday();
          check('save-due',
            st.version === 2 && st.tasks[0].text === '自检任务' && st.tasks[0].due === '2026-12-05' &&
            st.tasks[1].due === todayForTest && st.archived[0].due === '2026-12-01');
          const migrated = normalizeList([{ id: 'm1', text: '旧任务', p: 0 }], false);
          check('store-migrate', migrated.length === 1 && migrated[0].due === todayForTest);
          const loaded = await run('window.api.load()');
          check('store-v2', loaded.version === 2 && loaded.tasks.every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.due)));
          const san = sanitizeList({
            tasks: [
              { id: 'k1', text: '  两个  空格 ', p: 1, due: '2026-12-05' },
              { id: 'k1', text: 'dup' },
              { text: '', due: '2026-01-01' },
              { id: 'k2', text: '坏日期', due: '2026-02-31' }
            ],
            archived: [{ text: 'finished', due: '2026-12-01' }]
          });
          check('import-sanitize',
            san.tasks.length === 2 && san.tasks[0].text === '两个 空格' && san.tasks[0].p === 1 && san.archived.length === 1);
          check('import-due', san.tasks[0].due === '2026-12-05' && san.tasks[1].due === todayForTest && san.archived[0].due === '2026-12-01');
          // 无 id 的导入项必须生成稳定 id，同一份文件重复导入按 id 去重；归档文件内也要去重
          const noId = {
            tasks: [{ text: '无 id 导入', p: 1, due: '2026-12-20', at: 123 }],
            archived: [{ text: '无 id 归档', due: '2026-12-01', doneAt: 456 }]
          };
          const i1 = sanitizeList(noId);
          const i2 = sanitizeList(noId);
          const firstImport = TodoTasks.mergeImport([], [], i1);
          const secondImport = TodoTasks.mergeImport(firstImport.tasks, firstImport.archived, i2);
          const dupArch = sanitizeList({
            archived: [
              { text: '重复归档', due: '2026-12-01', doneAt: 1 },
              { text: '重复归档', due: '2026-12-01', doneAt: 1 }
            ]
          });
          check('import-idempotent',
            i1.tasks[0].id === i2.tasks[0].id && i1.archived[0].id === i2.archived[0].id &&
            firstImport.added === 2 && secondImport.added === 0 && dupArch.archived.length === 1);
          // 目录记忆：存在的目录原样保留；被删掉的目录清空并回退
          const tmpDir = path.join(app.getPath('temp'), 'sticky-dircheck-' + Date.now());
          fs.mkdirSync(tmpDir, { recursive: true });
          store.settings.lastDialogDir = tmpDir;
          check('dir-memory-keep', rememberedDialogDir() === tmpDir && store.settings.lastDialogDir === tmpDir);
          const dp = exportDefaultPath();
          check('dir-memory-export-path', path.dirname(dp) === tmpDir && /^便签TODO-\d{4}-\d{2}-\d{2}\.json$/.test(path.basename(dp)));
          fs.rmSync(tmpDir, { recursive: true, force: true });
          check('dir-memory-fallback', rememberedDialogDir() === '' && store.settings.lastDialogDir === '');
          // 数据文件读取：正常 / 损坏 / 更高版本 / 不存在 / 读不了，各自的落点
          const probe = async () => {
            const s = await readStore();
            const rf = test.readFlags();
            return { s, ro: rf.readOnly, notice: rf.notice };
          };
          fs.writeFileSync(STORE_FILE, JSON.stringify({
            version: 2,
            tasks: [{ id: 'r1', text: '读回', p: 0, due: '2026-12-20', at: 5 }],
            archived: [{ id: 'r2', text: '归档', p: 0, due: '2026-12-01', doneAt: 6 }],
            settings: { theme: 'mint' }
          }));
          const rok = await probe();
          check('store-read-ok', !rok.ro && !rok.notice && rok.s.tasks.length === 1 && rok.s.tasks[0].due === '2026-12-20' &&
            rok.s.archived[0].due === '2026-12-01' && rok.s.settings.theme === 'mint');
          // 记事本保存的 UTF-8 会带 BOM：必须按正常文件读，不能备份成 .corrupt
          fs.writeFileSync(STORE_FILE, '\uFEFF' + JSON.stringify({
            version: 2,
            tasks: [{ id: 'rb', text: '带 BOM', p: 0, due: '2026-12-21', at: 7 }],
            archived: [],
            settings: {}
          }));
          const rbom = await probe();
          check('store-read-bom', !rbom.ro && !rbom.notice && rbom.s.tasks.length === 1 &&
            rbom.s.tasks[0].text === '带 BOM' && test.readFlags().bootWriteNeeded === false);
          // 旧版本才需要启动后写回；干净 v2 不再空写
          fs.writeFileSync(STORE_FILE, JSON.stringify({
            version: 1,
            tasks: [{ id: 'rv1', text: '旧格式', p: 0, due: '2026-12-22', at: 8 }],
            archived: [],
            settings: {}
          }));
          const rv1 = await probe();
          check('store-boot-write-old', !rv1.ro && rv1.s.tasks.length === 1 &&
            test.readFlags().bootWriteNeeded === true);
          fs.writeFileSync(STORE_FILE, JSON.stringify({
            version: 2,
            tasks: [{ id: 'rv2', text: '新格式', p: 0, due: '2026-12-23', at: 9 }],
            archived: [],
            settings: {}
          }));
          const rv2 = await probe();
          check('store-boot-write-clean', !rv2.ro && rv2.s.tasks.length === 1 &&
            test.readFlags().bootWriteNeeded === false);
          fs.writeFileSync(STORE_FILE, '{"version":2,"tasks":[{"id":"r1"');
          const rbk = await probe();
          check('store-read-corrupt', !rbk.ro && !!rbk.notice && rbk.s.tasks.length === 0 &&
            fs.readdirSync(APP_DIR).some((f) => /^tasks\.json\.corrupt-\d+$/.test(f)));
          const newerRaw = '{"version":99,"tasks":[{"id":"r1","text":"未来","p":0,"due":"2026-12-20"}]}';
          fs.writeFileSync(STORE_FILE, newerRaw);
          const rnew = await probe();
          check('store-read-newer', rnew.ro === true && !!rnew.notice && rnew.s.tasks.length === 1);
          check('store-readonly-nowrite', writeStoreNow() === true && fs.readFileSync(STORE_FILE, 'utf8') === newerRaw);
          fs.unlinkSync(STORE_FILE);
          const rmiss = await probe();
          check('store-read-missing', !rmiss.ro && !rmiss.notice && rmiss.s.tasks.length === 0);
          fs.mkdirSync(STORE_FILE);                 // 目录当文件读：读不了 → 只读
          const rbad = await probe();
          check('store-read-unreadable', rbad.ro === true && !!rbad.notice && rbad.s.tasks.length === 0);
          fs.rmdirSync(STORE_FILE);
          test.clearReadFlags();
          // 落盘失败：把临时文件的位置换成目录，制造一次真实的写失败
          fs.mkdirSync(STORE_FILE + '.tmp');
          test.resetWrites();
          const w = () => test.writes();
          check('write-fail-silent', writeStoreNow() === false && w().fails === 1 && !w().notified && w().pending);
          test.cancelWriteRetry();
          check('write-fail-notified', writeStoreNow() === false && w().fails === 2 && w().notified && w().dirty);
          fs.rmdirSync(STORE_FILE + '.tmp');
          test.cancelWriteRetry();
          check('write-recover', writeStoreNow() === true && w().fails === 0 && !w().notified && !w().dirty &&
            JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')).version === 2);
          // 全局热键：注册 / 非法组合 / 恢复
          const origHotkey = store.settings.hotkey;
          check('hotkey-register', applyHotkey('Control+Alt+F9') === true && globalShortcut.isRegistered('Control+Alt+F9'));
          check('hotkey-invalid', registerAccel('Bogus+Key') === false);
          store.settings.hotkey = origHotkey;
          check('hotkey-restore', applyHotkey(origHotkey, { fallback: true }) === true);
          // 开机自启：开发模式必须明确拒绝并给出原因；完成通知默认开启
          const as = applyAutostart(true);
          if (!app.isPackaged) {
            check('autostart-dev-unsupported', as.ok === false && as.supported === false && !!as.error);
          }
          check('notify-default', store.settings.notifyAllDone === true);
          check('appearance-normalize',
            normalizeAppearance('sepia') === 'system' &&
            normalizeAppearance('dark') === 'dark' &&
            ['system', 'light', 'dark'].includes(store.settings.appearance));
          // 逾期是派生视图：主清单只留今天及以后，逾期单独排序；输入数组不被搬动
          const odInput = [
            { id: 'm1', due: TodoDates.addDays(todayForTest, 1), p: 0, at: 2 },
            { id: 'm2', due: todayForTest, p: 1, at: 9 },
            { id: 'm3', due: todayForTest, p: 1, at: 3 },
            { id: 'm4', due: TodoDates.addDays(todayForTest, -1), p: 1, at: 8 },
            { id: 'm5', due: TodoDates.addDays(todayForTest, -2), p: 0, at: 9 }
          ];
          const odMain = TodoTasks.mainTasks(odInput, todayForTest);
          const odLate = TodoTasks.overdueTasks(odInput, todayForTest);
          check('overdue-partition',
            odMain.map((t) => t.id).join(',') === 'm3,m2,m1' &&
            odLate.map((t) => t.id).join(',') === 'm5,m4' &&
            odInput.map((t) => t.id).join(',') === 'm1,m2,m3,m4,m5');
          // 「今天全部完成」只认勾选完成把今天到期的清空：未来任务还剩多少不影响
          check('notify-reason',
            shouldNotifyAllDone('finish', 1, 0) === true &&
            shouldNotifyAllDone('finish', 2, 0) === true &&
            shouldNotifyAllDone(undefined, 1, 0) === false &&
            shouldNotifyAllDone('finish', 2, 1) === false &&
            shouldNotifyAllDone('finish', 1, 1) === false &&
            shouldNotifyAllDone('finish', 0, 0) === false);
          check('motion-default',
            store.settings.motionExpand === 460 &&
            store.settings.motionCollapse === 300 &&
            Math.abs(store.settings.motionBounce - 0.8) < 1e-9);
          check('motion-clamp',
            clampNumber(100, 240, 900, 460) === 240 &&
            clampNumber(2000, 240, 900, 460) === 900 &&
            zetaFromBounce(0) === 1 &&
            zetaFromBounce(0.8) > 0.8 && zetaFromBounce(0.8) < 0.9);
          // IPC 只认主窗口：另开一个用同一套 preload 的隐藏窗口，它的调用要全部落空、不动数据
          // （主进程会为此打几行 [ipc] rejected 日志，是预期的）
          const other = new BrowserWindow({
            show: false,
            webPreferences: {
              preload: path.join(__dirname, '..', 'preload.js'),
              contextIsolation: true, nodeIntegration: false, sandbox: true
            }
          });
          await other.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
          // 返回值先在页面里变成字符串：executeJavaScript 不认带 undefined 属性的对象
          const spy = JSON.parse(await other.webContents.executeJavaScript(`(async () => JSON.stringify({
            state: typeof (await window.api.getState()),
            loaded: typeof await window.api.load(),
            saved: typeof await window.api.save({ tasks: [{ id: 'spy', text: '不该被写入', due: '2026-12-05' }] })
          }))()`));
          const spyHidden = await other.webContents.executeJavaScript("window.api.hide(); true");
          other.destroy();
          check('ipc-sender-guard', !!spy && spy.state === 'undefined' && spy.loaded === 'undefined' &&
            spy.saved === 'undefined' && spyHidden === true && !store.tasks.some((t) => t.id === 'spy'), JSON.stringify(spy));
          // 页面不导航去别处、不开新窗口
          const urlBefore = win.webContents.getURL();
          await run("location.href = 'https://example.invalid/'; true");
          const opened = await run("window.open('about:blank') === null");
          await sleep(400);
          check('nav-guard', opened === true && win.webContents.getURL() === urlBefore, urlBefore);
          // 导入文件校验：太大 / 来自更高版本被拒并说明原因；带 BOM、没写版本号的旧文件照常能导
          const impFile = path.join(APP_DIR, 'import-probe.json');
          const probeImport = (content) => {
            fs.writeFileSync(impFile, content);
            return readImportFile(impFile);
          };
          fs.writeFileSync(impFile, '{}');
          fs.truncateSync(impFile, IMPORT_MAX_BYTES + 1);
          const big = readImportFile(impFile);
          const newer = probeImport('{"version":99,"tasks":[{"id":"n1","text":"未来"}]}');
          const bom = probeImport('\ufeff{"version":2,"tasks":[{"id":"b1","text":"带 BOM","due":"2026-12-24"}]}');
          const v1 = probeImport('[{"id":"o1","text":"纯数组"}]');
          const broken = probeImport('{"version":2,"tasks":[{"id":"x"');
          fs.unlinkSync(impFile);
          check('import-cap-size', big.ok === false && /8 MB/.test(big.error), big.error);
          check('import-cap-version', newer.ok === false && /v99/.test(newer.error) && /升级/.test(newer.error), newer.error);
          check('import-compatible', bom.ok === true && bom.tasks[0].due === '2026-12-24' &&
            v1.ok === true && v1.tasks.length === 1 && v1.tasks[0].due === todayForTest);
          check('import-broken', broken.ok === false && /不是有效的清单文件/.test(broken.error), broken.error);
        } catch (err) {
          check('exception', false, err && err.message);
        }
        console.log(results.join('\n'));
        console.log(results.every((r) => r.startsWith('PASS')) ? 'SELFTEST_OK' : 'SELFTEST_FAIL');
        ctx.quit();
      }, 1500);
    });
  }

  // 开发辅助：STICKY_UITEST=1 → 用真实鼠标事件点设置页「返回」，验证命中与关闭
  if (process.env.STICKY_UITEST === '1') {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const run = (code) => win.webContents.executeJavaScript(code);
        try {
          // 逾期入口 → 清单 → 一键改到今天 → 回主清单；导入一条昨天到期的任务来造场景
          const overdueOk = await run(`(async () => {
            const T = window.__uitest;
            const Du = window.TodoDates;
            const today = T.today();
            const yest = Du.addDays(today, -1);
            const id = 'ui-od-' + Date.now().toString(36);
            T.applyImport({ tasks: [{ id, text: 'UI 回归：逾期', p: 0, due: yest, at: 1 }], archived: [] });
            await new Promise((r) => setTimeout(r, 160));
            const badge = document.getElementById('openOverdue');
            const badgeOk = !badge.hidden && document.getElementById('overdueNum').textContent === '1';
            const inMainBefore = Array.from(document.querySelectorAll('#list .row'))
              .some((r) => r.textContent.includes('UI 回归：逾期'));
            badge.click();
            await new Promise((r) => setTimeout(r, 460));
            const row = Array.from(document.querySelectorAll('#overdueList .row'))
              .find((r) => r.textContent.includes('UI 回归：逾期'));
            const listed = !!row && /逾期 1 天/.test(row.textContent);
            // 逾期面板里的「选日期」气泡不能被 sheet 的 inert 锁住
            row.querySelector('.overdue-pick').click();
            await new Promise((r) => setTimeout(r, 260));
            const pop = document.getElementById('duePop');
            const pickOk = !pop.hidden && !pop.hasAttribute('inert') &&
              !document.getElementById('overdue').hasAttribute('inert');
            pop.querySelector('button[data-offset="0"]').click();
            await new Promise((r) => setTimeout(r, 460));
            const task = T.state().tasks.find((x) => x.id === id);
            const inMainAfter = Array.from(document.querySelectorAll('#list .row'))
              .some((r) => r.textContent.includes('UI 回归：逾期'));
            const moved = !!task && task.due === today && !inMainBefore && inMainAfter;
            document.getElementById('closeOverdue').click();
            await new Promise((r) => setTimeout(r, 420));
            return listed && badgeOk && pickOk && moved;
          })()`);
          console.log('[uitest] overdue entry/reschedule', overdueOk);
          await run("document.getElementById('btnOpenSettings').click(); true");
          await sleep(650);
          // 设置页打开：role/aria 正确，关闭的归档页与主界面进入 inert，焦点落到返回按钮
          const a11yOpen = JSON.parse(await run(`JSON.stringify((() => {
            const s = document.getElementById('settings');
            const a = document.getElementById('arch');
            return {
              role: s.getAttribute('role'),
              modal: s.getAttribute('aria-modal'),
              labelled: s.getAttribute('aria-labelledby'),
              title: !!document.getElementById('settingsTitle'),
              inert: s.hasAttribute('inert'),
              hidden: s.getAttribute('aria-hidden'),
              archInert: a.hasAttribute('inert'),
              panelInert: document.getElementById('panel').hasAttribute('inert'),
              pillInert: document.getElementById('pill').hasAttribute('inert'),
              focus: document.activeElement && document.activeElement.id,
              expanded: document.getElementById('btnOpenSettings').getAttribute('aria-expanded')
            };
          })())`));
          const a11yOpenOk = a11yOpen.role === 'dialog' && a11yOpen.modal === 'true' &&
            a11yOpen.labelled === 'settingsTitle' && a11yOpen.title && !a11yOpen.inert &&
            a11yOpen.hidden === null && a11yOpen.archInert && a11yOpen.panelInert &&
            a11yOpen.pillInert && a11yOpen.focus === 'closeSettings' && a11yOpen.expanded === 'true';
          console.log('[uitest] a11y open', JSON.stringify(a11yOpen));
          const cursor = await run("(() => { const a = document.getElementById('btnExport'); const b = document.getElementById('btnImport'); return [getComputedStyle(a).cursor, getComputedStyle(b).cursor]; })()");
          console.log('[uitest] data buttons cursor =', JSON.stringify(cursor));
          // 热键录制：点按钮 → 按 Ctrl+Alt+K → 应注册成功并显示新组合，再恢复 Alt+Space
          await run("document.getElementById('btnHotkey').click(); true");
          await sleep(200);
          const recording = await run("document.getElementById('btnHotkey').classList.contains('recording')");
          await run("window.dispatchEvent(new KeyboardEvent('keydown', { key:'k', code:'KeyK', ctrlKey:true, altKey:true, bubbles:true })); true");
          await sleep(600);
          const hotkeyText = await run("document.getElementById('hotkeyText').textContent");
          const hotkeySet = globalShortcut.isRegistered('Control+Alt+K');
          console.log('[uitest] hotkey recording=', recording, 'text=', hotkeyText, 'registered=', hotkeySet);
          await run("window.api.setHotkey('Alt+Space')");
          await sleep(300);
          const hotkeyBack = globalShortcut.isRegistered('Alt+Space');
          const hotkeyOk = recording && /Ctrl \+ Alt \+ K/.test(hotkeyText) && hotkeySet && hotkeyBack;
          // 开机自启：开发模式下点开关应提示原因且保持原状（不假设初始一定是关）
          const autoBefore = await run("document.querySelector('[data-switch=\"autostart\"]').classList.contains('on')");
          await run("document.querySelector('[data-switch=\"autostart\"]').click(); true");
          await sleep(350);
          const autoToast = await run("document.getElementById('toast').textContent");
          const autoOn = await run("document.querySelector('[data-switch=\"autostart\"]').classList.contains('on')");
          console.log('[uitest] autostart toast=', autoToast, 'before=', autoBefore, 'after=', autoOn);
          const autostartOk = autoOn === autoBefore && /开发模式/.test(autoToast);
          // 动效设置：改三个滑杆能落盘；点「恢复默认」回到 460/300/0.8
          const motionOk = await run(`(async () => {
            const exp = document.getElementById('motionExpandRange');
            const col = document.getElementById('motionCollapseRange');
            const bnc = document.getElementById('motionBounceRange');
            const reset = document.getElementById('btnMotionReset');
            if (!exp || !col || !bnc || !reset) return false;
            exp.value = '320'; exp.dispatchEvent(new Event('change', { bubbles: true }));
            col.value = '520'; col.dispatchEvent(new Event('change', { bubbles: true }));
            bnc.value = '2.0'; bnc.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 600));
            const st = await window.api.load();
            const saved = st && st.settings &&
              st.settings.motionExpand === 320 && st.settings.motionCollapse === 520 &&
              Math.abs(st.settings.motionBounce - 2.0) < 1e-6;
            reset.click();
            await new Promise((r) => setTimeout(r, 500));
            const st2 = await window.api.load();
            const restored = st2 && st2.settings &&
              st2.settings.motionExpand === 460 && st2.settings.motionCollapse === 300 &&
              Math.abs(st2.settings.motionBounce - 0.8) < 1e-6;
            return !!(saved && restored);
          })()`);
          console.log('[uitest] motion settings', motionOk);
          // 外观：三张卡能切 data-appearance 并落盘；最后回到跟随系统
          const appearanceOk = await run(`(async () => {
            const cards = Array.from(document.querySelectorAll('#appearanceCards .appearance-card'));
            if (cards.length !== 3) return false;
            const pick = async (v) => {
              const card = cards.find((c) => c.dataset.appearance === v);
              if (!card) return false;
              card.click();
              await new Promise((r) => setTimeout(r, 260));
              const st = await window.api.load();
              const shown = document.documentElement.dataset.appearance;
              const rightValue = v === 'system'
                ? (shown === 'light' || shown === 'dark')
                : shown === v;
              const roving = cards.every((c) => c.tabIndex === (c === card ? 0 : -1));
              return rightValue && roving &&
                card.classList.contains('on') &&
                card.getAttribute('aria-checked') === 'true' &&
                st.settings.appearance === v;
            };
            const darkOk = await pick('dark');
            const darkValue = document.documentElement.dataset.appearance;
            const lightOk = await pick('light');
            const lightValue = document.documentElement.dataset.appearance;
            const systemOk = await pick('system');
            return !!(darkOk && darkValue === 'dark' && lightOk && lightValue === 'light' && systemOk);
          })()`);
          console.log('[uitest] appearance', appearanceOk);
          // 输入框右侧「回车」按钮：填内容后点击应新增并清空
          const enterOk = await run(`(async () => {
            const input = document.getElementById('input');
            const btn = document.getElementById('btnAdd');
            if (!input || !btn) return false;
            const before = (await window.api.load()).tasks.length;
            input.value = 'UI 回归：点回车按钮';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            btn.click();
            await new Promise((r) => setTimeout(r, 450));
            const after = (await window.api.load());
            const added = after.tasks.some((t) => t.text === 'UI 回归：点回车按钮');
            const cleared = input.value === '';
            return added && cleared && after.tasks.length === before + 1;
          })()`);
          console.log('[uitest] enter button', enterOk);
          // 日期胶囊：输入框选「明天」→ 新增带 due；行内胶囊改到「后天」
          const dueOk = await run(`(async () => {
            const T = window.__uitest;
            const Du = window.TodoDates;
            const today = T.today();
            const btn = document.getElementById('btnDue');
            if (!btn) return false;
            btn.click();
            await new Promise((r) => setTimeout(r, 220));
            const quick = document.querySelector('.due-quick button[data-offset="1"]');
            if (!quick) return false;
            quick.click();
            await new Promise((r) => setTimeout(r, 160));
            const chipText = btn.textContent.trim();
            const input = document.getElementById('input');
            input.value = 'UI 回归：日期胶囊';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            document.getElementById('btnAdd').click();
            await new Promise((r) => setTimeout(r, 480));
            const st = await window.api.load();
            const added = st.tasks.find((t) => t.text === 'UI 回归：日期胶囊');
            const created = !!added && added.due === Du.addDays(today, 1) &&
              chipText === '明天' && btn.textContent.trim() === '今天';
            if (!added) return false;
            const row = Array.from(document.querySelectorAll('.row')).find((r) => r.textContent.includes('UI 回归：日期胶囊'));
            if (!row) return false;
            const rowChip = row.querySelector('.due-chip');
            rowChip.click();
            await new Promise((r) => setTimeout(r, 220));
            document.querySelector('.due-quick button[data-offset="2"]').click();
            await new Promise((r) => setTimeout(r, 480));
            const st2 = await window.api.load();
            const t2 = st2.tasks.find((t) => t.id === added.id);
            const row2 = Array.from(document.querySelectorAll('.row')).find((r) => r.textContent.includes('UI 回归：日期胶囊'));
            const chip2 = row2 && row2.querySelector('.due-chip');
            return !!(created && t2 && t2.due === Du.addDays(today, 2) && chip2 && chip2.textContent.trim() === '后天');
          })()`);
          console.log('[uitest] due chips', dueOk);
          const rect = await run("(() => { const r = document.getElementById('closeSettings').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()");
          const hit = await run("(() => { const r = document.getElementById('closeSettings').getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return el ? (el.id || el.className || el.tagName) : 'null'; })()");
          const before = await run("document.getElementById('settings').className");
          console.log('[uitest] rect', JSON.stringify(rect), 'hit=', hit, 'before=', before);
          win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 });
          win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 });
          await sleep(700);
          const after = await run("document.getElementById('settings').className");
          console.log('[uitest] after=', after);
          const sheetClosed = before.includes('open') && !after.includes('open');
          // 关闭后：sheet 重新 inert，主界面恢复可交互，焦点回到打开它的按钮
          const a11yClosed = JSON.parse(await run(`JSON.stringify((() => {
            const s = document.getElementById('settings');
            return {
              inert: s.hasAttribute('inert'),
              hidden: s.getAttribute('aria-hidden'),
              panelInert: document.getElementById('panel').hasAttribute('inert'),
              pillInert: document.getElementById('pill').hasAttribute('inert'),
              focus: document.activeElement && document.activeElement.id,
              expanded: document.getElementById('btnOpenSettings').getAttribute('aria-expanded')
            };
          })())`));
          const a11yClosedOk = a11yClosed.inert && a11yClosed.hidden === 'true' &&
            !a11yClosed.panelInert && !a11yClosed.pillInert &&
            a11yClosed.focus === 'btnOpenSettings' && a11yClosed.expanded === 'false';
          console.log('[uitest] a11y closed', JSON.stringify(a11yClosed));
          // 面板关闭后测焦点：日期气泡打开→Esc 回按钮；行文字聚焦→Enter 编辑→Esc 回文字
          const focusOk = await run(`(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const dueBtn = document.getElementById('btnDue');
            dueBtn.click();
            await wait(220);
            const pop = document.getElementById('duePop');
            const inPop = pop.contains(document.activeElement);
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            await wait(180);
            const dueBack = document.activeElement === dueBtn;
            const row = document.querySelector('#list .row');
            const txt = row && row.querySelector('.row-text');
            if (!txt) return false;
            txt.focus();
            txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await wait(140);
            const input = row.querySelector('.row-edit');
            const editIn = !!input && document.activeElement === input;
            if (input) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            await wait(180);
            const back = row.querySelector('.row-text');
            return !!(inPop && dueBack && editIn && back && document.activeElement === back);
          })()`);
          console.log('[uitest] focus', focusOk);
          // 勾选链路与撤回/导入：连点只归档一次、勾后立刻删除不归档、重绘不让已勾的行复活、
          // 撤回保留截止日期（已过期则抬到今天）、导入原样带回日期与创建时间
          const lock = await run(`(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const T = window.__uitest;
            const Du = window.TodoDates;
            if (!T) return { hook: false };
            const today = T.today();
            const tomorrow = Du.addDays(today, 1);
            const add = async (text, offset) => {
              if (offset != null) {
                document.getElementById('btnDue').click();
                await wait(200);
                document.querySelector('.due-quick button[data-offset="' + offset + '"]').click();
              }
              const input = document.getElementById('input');
              input.value = text;
              input.dispatchEvent(new Event('input', { bubbles: true }));
              document.getElementById('btnAdd').click();
              await wait(80);
              return T.state().tasks.find((x) => x.text === text);
            };
            const rowOf = (text) => Array.from(document.querySelectorAll('.row')).find((r) => r.textContent.includes(text));
            const archRow = (text) => Array.from(document.querySelectorAll('.arch-row')).find((r) => r.textContent.includes(text));
            const archCount = (id) => T.state().archived.filter((a) => a.id === id).length;
            const has = (id) => T.state().tasks.some((x) => x.id === id);
            // 1) 连点两下完成框
            const a = await add('UI 回归：连点', 1);
            rowOf('UI 回归：连点').querySelector('.check').click();
            rowOf('UI 回归：连点').querySelector('.check').click();
            await wait(900);
            const dbl = archCount(a.id) === 1 && !has(a.id);
            // 2) 勾选后立刻点同一行的 ×：算删除，不归档
            const c = await add('UI 回归：勾后删除', 0);
            const rowC = rowOf('UI 回归：勾后删除');
            rowC.querySelector('.check').click();
            rowC.querySelector('.del').click();
            await wait(900);
            const del = archCount(c.id) === 0 && !has(c.id);
            // 3) 勾选一行后删掉另一行：重绘不能让已勾的行变回未勾选
            const d = await add('UI 回归：勾选中的行', 0);
            const e = await add('UI 回归：被删的邻居', 0);
            rowOf('UI 回归：勾选中的行').querySelector('.check').click();
            rowOf('UI 回归：被删的邻居').querySelector('.del').click();
            const revived = !!rowOf('UI 回归：勾选中的行');
            await wait(900);
            const revive = !revived && archCount(d.id) === 1 && archCount(e.id) === 0;
            // 4) 撤回：截止日期原样带回；归档列表打开前不建 DOM，打开后立即可点
            const archBefore = document.querySelectorAll('.arch-row').length;
            document.getElementById('openArch').click();
            const archAfterOpen = document.querySelectorAll('.arch-row').length;
            const archLazy = archBefore === 0 && archAfterOpen > 0;
            archRow('UI 回归：连点').querySelector('button').click();
            const back = T.state().tasks.find((x) => x.id === a.id);
            const restore = !!back && back.due === tomorrow && archCount(a.id) === 0;
            // 5) 导入：due / at 原样带回，重复导入不新增；已过期的归档撤回后抬到今天
            // id 每次唯一，重复跑 UITEST 也不会被上一轮的数据干扰
            const impId = 'ui-imp-' + Date.now().toString(36);
            const impArchId = 'ui-impa-' + Date.now().toString(36);
            const batch = {
              tasks: [{ id: impId, text: 'UI 回归：导入', p: 0, due: '2026-12-24', at: 123 }],
              archived: [{ id: impArchId, text: 'UI 回归：导入归档', p: 1, due: '2026-01-10', doneAt: 456 }]
            };
            const first = T.applyImport(batch);
            const again = T.applyImport(batch);
            const it = T.state().tasks.find((x) => x.id === impId);
            const ia = T.state().archived.find((x) => x.id === impArchId);
            const imp = first === 2 && again === 0 && !!it && it.due === '2026-12-24' && it.at === 123 &&
              !!ia && ia.due === '2026-01-10' && ia.p === 1 && ia.doneAt === 456;
            archRow('UI 回归：导入归档').querySelector('button').click();
            const lifted = T.state().tasks.find((x) => x.id === impArchId);
            const lift = !!lifted && lifted.due === today;
            // 6) 双击改文字：回车保存、Esc 取消、!! 双向生效、编辑中途重绘不丢草稿
            document.getElementById('closeArch').click();
            const of = (id) => T.state().tasks.find((q) => q.id === id);
            const at = (id) => T.state().tasks.findIndex((q) => q.id === id);
            const edit = () => document.querySelector('.row-edit');
            const dblOn = (text) => rowOf(text).querySelector('.row-text').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            const key = (k) => edit().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
            const x = await add('UI 回归：待修改', 0);
            dblOn('UI 回归：待修改');
            const opened = !!edit() && edit().value === 'UI 回归：待修改';
            edit().value = 'UI 回归：草稿';
            T.rerender();
            T.rerender();
            const keptDraft = !!edit() && edit().value === 'UI 回归：草稿' && of(x.id).text === 'UI 回归：待修改';
            key('Escape');
            const cancelled = !edit() && of(x.id).text === 'UI 回归：待修改';
            dblOn('UI 回归：待修改');
            edit().value = 'UI 回归：已修改';
            key('Enter');
            // 页面持有焦点时，提交会让编辑框再收一次 blur：只能提交一次，行里只能有一份文字
            const textCount = () => rowOf('UI 回归：已修改').querySelectorAll('.row-text').length;
            const committed = !edit() && of(x.id).text === 'UI 回归：已修改' && textCount() === 1;
            dblOn('UI 回归：已修改');
            edit().value = 'UI 回归：已修改 !!';
            key('Enter');
            const marked = of(x.id).p === 1 && !!rowOf('UI 回归：已修改').querySelector('.em') && textCount() === 1;
            dblOn('UI 回归：已修改');
            const prefilled = !!edit() && edit().value === 'UI 回归：已修改 !!';
            edit().value = 'UI 回归：已修改';
            key('Enter');
            const unmarked = of(x.id).p === 0 && !rowOf('UI 回归：已修改').querySelector('.em');
            console.log('[uitest] edit parts', JSON.stringify({
              opened, keptDraft, cancelled, committed, marked, prefilled, unmarked, textCount: textCount()
            }));
            const editOk = opened && keptDraft && cancelled && committed && marked && prefilled && unmarked;
            // 7) 删除可撤销：提示条上的「撤销」和 Ctrl+Z 都把它放回原位（id / 截止日期不变）
            const u1 = await add('UI 回归：撤销一', 1);
            const u2 = await add('UI 回归：撤销二', 0);
            const i1 = at(u1.id);
            const i2 = at(u2.id);
            rowOf('UI 回归：撤销二').querySelector('.del').click();
            const undoShown = at(u2.id) < 0 && !!document.querySelector('#toast button');
            document.querySelector('#toast button').click();
            const toastEl = document.getElementById('toast');
            const restored = at(u2.id) === i2 && of(u2.id).due === u2.due && !toastEl.classList.contains('show');
            rowOf('UI 回归：撤销一').querySelector('.del').click();
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
            const restoredByKeys = at(u1.id) === i1 && of(u1.id).due === u1.due;
            const undoOk = undoShown && restored && restoredByKeys;
            // 8) 跨零点：停在过去的默认日期回到今天（选过的未来日期不动），新任务不带昨天的日期
            const yst = Du.addDays(today, -1);
            const dueBtn = document.getElementById('btnDue');
            T.setComposerDue(yst);
            T.fakeDay(yst);
            const travelled = T.checkDay() === true && dueBtn.textContent.trim() === '今天';
            T.setComposerDue(Du.addDays(today, 2));
            T.fakeDay(yst);
            const keptFuture = T.checkDay() === true && dueBtn.textContent.trim() === '后天';
            T.setComposerDue(yst);
            T.fakeDay(yst);
            const z = await add('UI 回归：跨零点', null);
            const addHealed = !!z && z.due === today && dueBtn.textContent.trim() === '今天';
            // 窗口聚焦 / 重新可见这两个入口也会触发检查
            T.setComposerDue(yst);
            T.fakeDay(yst);
            window.dispatchEvent(new Event('focus'));
            const onFocus = dueBtn.textContent.trim() === '今天';
            T.setComposerDue(yst);
            T.fakeDay(yst);
            document.dispatchEvent(new Event('visibilitychange'));
            const onVisible = dueBtn.textContent.trim() === '今天';
            const dayOk = travelled && keptFuture && addHealed && onFocus && onVisible;
            return { hook: true, dbl, del, revive, restore, imp, lift, editOk, undoOk, dayOk, archLazy, focused: document.hasFocus() };
          })()`);
          console.log('[uitest] finish lock / restore / import', JSON.stringify(lock));
          const lockOk = !!(lock && lock.hook && lock.dbl && lock.del && lock.revive && lock.restore && lock.imp &&
            lock.lift && lock.editOk && lock.undoOk && lock.dayOk && lock.archLazy);
          // 落盘失败 → 提示条 + 设置页「数据」留一行；写成功后撤掉
          test.resetWrites();
          fs.mkdirSync(STORE_FILE + '.tmp');
          const w1 = writeStoreNow();
          test.cancelWriteRetry();
          const w2 = writeStoreNow();
          test.cancelWriteRetry();
          await sleep(150);
          const warnShown = JSON.parse(await run("JSON.stringify({ toast: document.getElementById('toast').textContent, warn: document.getElementById('dataWarn').hidden ? '' : document.getElementById('dataWarn').textContent })"));
          fs.rmdirSync(STORE_FILE + '.tmp');
          writeStoreNow();
          await sleep(150);
          const warnCleared = await run("document.getElementById('dataWarn').hidden ? 'hidden' : document.getElementById('dataWarn').textContent");
          const toastAfter = await run("document.getElementById('toast').textContent");
          console.log('[uitest] write-state notice', JSON.stringify({ w1, w2, warnShown, warnCleared, toastAfter }));
          const writeOk = w1 === false && w2 === false && /保存失败/.test(warnShown.toast) && /重试/.test(warnShown.warn) &&
            warnCleared === 'hidden' && toastAfter === '数据已保存';
          const cursorOk = cursor.length === 2 && cursor.every((c) => c === 'pointer');
          const flags = { a11yOpenOk, a11yClosedOk, sheetClosed, cursorOk, hotkeyOk, autostartOk, motionOk, appearanceOk, enterOk, dueOk, focusOk, overdueOk, lockOk, archLazyOk: !!(lock && lock.archLazy), writeOk };
          console.log('[uitest] flags', JSON.stringify(flags));
          console.log(Object.values(flags).every(Boolean) ? 'UITEST_PASS' : 'UITEST_FAIL');
        } catch (err) {
          console.error('[uitest]', err);
        }
        ctx.quit();
      }, 1500);
    });
  }

  // 开发自检：STICKY_CRASHTEST=1 | hidden | loop → 强制崩掉渲染进程，
  // 验证 render-process-gone 的自动重载（藏着窗口时照常重载；一分钟内崩太多次就停手）
  if (process.env.STICKY_CRASHTEST) {
    const kind = process.env.STICKY_CRASHTEST;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let loads = 0;
    let final = false;
    win.webContents.on('did-finish-load', () => {
      loads += 1;
      setTimeout(async () => {
        try {
          if (loads === 1) {
            if (kind === 'hidden') win.hide();
            // 页面里留个标记：重载后它应该消失，证明确实换了个新页面
            await win.webContents.executeJavaScript('window.__beforeCrash = true; true');
            win.webContents.forcefullyCrashRenderer();
            return;
          }
          if (kind === 'loop') {
            // 首载 1 次 + 自动重载 3 次；第 4 次崩溃后主进程停手并把窗口藏起来，
            // 从托盘 / 热键唤出时再给一次机会
            if (final) return;
            await sleep(300);
            win.webContents.forcefullyCrashRenderer();
            if (loads < 4) return;
            await sleep(1500);
            const hid = !win.isVisible();
            final = true;
            ctx.toggleWindow();
            await sleep(1500);
            const p = JSON.parse(await win.webContents.executeJavaScript(
              'JSON.stringify({ api: !!window.api, toast: document.getElementById("toast").textContent })'));
            console.log('CRASHTEST loop ' + JSON.stringify({ loads, hid, visible: win.isVisible(), p }));
            console.log(loads === 5 && hid && win.isVisible() && p.api ? 'CRASHTEST_OK' : 'CRASHTEST_FAIL');
          } else {
            await sleep(kind === 'hidden' ? 2500 : 900);
            const p = JSON.parse(await win.webContents.executeJavaScript(
              'JSON.stringify({ api: !!window.api, marked: !!window.__beforeCrash, ' +
              'toast: document.getElementById("toast").textContent })'));
            const b = win.getBounds();
            const ok = p.api && !p.marked && /已自动恢复/.test(p.toast) &&
              b.width === EXPANDED.width && b.height === EXPANDED.height &&
              (kind !== 'hidden' || !win.isVisible());
            console.log('CRASHTEST ' + kind + ' ' + JSON.stringify({ loads, p, bounds: b, visible: win.isVisible() }));
            console.log(ok ? 'CRASHTEST_OK' : 'CRASHTEST_FAIL');
          }
        } catch (err) {
          console.error('CRASHTEST_FAIL', err && err.message);
        }
        if (loads > 1) ctx.quit();
      }, 400);
    });
  }

  // 开发辅助：截图时抓桌面合成窗口（STICKY_DESK=输出 png）
  if (process.env.STICKY_DESK) {
    const deskOut = process.env.STICKY_DESK;
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          try { win.show(); win.focus(); } catch (e) { /* ignore */ }
          await new Promise((r) => setTimeout(r, 350));
          const b = win.getBounds();
          const d = screen.getDisplayMatching(b);
          const scale = d.scaleFactor;
          const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: {
              width: Math.round(d.size.width * scale),
              height: Math.round(d.size.height * scale)
            }
          });
          const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
          const pad = 40;
          const thumb = src.thumbnail;
          const size = thumb.getSize();
          const x = Math.max(0, Math.round((b.x - d.bounds.x) * scale) - pad);
          const y = Math.max(0, Math.round((b.y - d.bounds.y) * scale) - pad);
          const w = Math.min(Math.round(b.width * scale) + pad * 2, size.width - x);
          const h = Math.min(Math.round(b.height * scale) + pad * 2, size.height - y);
          const img = thumb.crop({ x, y, width: w, height: h });
          fs.writeFileSync(deskOut, img.toPNG());
          try {
            const info = await win.webContents.executeJavaScript(
              `(() => { const f = document.querySelector('.floater'); const cs = getComputedStyle(f);` +
              `return JSON.stringify({ bg: cs.backgroundImage, ga: getComputedStyle(document.documentElement).getPropertyValue('--ga').trim(),` +
              ` bf: cs.backdropFilter, native: !!(document.querySelector('#floater') && document.body.className) }); })()`
            );
            console.log('CSSINFO ' + info);
          } catch (e) { console.warn('[cssinfo]', e && e.message); }
          console.log('DESK_OK ' + JSON.stringify(b));
        } catch (err) {
          console.error('[desk]', err);
        }
        ctx.quit();
      }, 2500);
    });
  }
};

/* 仅打包后：写一次开机登录项、读回、撤销，验证注册链路 */
module.exports.autotest = function autotest(ctx) {
  const { autoStarted, applyAutostart, autostartInfo } = ctx;
  setTimeout(() => {
    const on = applyAutostart(true);
    const readOn = autostartInfo().enabled;
    const off = applyAutostart(false);
    const readOff = autostartInfo().enabled;
    console.log('AUTOTEST on=' + JSON.stringify(on), 'read=' + readOn, 'off=' + JSON.stringify(off), 'read2=' + readOff, 'autoStarted=' + autoStarted);
    console.log(on.ok && readOn && off.ok && !readOff ? 'AUTOTEST_PASS' : 'AUTOTEST_FAIL');
    ctx.quit();
  }, 1800);
};
