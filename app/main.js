'use strict';

/*
 * 便签 TODO · 主进程
 * ------------------------------------------------------------
 * 承担四件事：
 *   1. 窗口（透明无边框、置顶、三种收起形态的几何与 setBounds）
 *   2. 手动拖拽（收起态要"点哪都能拖"，drag-region 会吞掉 click，所以自己实现）
 *   3. 数据（%APPDATA%\StickyTodo\tasks.json，原子写 + 每日备份）
 *   4. 托盘 / 全局热键 / 单实例
 *
 * 结构参考了 MIT 协议的 desk-todo（https://github.com/juipper/desk-todo），
 * 在其窗口/存储/托盘骨架上增加了三形态几何与拖拽/peek 能力。
 */

const {
  app, BrowserWindow, ipcMain, Tray, Menu, globalShortcut, Notification,
  nativeImage, screen, shell, dialog, session, nativeTheme
} = require('electron');
const fs = require('fs');
const path = require('path');
const url = require('url');
const TodoDates = require('./shared/dates');
const { clampNumber, zetaFromBounce, motionParams, springValue } = require('./shared/motion');
// 几何常量与算法在 shared/geometry.js，渲染层用同一份算 MOTION2 的目标矩形
const Geo = require('./shared/geometry');
const { EXPANDED, COLLAPSED, MODES, RAIL_PEEK } = Geo;
const Store = require('./main/store');
const {
  STORE_VERSION, FALLBACK_HOTKEY, IMPORT_MAX_BYTES, DEFAULTS,
  normalizeAppearance, normalizeList, sanitizeList, readImportFile
} = Store;

/* ---------------- 数据目录 ---------------- */
const APP_DIR = process.env.STICKY_DATA_DIR || path.join(app.getPath('appData'), 'StickyTodo');
const PROFILE_DIR = path.join(APP_DIR, 'profile'); // Chromium 缓存，和 tasks.json 分开
try {
  if (!fs.existsSync(PROFILE_DIR)) fs.mkdirSync(PROFILE_DIR, { recursive: true });
} catch (e) { /* 不可建时退回默认 userData */ }
app.setPath('userData', PROFILE_DIR);
const STORE_FILE = path.join(APP_DIR, 'tasks.json');

// 让原生菜单/对话框和 prefers-color-scheme 跟随应用内的外观设置
function applyNativeAppearance(v) {
  try { nativeTheme.themeSource = normalizeAppearance(v); } catch (_) { /* ignore */ }
}
let hotkeyRegistered = false;
const APP_USER_MODEL_ID = 'com.local.stickytodo';
const AUTOSTART_ARG = '--autostart';          // 开机自启时附加参数：静默启动、不抢焦点
const autoStarted = process.argv.includes(AUTOSTART_ARG);

let store = null;
let win = null;
let tray = null;
let isQuitting = false;
let collapsed = false;
let mode = 'pill';
let sessionEnding = false;   // 系统正在关机 / 注销，不要弹对话框拖住关机
const CRASH_WINDOW_MS = 60000;
const CRASH_RELOAD_LIMIT = 3;  // 一分钟内最多自动重载这么多次
const crashTimes = [];         // 渲染进程崩溃的时间戳（不含退出时的正常结束）
let rendererGone = false;    // 崩得太频繁、不再自动重载：窗口已藏起，下一次唤出时再试一次
let rendererReady = false;   // 页面已加载完，可以接收托盘形态命令
let reducedMotion = false;   // 系统「减少动态效果」：窗口补间直接落终态（渲染层同步过来）
let trayPending = null;      // 托盘形态命令等待渲染层完成：{ mode, at }
let trayTimer = null;
let animTimer = null;
let peekWatchTimer = null;   // 边缘条探头兜底轮询：pointerleave 丢失时主动缩回
let dragState = null;
let railDragging = false;
let sessionBounds = null;   // 本次运行的展开态位置（关掉"记住位置"时只活在内存里）

/* ---------------- 存储（逻辑见 main/store.js） ---------------- */
function sendWriteState(payload) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('store:write-state', payload);
}

const storeSvc = Store.createStore({
  appDir: APP_DIR,
  storeFile: STORE_FILE,
  getDocumentsDir: () => app.getPath('documents'),
  onWriteState: sendWriteState
});
const ensureDir = () => storeSvc.ensureDir();
const readStore = () => storeSvc.readStore();
const writeStoreNow = () => storeSvc.writeStoreNow();
const scheduleWrite = () => storeSvc.scheduleWrite();
const flushWrite = () => storeSvc.flushWrite();
const rememberedDialogDir = () => storeSvc.rememberedDialogDir();
const rememberDialogDir = (p) => storeSvc.rememberDialogDir(p);
const exportDefaultPath = () => storeSvc.exportDefaultPath();

/* 自检收尾：先把改动落盘再退出（写不进去时仍会被 before-quit 的确认拦住） */
function quitNow() {
  flushWrite();
  isQuitting = true;
  app.quit();
}

/* ---------------- 几何 ---------------- */
function displayFor(bounds) {
  const b = bounds || { x: 0, y: 0, width: EXPANDED.width, height: EXPANDED.height };
  try {
    return screen.getDisplayMatching(b);
  } catch (e) {
    return screen.getPrimaryDisplay();
  }
}

function clampToWorkArea(b) {
  return Geo.clampToWorkArea(b, displayFor(b).workArea);
}

/** 展开态矩形（只存 x/y，宽高固定） */
function expandedRect() {
  const saved = sessionBounds || (store && store.settings && store.settings.bounds);
  const wa = screen.getPrimaryDisplay().workArea;
  const base = (saved && typeof saved.x === 'number' && typeof saved.y === 'number')
    ? saved
    : { x: wa.x + wa.width - EXPANDED.width - 32, y: wa.y + 72 };
  return clampToWorkArea({ x: base.x, y: base.y, width: EXPANDED.width, height: EXPANDED.height });
}

/** 由展开态推导当前收起形态的矩形 */
function collapsedRect(which) {
  const exp = expandedRect();
  if (which === 'pill') {
    return clampToWorkArea({ x: exp.x, y: exp.y, width: COLLAPSED.pill.width, height: COLLAPSED.pill.height });
  }
  if (which === 'orb') {
    return clampToWorkArea({
      x: exp.x + EXPANDED.width - COLLAPSED.orb.width,
      y: exp.y + EXPANDED.height - COLLAPSED.orb.height,
      width: COLLAPSED.orb.width,
      height: COLLAPSED.orb.height
    });
  }
  // rail：贴当前屏左/右缘，垂直位置由 railRatio 决定（可在收起态拖动调整）
  return Geo.railRect(displayFor(exp).workArea, store.settings.railSide, Number(store.settings.railRatio));
}

/** 从边缘条展开时，窗口贴到边缘的展开矩形（保证边缘条在窗口内可见） */
function railAlignedExpandedRect() {
  const r = collapsedRect('rail');
  const wa = displayFor(r).workArea;
  const side = store.settings.railSide === 'left' ? 'left' : 'right';
  const x = side === 'left' ? wa.x : wa.x + wa.width - EXPANDED.width;
  const centerY = r.y + r.height / 2;
  const y = Math.round(
    Math.min(Math.max(centerY - EXPANDED.height / 2, wa.y), wa.y + wa.height - EXPANDED.height)
  );
  return { x, y, width: EXPANDED.width, height: EXPANDED.height };
}

/* 显示器拔插 / 分辨率或 DPI 变化后，把窗口拉回当前工作区。
   收起态按锚点重算，展开态夹到最近的显示器；位置记忆跟着更新。 */
function reclampWindowToDisplays() {
  if (!win || win.isDestroyed()) return;
  clearInterval(animTimer);
  const target = collapsed ? collapsedRect(mode) : clampToWorkArea(win.getBounds());
  win.setBounds(target, false);
  if (!collapsed && store && store.settings.rememberPosition !== false) {
    sessionBounds = { x: target.x, y: target.y };
    store.settings.bounds = { x: target.x, y: target.y };
    scheduleWrite();
  }
  sendState();
}

/** 边缘条在"贴边展开窗口"里的局部矩形，渲染层用它做动画起点 */
function railShellInExpanded() {
  const r = collapsedRect('rail');
  const exp = railAlignedExpandedRect();
  return { left: r.x - exp.x, top: r.y - exp.y, width: r.width, height: r.height };
}
const PERF = process.env.STICKY_PERF === '1';
/* 开发自检钩子的总开关：带了其中任一环境变量，才把 dev/hooks.js 装上 */
const DEV_HOOKS = Object.keys(process.env).some((k) =>
  /^STICKY_(SMOKE|SHOT|MOTIONTEST|MOTIONSTRIP|SELFTEST|UITEST|DESK|CRASHTEST)$/.test(k));

function perfStats(list) {
  if (!list.length) return { n: 0, p50: 0, p95: 0, max: 0 };
  const a = list.slice().sort((x, y) => x - y);
  const q = (p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
  return {
    n: a.length,
    p50: Math.round(q(0.5) * 100) / 100,
    p95: Math.round(q(0.95) * 100) / 100,
    max: Math.round(a[a.length - 1] * 100) / 100
  };
}

function applyBounds(target, opts) {
  if (!win || win.isDestroyed()) return;
  const t = {
    x: Math.round(target.x),
    y: Math.round(target.y),
    width: Math.round(target.width),
    height: Math.round(target.height)
  };

  // 窗口级补间默认开启：外壳弹簧，内容由渲染层"先淡出、晚淡入"配合。
  // 透明窗口在个别显卡上逐帧 setBounds 可能闪，可用 STICKY_ANIMATE=0 关掉。
  // 系统开了「减少动态效果」或调用方要求瞬时，直接落终态。
  if ((opts && opts.instant) || reducedMotion) {
    clearInterval(animTimer);
    win.setBounds(t, false);
    return;
  }
  if (process.env.STICKY_ANIMATE === '0') {
    clearInterval(animTimer);
    win.setBounds(t, false);
    return;
  }
  const expand = !!(opts && opts.expand);
  const mp = motionParams((store && store.settings) || DEFAULTS.settings, expand);
  const dur = mp.dur;
  const perfDurs = [];
  const perfTicks = [];
  if (PERF) {
    try { win.webContents.executeJavaScript('window.__perfMark && window.__perfMark()'); } catch (_) { /* ignore */ }
  }
  clearInterval(animTimer);
  const from = win.getBounds();
  const t0 = Date.now();
  animTimer = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(animTimer); return; }
    const now = Date.now();
    const k = Math.min(1, (now - t0) / dur);
    const e = springValue(k, mp.zeta, mp.omega);
    const frame = {
      x: Math.round(from.x + (t.x - from.x) * e),
      y: Math.round(from.y + (t.y - from.y) * e),
      width: Math.round(from.width + (t.width - from.width) * e),
      height: Math.round(from.height + (t.height - from.height) * e)
    };
    if (PERF) {
      const b0 = performance.now();
      win.setBounds(frame, false);
      perfDurs.push(performance.now() - b0);
      perfTicks.push(now - t0);
    } else {
      win.setBounds(frame, false);
    }
    if (k >= 1) {
      clearInterval(animTimer);
      win.setBounds(t, false);
      if (PERF) {
        const sb = perfStats(perfDurs);
        win.webContents.executeJavaScript('window.__perfDigest ? window.__perfDigest() : null')
          .then((raf) => {
            console.log('[perf] morph=%s dur=%dms  setBounds: n=%d p50=%sms p95=%sms max=%sms  span=%sms',
              expand ? 'expand' : 'collapse', dur, sb.n, sb.p50, sb.p95, sb.max, (now - t0));
            if (raf) console.log('[perf] rAF: n=%d p50=%sms p95=%sms max=%sms', raf.n, raf.p50, raf.p95, raf.max);
          })
          .catch(() => {});
      }
    }
  }, 16);
}

/* ---------------- 状态同步 ---------------- */
function statePayload() {
  const s = (store && store.settings) || DEFAULTS.settings;
  return {
    collapsed,
    mode,
    railSide: s.railSide === 'left' ? 'left' : 'right',
    hotkey: s.hotkey || FALLBACK_HOTKEY,
    hotkeyOk: hotkeyRegistered,
    autostart: !!s.autostart,
    autostartSupported: app.isPackaged,
    motion: {
      expand: s.motionExpand,
      collapse: s.motionCollapse,
      bounce: s.motionBounce
    },
    railShell: store ? railShellInExpanded() : null,
    version: app.getVersion(),  // 页脚与设置页显示的版本号，只认 package.json
    dataDir: APP_DIR,
    storeFile: STORE_FILE
  };
}

function sendState() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('win:state', statePayload());
  }
}

/* ---------------- 全局热键 ---------------- */
function prettyAccel(accel) {
  return String(accel || '')
    .split('+')
    .map((s) => (s === 'Control' ? 'Ctrl' : s === 'Super' ? 'Win' : s))
    .join(' + ');
}

function registerAccel(accel) {
  try {
    return globalShortcut.register(accel, toggleWindow);
  } catch (e) {
    return false;
  }
}

// 启动/兜底用：失败时退回 Control+Alt+Space，并把实际生效的组合键写回 settings
function applyHotkey(accel, opts) {
  const fallback = !!(opts && opts.fallback);
  globalShortcut.unregisterAll();
  let ok = registerAccel(accel);
  if (!ok && fallback) {
    ok = registerAccel(FALLBACK_HOTKEY);
    if (ok) {
      store.settings.hotkey = FALLBACK_HOTKEY;
      scheduleWrite();
      console.warn('[hotkey] fallback to ' + FALLBACK_HOTKEY);
    }
  }
  hotkeyRegistered = !!ok;
  refreshTrayMenu();
  return ok;
}

/* ---------------- 开机自启 / 完成通知 ---------------- */
// 便携版每次启动会解压到临时目录，process.execPath 指向临时副本，不能写进登录项。
// electron-builder 的 portable 目标会把原始 exe 路径放进 PORTABLE_EXECUTABLE_FILE。
function autostartExe() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function autostartInfo() {
  if (!app.isPackaged) return { supported: false, enabled: false };
  try {
    // Windows 下 getLoginItemSettings 需要带上注册时写入的 args 才能匹配到同一条目
    const s = app.getLoginItemSettings({ path: autostartExe(), args: [AUTOSTART_ARG] });
    return { supported: true, enabled: !!s.openAtLogin };
  } catch (e) {
    console.warn('[autostart] read failed:', e && e.message);
    return { supported: false, enabled: false };
  }
}

function applyAutostart(enabled) {
  if (!app.isPackaged) {
    return { ok: false, supported: false, autostart: false, error: '开发模式下不可用，打包后生效' };
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      path: autostartExe(),
      args: enabled ? [AUTOSTART_ARG] : []
    });
    const info = autostartInfo();
    store.settings.autostart = info.enabled;
    scheduleWrite();
    sendState();
    return { ok: true, supported: true, autostart: info.enabled };
  } catch (e) {
    return {
      ok: false, supported: true,
      autostart: !!store.settings.autostart,
      error: '写入开机启动项失败：' + (e && e.message ? e.message : e)
    };
  }
}

/* 「今天全部完成」通知的触发条件：勾选完成把**今天到期**的待办清空才发。
   删除、导入、改设置都不发；未来任务还剩多少不影响。 */
function shouldNotifyAllDone(reason, todayBefore, todayAfter) {
  return reason === 'finish' && todayBefore > 0 && todayAfter === 0;
}

/* 测试/截图可冻结"今天"；通知计数必须和渲染层看到的是同一天 */
function todayForNotify() {
  const frozen = process.env.STICKY_TODAY;
  return TodoDates.isValidDate(frozen) ? frozen : TodoDates.todayStr();
}

function notifyAllDone() {
  try {
    if (!store || !store.settings || store.settings.notifyAllDone === false) return;
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: '今天的任务全部完成',
      body: '今天到期的事都做完了，休息一下 ☕',
      silent: false
    });
    n.on('click', () => {
      if (win && !win.isDestroyed()) { win.show(); win.focus(); }
    });
    n.show();
  } catch (e) {
    console.warn('[notify] failed:', e && e.message);
  }
}

/* ---------------- 窗口 ---------------- */
function createWindow() {
  collapsed = process.env.STICKY_SHOT ? false : !!(store.settings && store.settings.collapsed);
  mode = process.env.STICKY_SHOT
    ? 'pill'
    : (MODES.includes(store.settings && store.settings.mode) ? store.settings.mode : 'pill');

  const bounds = collapsed ? collapsedRect(mode) : expandedRect();

  win = new BrowserWindow({
    ...bounds,
    // toolbar 映射到 Win32 的 WS_EX_TOOLWINDOW：不进任务栏/Alt+Tab，
    // 并且能突破 Windows 对普通窗口 ~30px 的最小宽度限制（边缘条 12px 依赖这一点）
    type: 'toolbar',
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: !!store.settings.alwaysOnTop,
    backgroundColor: '#00000000',
    show: false,
    hasShadow: false,
    title: '便签 TODO',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,            // 渲染进程拿不到 Node，preload 只能用 electron 的 ipcRenderer / contextBridge
      spellcheck: false
    }
  });

  if (store.settings.alwaysOnTop) {
    try { win.setAlwaysOnTop(true, 'floating'); } catch (e) { /* ignore */ }
  }

  // 玻璃只走 CSS：透明窗 + 半透明白卡（圆角完全由页面控制）。
  // 原生亚克力已移除：Windows 下材质铺满矩形、不跟随 CSS 圆角，会露出直角色块。

  // 页面只有这一个、内容全部在本地：不开新窗口、不导航去别处、不嵌 webview，也不向系统申请任何权限
  const APP_URL = url.pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, target) => {
    if (String(target).split(/[?#]/)[0] !== APP_URL) e.preventDefault();
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  // 渲染层写错的报错要能看到
  win.webContents.on('console-message', (...args) => {
    try {
      if (args[0] && typeof args[0] === 'object' && typeof args[0].level !== 'undefined') {
        const d = args[0];
        if (d.level === 'error' || d.level === 'warning') {
          console.error('[renderer:' + d.level + ']', d.message, (d.sourceId || '') + ':' + d.lineNumber);
        }
      } else if (typeof args[1] === 'number') {
        const level = args[1];
        const message = args[2];
        if (level >= 2) console.error('[renderer]', message, (args[4] || '') + ':' + args[3]);
      }
    } catch (_) { /* ignore */ }
  });

  // 托盘形态命令只发给随时能接活的页面：重载/崩溃期间标记为未就绪，主进程走瞬时回退
  win.webContents.on('did-start-loading', () => { rendererReady = false; });
  win.webContents.on('did-finish-load', () => { rendererReady = true; });

  const query = {};
  query.appearance = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  if (process.env.STICKY_PERF === '1') query.perf = '1';
  if (process.env.STICKY_MOTION2 !== '0') query.motion2 = '1';
  if (process.env.STICKY_M2_SLOW) query.slow = String(process.env.STICKY_M2_SLOW);
  // 测试/截图可冻结"今天"；非法值忽略，别让查询参数把日期搞坏
  if (TodoDates.isValidDate(process.env.STICKY_TODAY)) query.today = process.env.STICKY_TODAY;
  if (process.env.STICKY_MORPHFX === '0') query.nofx = '1';
  if (process.env.STICKY_NOFADE === '1') query.nofade = '1';
  if (process.env.STICKY_UITEST === '1') query.uitest = '1';
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'),
    Object.keys(query).length ? { query } : undefined);

  win.once('ready-to-show', () => {
    if (!autoStarted) win.show();  // 开机自启：静默进托盘，不抢焦点
    sendState();
  });

  /* 渲染进程崩了（多半是显卡驱动或 Chromium 自身）：数据都在主进程，重载页面就回来了。
     窗口藏着时也照常重载；一分钟内崩得太频繁就不再自动重载，把窗口藏起来，免得无限闪 */
  win.webContents.on('render-process-gone', (_e, details) => {
    rendererReady = false;
    const expected = details.reason === 'clean-exit' || isQuitting || sessionEnding;
    console.error('[renderer] gone reason=' + details.reason + ' exitCode=' + details.exitCode +
      (expected ? ' (quitting)' : ''));
    if (expected || !win || win.isDestroyed()) return;
    const now = Date.now();
    crashTimes.push(now);
    while (now - crashTimes[0] >= CRASH_WINDOW_MS) crashTimes.shift();
    if (crashTimes.length > CRASH_RELOAD_LIMIT) {
      // 崩个不停就不自动重载了。渲染进程没了，窗口只剩一块看不见却挡点击的透明区域，先藏起来；
      // 之后每次从托盘 / 热键唤出再给一次机会，见 ensureRenderer()
      console.error('[renderer] crashed too often, hiding the window');
      rendererGone = true;
      if (win.isVisible()) win.hide();
      return;
    }
    win.webContents.reload();
  });

  // 开发自检钩子（SMOKE / SELFTEST / UITEST / SHOT 等）：只在带环境变量时才装，见 dev/hooks.js
  if (DEV_HOOKS) require('./dev/hooks').install(devContext());

  // 用户拖动（原生）后记录位置
  win.on('moved', () => {
    if (!win || win.isDestroyed()) return;
    if (collapsed) return; // 收起态由手动拖拽走 IPC，这里不处理
    const b = win.getBounds();
    sessionBounds = { x: b.x, y: b.y };
    if (store.settings.rememberPosition !== false) {
      store.settings.bounds = { x: b.x, y: b.y };
      scheduleWrite();
    }
  });

  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

/* ---------------- 收起 / 展开 / 换形态 ---------------- */
function setCollapsed(next, nextMode, opts) {
  if (!win || win.isDestroyed()) return;
  clearPeekWatch();
  const m = MODES.includes(nextMode) ? nextMode : mode;
  const instant = !!(opts && opts.instant);

  if (next) {
    if (!collapsed) {
      // 从展开态收起：先记住当前位置
      const b = win.getBounds();
      sessionBounds = { x: b.x, y: b.y };
      if (store.settings.rememberPosition !== false) {
        store.settings.bounds = sessionBounds;
      }
    }
    collapsed = true;
    mode = m;
    applyBounds(collapsedRect(mode), { expand: false, instant });
  } else {
    collapsed = false;
    mode = m;
    applyBounds(expandedRect(), { expand: true, instant });
  }

  store.settings.collapsed = collapsed;
  store.settings.mode = mode;
  scheduleWrite();
  sendState();
}

function setMode(nextMode, opts) {
  if (!MODES.includes(nextMode)) return;
  clearPeekWatch();
  mode = nextMode;
  store.settings.mode = mode;
  if (collapsed && win && !win.isDestroyed()) {
    applyBounds(collapsedRect(mode), { expand: false, instant: !!(opts && opts.instant) });
  }
  scheduleWrite();
  sendState();
}

/* ---------------- 拖拽（收起态用） ---------------- */
function clampPosition(x, y, w, h) {
  const r = Geo.clampToWorkArea({ x, y, width: w, height: h }, displayFor({ x, y, width: w, height: h }).workArea);
  return { x: r.x, y: r.y };
}

function commitDragPosition() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  let next = null;

  if (!collapsed || mode === 'pill') {
    next = { x: b.x, y: b.y };
  } else if (mode === 'orb') {
    // 圆钮贴在展开态右下角，反推
    next = {
      x: b.x - (EXPANDED.width - COLLAPSED.orb.width),
      y: b.y - (EXPANDED.height - COLLAPSED.orb.height)
    };
  }
  // rail 不参与拖拽

  if (next) {
    const fixed = clampToWorkArea({
      x: next.x,
      y: next.y,
      width: EXPANDED.width,
      height: EXPANDED.height
    });
    sessionBounds = { x: fixed.x, y: fixed.y };
    if (store.settings.rememberPosition !== false) {
      store.settings.bounds = sessionBounds;
    }
  }
  scheduleWrite();
}

/* ---------------- 托盘 ---------------- */
function trayIcon() {
  const iconPath = path.join(__dirname, 'assets', 'tray-32.png');
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  if (icon.isEmpty()) {
    // 占位：没有图标文件时用 16x16 空图，避免直接崩溃
    icon = nativeImage.createEmpty();
  }
  return icon;
}

function clearTrayPending() {
  if (trayTimer) clearTimeout(trayTimer);
  trayTimer = null;
  trayPending = null;
}

/* 托盘形态切换的回退路径：窗口隐藏 / 渲染层未就绪时没有动画可看，直接瞬移到位 */
function applyTrayModeInstant(m) {
  clearTrayPending();
  // 复用 setCollapsed：展开态会先记住当前位置，下次展开不会跑回旧坐标
  setCollapsed(true, m, { instant: true });
  refreshTrayMenu();
}

/* 托盘点「收起形态」：展开态交给渲染层走 MOTION2，窗口和内容一起收；
   已收起 / 窗口隐藏 / 渲染层没准备好时走瞬时回退。 */
function trayPickMode(m) {
  if (!MODES.includes(m) || !win || win.isDestroyed()) return false;
  if (collapsed) {
    setMode(m, { instant: true });
    refreshTrayMenu();
    return true;
  }
  if (win.isVisible() && !win.isMinimized() && rendererReady && !rendererGone) {
    clearTrayPending();
    trayPending = { mode: m, at: Date.now() };
    win.webContents.send('app:tray-shape', { mode: m });
    trayTimer = setTimeout(() => {
      if (!trayPending || trayPending.mode !== m) return;
      console.warn('[tray] renderer did not finish shape switch, falling back to instant');
      applyTrayModeInstant(m);
    }, 1500);
    return true;
  }
  applyTrayModeInstant(m);
  return true;
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: '显示 / 隐藏（' + prettyAccel(store.settings.hotkey) + '）',
      click: () => toggleWindow()
    },
    { type: 'separator' },
    {
      label: '收起形态',
      submenu: [
        { label: '药丸条', type: 'radio', checked: mode === 'pill', click: () => trayPickMode('pill') },
        { label: '圆钮',   type: 'radio', checked: mode === 'orb',  click: () => trayPickMode('orb') },
        { label: '边缘条', type: 'radio', checked: mode === 'rail', click: () => trayPickMode('rail') }
      ]
    },
    {
      label: '设置…',
      click: () => {
        if (!win || win.isDestroyed()) return;
        ensureRenderer();
        win.show();
        win.webContents.send('app:open-settings');
      }
    },
    { label: '打开数据目录', click: () => { ensureDir(); shell.openPath(APP_DIR); } },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } }
  ]);
}

function createTray() {
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip('便签 TODO');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => toggleWindow());
  } catch (e) {
    console.error('[tray] create failed:', e && e.message);
  }
}

function refreshTrayMenu() {
  if (tray) tray.setContextMenu(buildTrayMenu());
}

/* ---------------- 显隐 ---------------- */
/* 渲染进程崩了又被停手：唤出窗口前再重载一次，一次唤出算一次机会 */
function ensureRenderer() {
  if (!rendererGone || !win || win.isDestroyed()) return;
  rendererGone = false;
  win.webContents.reload();
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && !win.isMinimized()) {
    win.hide();
  } else {
    ensureRenderer();
    win.show();
    win.focus();
  }
}

/* ---------------- IPC ---------------- */
/* 只认主窗口主框架发来的消息。preload 只暴露给这一个页面，但万一页面被导航到了别处、
   或将来多开了窗口，不该让别的 frame 也能读写数据、改窗口 */
function fromMainWindow(e) {
  if (!win || win.isDestroyed() || !e || e.sender !== win.webContents) return false;
  let frame = null;
  try { frame = e.senderFrame; } catch (_) { return false; }
  return !frame || frame === win.webContents.mainFrame;
}
const ipc = {
  handle(channel, fn) {
    ipcMain.handle(channel, (e, ...args) => {
      if (fromMainWindow(e)) return fn(...args);
      console.warn('[ipc] rejected ' + channel + ' from an unexpected frame');
      return undefined;
    });
  },
  on(channel, fn) {
    ipcMain.on(channel, (e, ...args) => {
      if (!fromMainWindow(e)) {
        console.warn('[ipc] rejected ' + channel + ' from an unexpected frame');
        return;
      }
      fn(...args);
    });
  }
};

/* IPC 传来的点：不是有限的数字就当没有，免得 NaN 一路走到 setBounds 抛错 */
function point(p) {
  if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
  return { x: p.x, y: p.y };
}

ipc.handle('store:load', () => ({
  ...store,
  settings: { ...store.settings },
  view: statePayload(),
  notice: storeSvc.getNotice(),
  recovered: crashTimes.length > 0   // 渲染进程崩过又被重载：页面据此提示一句
}));

ipc.handle('store:save', (payload) => {
  if (!payload) return { ok: false };
  const today = todayForNotify();
  const todayBefore = store.tasks.filter((t) => t.due === today).length;
  if (Array.isArray(payload.tasks)) store.tasks = normalizeList(payload.tasks, false);
  if (Array.isArray(payload.archived)) store.archived = normalizeList(payload.archived, true);
  store.version = STORE_VERSION;
  if (payload.settings) {
    const s = payload.settings;
    if (MODES.includes(s.mode)) mode = s.mode;
    if (typeof s.theme === 'string') store.settings.theme = s.theme;
    if (typeof s.appearance === 'string') {
      const next = normalizeAppearance(s.appearance);
      if (next !== store.settings.appearance) {
        store.settings.appearance = next;
        applyNativeAppearance(next);
      }
    }
    if (typeof s.glass === 'number') store.settings.glass = Math.max(0, Math.min(100, s.glass));
    if (typeof s.alwaysOnTop === 'boolean' && s.alwaysOnTop !== store.settings.alwaysOnTop) {
      store.settings.alwaysOnTop = s.alwaysOnTop;
      if (win) win.setAlwaysOnTop(s.alwaysOnTop, s.alwaysOnTop ? 'floating' : 'normal');
    }
    if (typeof s.rememberPosition === 'boolean') store.settings.rememberPosition = s.rememberPosition;
    if (s.motionExpand != null) store.settings.motionExpand = clampNumber(s.motionExpand, 240, 900, 460);
    if (s.motionCollapse != null) store.settings.motionCollapse = clampNumber(s.motionCollapse, 180, 700, 300);
    if (s.motionBounce != null) store.settings.motionBounce = clampNumber(s.motionBounce, 0, 2.5, 0.8);
  }
  store.settings.mode = mode;
  store.settings.collapsed = collapsed;
  // 今天最后一条到期待办被勾掉时发一条系统通知（设置里可关）；删除最后一条不算
  const todayAfter = store.tasks.filter((t) => t.due === today).length;
  if (shouldNotifyAllDone(payload.reason, todayBefore, todayAfter)) notifyAllDone();
  scheduleWrite();
  return { ok: true };
});

/* ---------------- 导入 / 导出 ---------------- */
ipc.handle('list:export', async () => {
  try {
    const payload = storeSvc.exportPayload();
    const r = await dialog.showSaveDialog(win, {
      title: '导出清单',
      defaultPath: exportDefaultPath(),
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    rememberDialogDir(r.filePath);
    fs.writeFileSync(r.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true, path: r.filePath, count: store.tasks.length };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

ipc.handle('list:import', async () => {
  try {
    const r = await dialog.showOpenDialog(win, {
      title: '导入清单',
      defaultPath: rememberedDialogDir() || app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    rememberDialogDir(r.filePaths[0]);
    return readImportFile(r.filePaths[0]);
  } catch (e) {
    return { ok: false, error: '导入失败：' + String((e && e.message) || e) };
  }
});

ipc.handle('win:get-state', () => statePayload());

ipc.handle('hotkey:set', (accel) => {
  const next = String(accel || '').trim();
  if (!next || next.length > 60) return { ok: false, error: '无效的组合键', hotkey: store.settings.hotkey, hotkeyOk: hotkeyRegistered };
  const prev = store.settings.hotkey;
  globalShortcut.unregisterAll();
  if (!registerAccel(next)) {
    const back = registerAccel(prev);
    hotkeyRegistered = back;
    return { ok: false, error: '这个组合键被系统或其它应用占用了', hotkey: prev, hotkeyOk: back };
  }
  store.settings.hotkey = next;
  hotkeyRegistered = true;
  scheduleWrite();
  refreshTrayMenu();
  sendState();
  return { ok: true, hotkey: next, hotkeyOk: true };
});

ipc.handle('win:collapse', (payload) => {
  const next = !!(payload && payload.collapsed);
  const m = payload && payload.mode;
  clearTrayPending();
  setCollapsed(next, m, { instant: !!(payload && payload.instant) });
  refreshTrayMenu();
  return statePayload();
});

ipc.handle('win:set-mode', (m, opts) => {
  clearTrayPending();
  setMode(m, opts);
  refreshTrayMenu();
  return statePayload();
});

/* ---------------- MOTION2：书挡式窗口缩放 ----------------
   渲染层在页面内把外壳从展开矩形缩到收起锚点，全程不动窗口；
   只在动画开始/结束时各做一次 setBounds，把窗口"托住"外壳。
   begin 只放大窗口、不发 state；end 落状态并瞬时收/放窗口。 */
ipc.handle('motion2:begin', (payload) => {
  if (!win || win.isDestroyed()) return { ok: false };
  const m = payload && payload.mode;
  mode = MODES.includes(m) ? m : mode;
  collapsed = false;
  // 从边缘条展开：窗口贴到屏幕边缘，边缘条正好落在窗口内，动画在页面里长出来。
  // 这样窗口只做一次 setBounds，不会因为逐帧改窗口尺寸撕裂。
  const target = mode === 'rail' ? railAlignedExpandedRect() : expandedRect();
  if (mode === 'rail') {
    sessionBounds = { x: target.x, y: target.y };
    if (store.settings.rememberPosition !== false) store.settings.bounds = sessionBounds;
  }
  win.setBounds(target, false);
  return { ok: true, bounds: win.getBounds(), shell: mode === 'rail' ? railShellInExpanded() : null };
});

/* 收起成边缘条前，问主进程：当前窗口里能否直接演到边缘条位置 */
ipc.handle('win:rail-plan', () => {
  if (!win || win.isDestroyed()) return { inside: false, shell: null };
  const b = win.getBounds();
  const r = collapsedRect('rail');
  const inside = r.x >= b.x && r.y >= b.y &&
    r.x + r.width <= b.x + b.width && r.y + r.height <= b.y + b.height;
  return {
    inside,
    shell: { left: r.x - b.x, top: r.y - b.y, width: r.width, height: r.height }
  };
});

ipc.handle('motion2:end', (payload) => {
  if (!win || win.isDestroyed()) return { ok: false };
  clearTrayPending();
  const next = !!(payload && payload.collapsed);
  const m = payload && payload.mode;
  mode = MODES.includes(m) ? m : mode;

  if (next) {
    // 收起结束时窗口还是展开矩形：先据此记住展开位置
    const b = win.getBounds();
    sessionBounds = { x: b.x, y: b.y };
    if (store.settings.rememberPosition !== false) store.settings.bounds = sessionBounds;
  }
  collapsed = next;
  applyBounds(next ? collapsedRect(mode) : expandedRect(), { instant: true });
  store.settings.collapsed = collapsed;
  store.settings.mode = mode;
  scheduleWrite();
  sendState();
  refreshTrayMenu();
  return statePayload();
});

function clearPeekWatch() {
  if (peekWatchTimer) {
    clearInterval(peekWatchTimer);
    peekWatchTimer = null;
  }
}

/* 透明窗口偶尔收不到 pointerleave：进入探头后由主进程看光标，离开就主动缩回 12px。
   轮询很轻（150ms、只在探头期间跑），比窗口卡在 36px 更可控。 */
function startPeekWatch() {
  clearPeekWatch();
  peekWatchTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible() || !collapsed || mode !== 'rail' || railDragging) {
      clearPeekWatch();
      return;
    }
    const b = win.getBounds();
    const p = screen.getCursorScreenPoint();
    const near = p.x >= b.x - 4 && p.x <= b.x + b.width + 4 &&
      p.y >= b.y - 4 && p.y <= b.y + b.height + 4;
    if (near) return;
    clearPeekWatch();
    const wa = displayFor(b).workArea;
    const r = COLLAPSED.rail;
    const side = store.settings.railSide === 'left' ? 'left' : 'right';
    win.setBounds({
      x: Math.round(side === 'left' ? wa.x : wa.x + wa.width - r.width),
      y: b.y,
      width: r.width,
      height: r.height
    }, false);
    try { win.webContents.send('app:peek-end'); } catch (_) { /* 窗口正在销毁 */ }
  }, 150);
}

ipc.handle('win:peek', (on) => {
  if (!win || win.isDestroyed()) return false;
  if (!collapsed || mode !== 'rail' || railDragging) return false;
  clearPeekWatch();
  const b = win.getBounds();
  const wa = displayFor(b).workArea;
  const r = COLLAPSED.rail;
  const width = on ? RAIL_PEEK : r.width;
  const side = store.settings.railSide === 'left' ? 'left' : 'right';
  win.setBounds({
    x: Math.round(side === 'left' ? wa.x : wa.x + wa.width - width),
    y: b.y,
    width,
    height: r.height
  }, false);
  if (on) startPeekWatch();
  return true;
});

/* 边缘条拖动：只允许停在屏幕左/右边缘，上下留安全距离（算法在 shared/geometry.js） */
function railDropPoint(p) {
  const pt = { x: Math.round(p.x), y: Math.round(p.y) };
  const wa = displayFor({ x: pt.x, y: pt.y, width: 1, height: 1 }).workArea;
  return Geo.railDropRect(wa, pt.x, pt.y);
}

let railSideSent = null;
ipc.on('win:rail-drag', (p) => {
  const pt = point(p);
  if (!pt || !win || win.isDestroyed()) return;
  if (!collapsed || mode !== 'rail') return;
  railDragging = true;
  const t = railDropPoint(pt);
  store.settings.railSide = t.side;
  store.settings.railRatio = t.ratio;
  win.setBounds({ x: t.x, y: t.y, width: t.width, height: t.height }, false);
  if (railSideSent !== t.side) {
    railSideSent = t.side;
    win.webContents.send('win:rail-side', t.side);
  }
});

ipc.on('win:rail-drag-end', () => {
  railDragging = false;
  if (!win || win.isDestroyed()) return;
  scheduleWrite();
  sendState();
});

ipc.on('win:drag-start', (p) => {
  const pt = point(p);
  if (!pt || !win || win.isDestroyed()) return;
  dragState = {
    cursor: pt,
    origin: win.getPosition(),
    size: win.getSize()
  };
});

ipc.on('win:drag-move', (p) => {
  const pt = point(p);
  if (!pt || !dragState || !win || win.isDestroyed()) return;
  const dx = pt.x - dragState.cursor.x;
  const dy = pt.y - dragState.cursor.y;
  const pos = clampPosition(
    dragState.origin[0] + dx,
    dragState.origin[1] + dy,
    dragState.size[0],
    dragState.size[1]
  );
  win.setPosition(pos.x, pos.y, false);
});

ipc.on('win:drag-end', () => {
  if (!dragState) return;
  dragState = null;
  commitDragPosition();
});

ipc.on('win:hide', () => { clearPeekWatch(); if (win) win.hide(); });
ipc.on('app:quit', () => { isQuitting = true; app.quit(); });
ipc.on('app:reduced-motion', (on) => { reducedMotion = !!on; });
ipc.handle('app:reveal-data', () => { ensureDir(); shell.openPath(APP_DIR); return true; });
ipc.handle('app:set-autostart', (enabled) => applyAutostart(!!enabled));

/* ---------------- 生命周期 ---------------- */
/* 开发自检钩子要用的内部句柄，见 dev/hooks.js；只有这些钩子装上时才会被调用 */
function devContext() {
  return {
    win, store, APP_DIR, STORE_FILE, EXPANDED,
    readStore, writeStoreNow, test: storeSvc.test,
    normalizeList, sanitizeList, rememberedDialogDir, exportDefaultPath,
    readImportFile, IMPORT_MAX_BYTES,
    applyHotkey, registerAccel, applyAutostart, autostartInfo,
    shouldNotifyAllDone, normalizeAppearance, clampNumber, zetaFromBounce,
    setCollapsed, setMode, autoStarted, toggleWindow,
    trayPick: trayPickMode,
    quit: quitNow, flush: flushWrite
  };
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) { ensureRenderer(); win.show(); win.focus(); }
  });

  app.whenReady().then(async () => {
    // Windows 通知需要显式 AppUserModelID，否则 toast 会被系统忽略
    try { app.setAppUserModelId(APP_USER_MODEL_ID); } catch (e) { /* ignore */ }
    store = await readStore();
    storeSvc.set(store);
    // 先定原生外观，再建窗口：深色模式首帧就不会先闪一下浅色
    applyNativeAppearance(store.settings.appearance);
    // 只有旧格式迁移或损坏重建才需要启动即写回；干净 v2 不再空写、空备份
    storeSvc.setWriteDirty(storeSvc.isBootWriteNeeded());
    // 开机自启以系统登录项为准（用户可能在任务管理器里关过）
    const asInfo = autostartInfo();
    if (asInfo.supported && store.settings.autostart !== asInfo.enabled) {
      store.settings.autostart = asInfo.enabled;
      scheduleWrite();
    }
    // 关掉「记住位置」后，下次启动不沿用旧坐标
    if (store.settings.rememberPosition === false) {
      store.settings.bounds = null;
    }
    const b = store.settings.bounds;
    if (b && typeof b.x === 'number' && typeof b.y === 'number') {
      sessionBounds = { x: b.x, y: b.y };
    }
    createWindow();
    if (PERF) {
      const d = screen.getPrimaryDisplay();
      console.log('[perf] scaleFactor=%s workArea=%dx%d', d.scaleFactor, d.workAreaSize.width, d.workAreaSize.height);
    }
    createTray();

    // 显示器拔插或分辨率/DPI 变化：合并成一次重排，避免连续事件抖动
    let displayTimer = 0;
    const onDisplaysChanged = () => {
      clearTimeout(displayTimer);
      displayTimer = setTimeout(reclampWindowToDisplays, 150);
    };
    screen.on('display-removed', onDisplaysChanged);
    screen.on('display-metrics-changed', onDisplaysChanged);
    app.once('will-quit', () => clearTimeout(displayTimer));

    // 仅打包后的自检：写一次登录项、读回、撤销
    if (process.env.STICKY_AUTOTEST === '1' && app.isPackaged) require('./dev/hooks').autotest(devContext());
    // 用户配置的热键优先；被占用则退到 Control+Alt+Space
    applyHotkey(store.settings.hotkey || FALLBACK_HOTKEY, { fallback: true });
  });

  app.on('will-quit', () => {
    clearPeekWatch();
    globalShortcut.unregisterAll();
    flushWrite();
  });

  app.on('session-end', () => { sessionEnding = true; });

  app.on('before-quit', (e) => {
    isQuitting = true;
    if (sessionEnding) return;
    // 还有改动没写进文件（多半是被别的程序占着）：先别退，让用户决定
    if (storeSvc.isAbandonWrites() || flushWrite()) return;
    e.preventDefault();
    isQuitting = false;
    if (win && !win.isDestroyed()) {
      try { win.show(); } catch (_) { /* ignore */ }
    }
    const lastErr = storeSvc.getWriteLastError();
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: '便签 TODO',
      message: '有改动还没保存到数据文件',
      detail: (lastErr ? '上次失败的原因：' + lastErr + '\n' : '') +
        '文件可能正被其它程序占用。可以关掉占用它的程序后重试；' +
        '选「仍要退出」会丢掉自上次成功保存以来的改动。',
      buttons: ['重试', '仍要退出'],
      defaultId: 0,
      cancelId: 0,             // 直接关掉对话框等同于「重试」，不会误丢数据
      noLink: true
    });
    storeSvc.setAbandonWrites(choice !== 0);
    isQuitting = true;
    // 等这次 before-quit 处理完再重新退出：写成功了就正常退出，否则还会回到这里
    setTimeout(() => app.quit(), 0);
  });

  // 交给托盘控制，不随窗口关闭退出
  app.on('window-all-closed', () => { });
}
