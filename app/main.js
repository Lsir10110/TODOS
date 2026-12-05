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
  nativeImage, screen, shell, desktopCapturer, dialog, session
} = require('electron');
const fs = require('fs');
const path = require('path');
const url = require('url');
const TodoDates = require('./shared/dates');

const STORE_VERSION = 2;

/* ---------------- 数据目录 ---------------- */
const APP_DIR = process.env.STICKY_DATA_DIR || path.join(app.getPath('appData'), 'StickyTodo');
const PROFILE_DIR = path.join(APP_DIR, 'profile'); // Chromium 缓存，和 tasks.json 分开
try {
  if (!fs.existsSync(PROFILE_DIR)) fs.mkdirSync(PROFILE_DIR, { recursive: true });
} catch (e) { /* 不可建时退回默认 userData */ }
app.setPath('userData', PROFILE_DIR);
const STORE_FILE = path.join(APP_DIR, 'tasks.json');

/* ---------------- 尺寸常量 ---------------- */
const EXPANDED = { width: 320, height: 452 };
const COLLAPSED = {
  pill: { width: 274, height: 52 },   // 药丸条（默认）
  orb:  { width: 56,  height: 56 },   // 圆钮
  rail: { width: 12,  height: 132 }   // 边缘条
};
const RAIL_PEEK = 36;                 // 悬停"探头"宽度
const RAIL_MARGIN = 16;               // 边缘条离屏幕上下边的安全距离
const MODES = ['pill', 'orb', 'rail'];
const FALLBACK_HOTKEY = 'Control+Alt+Space';  // 用户热键被占用时的兜底
let hotkeyRegistered = false;
const APP_USER_MODEL_ID = 'com.local.stickytodo';
const AUTOSTART_ARG = '--autostart';          // 开机自启时附加参数：静默启动、不抢焦点
const autoStarted = process.argv.includes(AUTOSTART_ARG);

/** 数值设置兜底：非数字/NaN 回默认值，越界截断 */
function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** 回弹百分比 → 阻尼比（一阶超调量公式），0 回弹即临界阻尼 */
function zetaFromBounce(percent) {
  const o = Math.max(0, Math.min(5, Number(percent) || 0)) / 100;
  if (o <= 0.0001) return 1;
  const ln = Math.log(1 / o);
  return Math.max(0.6, Math.min(1, ln / Math.sqrt(Math.PI * Math.PI + ln * ln)));
}

/** 当前动效参数：时长线性缩放角频率，保持阻尼形状不变 */
function motionParams(expand) {
  const s = (store && store.settings) || DEFAULTS.settings;
  const dur = expand
    ? clampNumber(s.motionExpand, 240, 900, 460)
    : clampNumber(s.motionCollapse, 180, 700, 300);
  const zeta = expand ? zetaFromBounce(s.motionBounce) : 1;
  const omega = (expand ? 6.4 : 5.7) / (dur / 1000);
  return { dur, zeta, omega };
}

const DEFAULTS = {
  version: STORE_VERSION,
  tasks: [],
  archived: [],
  settings: {
    mode: 'pill',
    theme: 'mist',
    glass: 88,                // 玻璃浓度：真实环境默认 88%
    alwaysOnTop: true,
    rememberPosition: true,
    bounds: null,             // 展开态矩形 {x,y}
    collapsed: false,
    railSide: 'right',        // 边缘条停靠侧：left / right
    railRatio: 0.5,           // 边缘条中心在屏幕工作区高度上的比例
    hotkey: 'Alt+Space',      // 显示 / 隐藏全局热键（用户可改）
    motionExpand: 460,        // 展开动效时长（ms）
    motionCollapse: 300,      // 收起动效时长（ms）
    motionBounce: 0.8,        // 展开回弹（%，0 为不回弹）
    lastDialogDir: '',        // 导入/导出上次使用的目录（路径失效时自动回退）
    autostart: false,         // 开机自启（打包后由登录项决定，开发模式不可用）
    notifyAllDone: true       // 清单全部勾完时弹一条系统通知
  }
};

let store = null;
let win = null;
let tray = null;
let isQuitting = false;
let collapsed = false;
let mode = 'pill';
let writeTimer = null;
let writeDirty = false;      // 有改动还没成功写进文件
let writeFails = 0;          // 连续写失败的次数，成功后清零
let writeNotified = false;   // 已经告诉过渲染层"保存失败"，成功后要再告诉一次
let writeLastError = '';     // 最近一次写失败的原因，退出拦截时给用户看
let abandonWrites = false;   // 退出时用户选了「仍要退出」：放弃没写进去的改动
let sessionEnding = false;   // 系统正在关机 / 注销，不要弹对话框拖住关机
const CRASH_WINDOW_MS = 60000;
const CRASH_RELOAD_LIMIT = 3;  // 一分钟内最多自动重载这么多次
const crashTimes = [];         // 渲染进程崩溃的时间戳（不含退出时的正常结束）
let rendererGone = false;    // 崩得太频繁、不再自动重载：窗口已藏起，下一次唤出时再试一次
let animTimer = null;
let dragState = null;
let railDragging = false;
let sessionBounds = null;   // 本次运行的展开态位置（关掉"记住位置"时只活在内存里）
let storeReadOnly = false;  // 数据文件读不了 / 来自更高版本：本次运行只读，不落盘
let storeNotice = null;     // 启动时的数据异常说明，随 store:load 交给渲染层提示

/* ---------------- 存储 ---------------- */
function ensureDir() {
  try {
    if (!fs.existsSync(APP_DIR)) fs.mkdirSync(APP_DIR, { recursive: true });
  } catch (e) { /* ignore */ }
}

/* ---------------- 任务清洗（v2：待办必须有截止日期，归档保留历史日期） ---------------- */
function normalizeTask(raw, archived) {
  if (!raw || typeof raw !== 'object') return null;
  const text = cleanText(raw.text);
  if (!text) return null;
  const id = cleanId(raw.id) ||
    ((archived ? 'impa-' : 't-') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  const base = { id, text, p: raw.p ? 1 : 0 };
  if (archived) {
    return {
      ...base,
      due: TodoDates.cleanDue(raw.due, null),
      doneAt: Number.isFinite(Number(raw.doneAt)) ? Number(raw.doneAt) : Date.now()
    };
  }
  return {
    ...base,
    due: TodoDates.cleanDue(raw.due, TodoDates.todayStr()),
    at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : Date.now()
  };
}

function normalizeList(list, archived) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const t = normalizeTask(raw, archived);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/* 把解析出来的 JSON 整成 store 的形状；结构不对时抛错，由 readStore 按"损坏"处理 */
function parseStore(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError('不是清单对象');
  const settings = { ...DEFAULTS.settings, ...(data.settings || {}) };
    // v0.1.2 起移除原生亚克力：清掉老 store 里的实验字段，避免残留状态影响判断
    delete settings.nativeGlassOn;
    delete settings.nativeGlass;
    delete settings.glassCornersFix;
    // 「不进任务栏」设置已移除（toolbar 窗口本来就进不了任务栏）：清掉老 store 里的残留
    delete settings.showInTaskbar;
    // 边缘条停靠状态兜底
    settings.railSide = settings.railSide === 'left' ? 'left' : 'right';
    settings.railRatio = Math.max(0, Math.min(1, Number(settings.railRatio)));
    if (!isFinite(settings.railRatio)) settings.railRatio = 0.5;
    // 导入/导出目录记忆只保留字符串，真实有效性在每次弹窗前再校验
    settings.lastDialogDir = typeof settings.lastDialogDir === 'string' ? settings.lastDialogDir : '';
    // 全局热键：只接受字符串，空值回退默认
    settings.hotkey = typeof settings.hotkey === 'string' && settings.hotkey.trim()
      ? settings.hotkey.trim().slice(0, 60)
      : FALLBACK_HOTKEY;
    settings.autostart = !!settings.autostart;
    settings.notifyAllDone = settings.notifyAllDone !== false;
    // 动效参数：时长 240–900 / 180–700，回弹 0–2.5%
    settings.motionExpand = clampNumber(settings.motionExpand, 240, 900, 460);
    settings.motionCollapse = clampNumber(settings.motionCollapse, 180, 700, 300);
    settings.motionBounce = clampNumber(settings.motionBounce, 0, 2.5, 0.8);
    return {
      version: STORE_VERSION,
      tasks: normalizeList(data.tasks, false),
      archived: normalizeList(data.archived, true),
      settings
    };
}

function emptyStore() {
  return { version: STORE_VERSION, tasks: [], archived: [], settings: { ...DEFAULTS.settings } };
}

/* 读文件被占用（杀毒扫描、同步盘）通常是瞬时的：稍等再试，不能当成损坏。
   多等一会儿只是启动慢一点，当成损坏却会让用户整个会话只读 */
const READ_RETRY_CODES = { EBUSY: 1, EPERM: 1, EACCES: 1 };
const READ_RETRIES = 5;
const READ_RETRY_WAIT = 150;

/* 读数据文件。顺带设置两个模块状态：
     storeReadOnly —— 本次运行不落盘（文件读不了，或来自更高版本）
     storeNotice    —— 给用户看的说明，随 store:load 交给渲染层
   原则：只要不能确定文件是坏的，就不用空数据去盖它。 */
async function readStore() {
  storeReadOnly = false;
  storeNotice = null;
  const unreadable = (e) => {
    storeReadOnly = true;
    storeNotice = {
      message: '数据文件读取失败，本次不保存修改',
      detail: path.basename(STORE_FILE) + ' 无法读取（' + ((e && e.code) || '未知错误') + '），可能被其它程序占用。' +
        '已用空白内容打开；关闭占用它的程序后重启即可恢复。'
    };
    return emptyStore();
  };
  let raw;
  for (let attempt = 0; ; attempt++) {
    try {
      raw = fs.readFileSync(STORE_FILE, 'utf8');
      break;
    } catch (e) {
      if (e.code === 'ENOENT') return emptyStore();               // 首次运行
      if (!READ_RETRY_CODES[e.code] || attempt >= READ_RETRIES) return unreadable(e);
      console.warn('[store] ' + path.basename(STORE_FILE) + ' busy (' + e.code + '), retry ' +
        (attempt + 1) + '/' + READ_RETRIES);
      await new Promise((resolve) => setTimeout(resolve, READ_RETRY_WAIT));
    }
  }
  try {
    const data = JSON.parse(raw);
    const v = Number(data && data.version);
    if (v > STORE_VERSION) {
      // 比当前版本更新的数据：降级打开会丢字段，只读不落盘
      storeReadOnly = true;
      storeNotice = {
        message: '数据文件来自更新版本，本次不保存修改',
        detail: '文件由 v' + v + ' 写入，当前版本只认到 v' + STORE_VERSION + '；为避免降级丢数据，本次运行只读。'
      };
    }
    return parseStore(data);
  } catch (e) {
    // 确实损坏：保留现场再从空数据启动，并告诉用户备份在哪
    const backup = STORE_FILE + '.corrupt-' + Date.now();
    try { fs.copyFileSync(STORE_FILE, backup); } catch (_) { /* ignore */ }
    storeNotice = {
      message: '数据文件损坏，已另存备份并用空清单启动',
      detail: '原文件备份为 ' + path.basename(backup) + '，可从数据目录里的 .corrupt 文件或 backup-*.json 找回。'
    };
    return emptyStore();
  }
}

function dailyBackup() {
  try {
    ensureDir();
    if (!fs.existsSync(STORE_FILE)) return;
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const target = path.join(APP_DIR, `backup-${stamp}.json`);
    if (!fs.existsSync(target)) fs.copyFileSync(STORE_FILE, target);

    // 只保留 7 天
    const files = fs.readdirSync(APP_DIR).filter(f => /^backup-\d{4}-\d{2}-\d{2}\.json$/.test(f));
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    files.forEach(f => {
      const m = f.match(/backup-(\d{4})-(\d{2})-(\d{2})\.json/);
      if (!m) return;
      const ts = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00`).getTime();
      if (ts < cutoff) {
        try { fs.unlinkSync(path.join(APP_DIR, f)); } catch (_) { /* ignore */ }
      }
    });
  } catch (e) {
    console.error('[store] backup failed:', e && e.message);
  }
}

/* 连续写失败后的重试间隔，之后固定用最后一档 */
const WRITE_RETRY_DELAYS = [1000, 3000, 10000];

/* 写一次。返回"是否已经没有待写的改动"：写失败不算完，会排一次退避重试 */
function writeStoreNow() {
  if (!store) return true;
  // 只读会话、或退出时用户选了放弃：本来就不落盘
  if (storeReadOnly || abandonWrites) return true;
  try {
    ensureDir();
    dailyBackup();
    const tmp = STORE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_FILE);
  } catch (e) {
    console.error('[store] write failed:', e && e.message);
    writeFails += 1;
    writeDirty = true;
    writeLastError = String((e && (e.code || e.message)) || e);
    // 第一次失败多半是杀毒扫描之类的一瞬间，不打扰用户；连着失败才提示
    if (writeFails >= 2 && !writeNotified) {
      writeNotified = true;
      sendWriteState(false);
    }
    clearTimeout(writeTimer);
    const wait = WRITE_RETRY_DELAYS[Math.min(writeFails - 1, WRITE_RETRY_DELAYS.length - 1)];
    writeTimer = setTimeout(() => { writeTimer = null; writeStoreNow(); }, wait);
    return false;
  }
  writeDirty = false;
  writeFails = 0;
  if (writeNotified) {
    writeNotified = false;
    sendWriteState(true);
  }
  return true;
}

function sendWriteState(ok) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('store:write-state', {
    ok,
    file: path.basename(STORE_FILE),
    error: ok ? null : writeLastError
  });
}

function scheduleWrite() {
  writeDirty = true;
  // 正在失败重试：按退避的节奏来，不因为新改动提前再去撞同一个占用
  if (writeFails > 0 && writeTimer) return;
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => { writeTimer = null; writeStoreNow(); }, 300);
}

/* 立即写一次（退出前、自检收尾）。返回"是否已经没有待写的改动" */
function flushWrite() {
  clearTimeout(writeTimer);
  writeTimer = null;
  if (!writeDirty) return true;
  return writeStoreNow();
}

/* 自检收尾：先把改动落盘再退出（写不进去时仍会被 before-quit 的确认拦住） */
function quitNow() {
  flushWrite();
  isQuitting = true;
  app.quit();
}

/* 开发自检用的状态句柄（dev/hooks.js）：重置 / 读取写失败计数，读写只读标志，取消排队的重试 */
const testHandles = {
  resetWrites() {
    clearTimeout(writeTimer);
    writeTimer = null;
    writeDirty = true;
    writeFails = 0;
    writeNotified = false;
  },
  cancelWriteRetry() {
    clearTimeout(writeTimer);
    writeTimer = null;
  },
  writes() {
    return { dirty: writeDirty, fails: writeFails, notified: writeNotified, pending: !!writeTimer };
  },
  readFlags() {
    return { readOnly: storeReadOnly, notice: storeNotice };
  },
  clearReadFlags() {
    storeReadOnly = false;
    storeNotice = null;
  }
};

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
  const wa = displayFor(b).workArea;
  const width = Math.min(b.width, wa.width);
  const height = Math.min(b.height, wa.height);
  const x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - width);
  const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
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
  const wa = displayFor(exp).workArea;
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
  const side = store.settings.railSide === 'left' ? 'left' : 'right';
  const ratio = Math.max(0, Math.min(1, Number(store.settings.railRatio)));
  const r = COLLAPSED.rail;
  const minY = wa.y + RAIL_MARGIN;
  const maxY = wa.y + wa.height - r.height - RAIL_MARGIN;
  const y = Math.round(Math.min(Math.max(wa.y + ratio * wa.height - r.height / 2, minY), maxY));
  return {
    x: Math.round(side === 'left' ? wa.x : wa.x + wa.width - r.width),
    y,
    width: r.width,
    height: r.height
  };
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
  if (opts && opts.instant) {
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
  const mp = motionParams(expand);
  const dur = mp.dur;
  const zeta = mp.zeta;
  const omega = mp.omega;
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
    let e;
    if (zeta >= 0.999) {
      e = 1 - Math.exp(-omega * k) * (1 + omega * k);
    } else {
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-zeta * omega * k);
      e = 1 - decay * (Math.cos(wd * k) + (zeta * omega / wd) * Math.sin(wd * k));
    }
    e = Math.max(0, Math.min(1.008, e));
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

/* 「全部完成」通知的触发条件：由勾选完成把清单清空才发。
   删除最后一条、导入、改设置都不发。M4 会把口径收窄到"今天到期的待办"，届时只改这里。 */
function shouldNotifyAllDone(reason, before, after) {
  return reason === 'finish' && before > 0 && after === 0;
}

function notifyAllDone() {
  try {
    if (!store || !store.settings || store.settings.notifyAllDone === false) return;
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: '今天的任务全部完成',
      body: '清单清空了，休息一下 ☕',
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

  const query = {};
  if (process.env.STICKY_PERF === '1') query.perf = '1';
  if (process.env.STICKY_MOTION2 !== '0') query.motion2 = '1';
  if (process.env.STICKY_M2_SLOW) query.slow = String(process.env.STICKY_M2_SLOW);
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
function setCollapsed(next, nextMode) {
  if (!win || win.isDestroyed()) return;
  const m = MODES.includes(nextMode) ? nextMode : mode;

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
    applyBounds(collapsedRect(mode), { expand: false });
  } else {
    collapsed = false;
    mode = m;
    applyBounds(expandedRect(), { expand: true });
  }

  store.settings.collapsed = collapsed;
  store.settings.mode = mode;
  scheduleWrite();
  sendState();
}

function setMode(nextMode) {
  if (!MODES.includes(nextMode)) return;
  mode = nextMode;
  store.settings.mode = mode;
  if (collapsed && win && !win.isDestroyed()) {
    applyBounds(collapsedRect(mode), { expand: false });
  }
  scheduleWrite();
  sendState();
}

/* ---------------- 拖拽（收起态用） ---------------- */
function clampPosition(x, y, w, h) {
  const wa = displayFor({ x, y, width: w, height: h }).workArea;
  return {
    x: Math.round(Math.min(Math.max(x, wa.x), wa.x + wa.width - w)),
    y: Math.round(Math.min(Math.max(y, wa.y), wa.y + wa.height - h))
  };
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
        { label: '药丸条', type: 'radio', checked: mode === 'pill', click: () => { setMode('pill'); if (!collapsed) setCollapsed(true, 'pill'); } },
        { label: '圆钮',   type: 'radio', checked: mode === 'orb',  click: () => { setMode('orb');  if (!collapsed) setCollapsed(true, 'orb'); } },
        { label: '边缘条', type: 'radio', checked: mode === 'rail', click: () => { setMode('rail'); if (!collapsed) setCollapsed(true, 'rail'); } }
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
  notice: storeNotice,
  recovered: crashTimes.length > 0   // 渲染进程崩过又被重载：页面据此提示一句
}));

ipc.handle('store:save', (payload) => {
  if (!payload) return { ok: false };
  const pendingBefore = store.tasks.length;
  if (Array.isArray(payload.tasks)) store.tasks = normalizeList(payload.tasks, false);
  if (Array.isArray(payload.archived)) store.archived = normalizeList(payload.archived, true);
  store.version = STORE_VERSION;
  if (payload.settings) {
    const s = payload.settings;
    if (MODES.includes(s.mode)) mode = s.mode;
    if (typeof s.theme === 'string') store.settings.theme = s.theme;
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
  // 最后一条待办被勾掉时发一条系统通知（设置里可关）；删除最后一条不算
  if (shouldNotifyAllDone(payload.reason, pendingBefore, store.tasks.length)) notifyAllDone();
  scheduleWrite();
  return { ok: true };
});

/* ---------------- 导入 / 导出 ---------------- */
function dateStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function cleanText(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 200);
}

function cleanId(v) {
  const s = String(v == null ? '' : v).trim();
  return s ? s.slice(0, 48) : null;
}

function sanitizeList(data) {
  const tasksIn = Array.isArray(data) ? data : (data && Array.isArray(data.tasks) ? data.tasks : []);
  const archIn = (!Array.isArray(data) && data && Array.isArray(data.archived)) ? data.archived : [];
  const taskSeen = new Set();
  const tasks = [];
  for (const t of tasksIn) {
    const text = cleanText(t && t.text);
    if (!text) continue;
    const key = cleanId(t.id) || (text + '|' + (t.at || 0));
    if (taskSeen.has(key)) continue;
    taskSeen.add(key);
    tasks.push({
      id: cleanId(t.id) || ('imp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      text,
      p: t.p ? 1 : 0,
      due: TodoDates.cleanDue(t.due, TodoDates.todayStr()),
      at: Number.isFinite(Number(t.at)) ? Number(t.at) : Date.now()
    });
  }
  const archived = [];
  for (const a of archIn) {
    const text = cleanText(a && a.text);
    if (!text) continue;
    archived.push({
      id: cleanId(a.id) || ('impa-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      text,
      p: a.p ? 1 : 0,
      due: TodoDates.cleanDue(a.due, null),
      doneAt: Number.isFinite(Number(a.doneAt)) ? Number(a.doneAt) : Date.now()
    });
  }
  return { tasks, archived };
}

/* 导入/导出目录记忆：上次目录失效（被删 / 拔盘 / 无权限）时回退到文档目录 */
function rememberedDialogDir() {
  const dir = store.settings.lastDialogDir;
  if (!dir) return '';
  try {
    if (fs.statSync(dir).isDirectory()) return dir;
  } catch (e) {
    /* 目录不存在或不可访问，下面清掉记忆 */
  }
  store.settings.lastDialogDir = '';
  scheduleWrite();
  return '';
}

function rememberDialogDir(filePath) {
  try {
    if (!filePath) return;
    const dir = path.dirname(filePath);
    if (dir && dir !== store.settings.lastDialogDir && fs.statSync(dir).isDirectory()) {
      store.settings.lastDialogDir = dir;
      scheduleWrite();
    }
  } catch (e) {
    /* 记不住就算了，不影响本次导入/导出 */
  }
}

function exportDefaultPath() {
  const dir = rememberedDialogDir() || app.getPath('documents');
  return path.join(dir, `便签TODO-${dateStamp()}.json`);
}

ipc.handle('list:export', async () => {
  try {
    const payload = {
      app: 'sticky-todo',
      kind: 'todo-list',
      version: STORE_VERSION,
      exportedAt: new Date().toISOString(),
      tasks: store.tasks,
      archived: store.archived
    };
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
    const raw = fs.readFileSync(r.filePaths[0], 'utf8');
    const data = JSON.parse(raw);
    const { tasks, archived } = sanitizeList(data);
    if (!tasks.length && !archived.length) {
      return { ok: false, error: '文件里没有可识别的任务' };
    }
    return { ok: true, tasks, archived, path: r.filePaths[0] };
  } catch (e) {
    return { ok: false, error: '不是有效的清单文件：' + String((e && e.message) || e) };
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
  setCollapsed(next, m);
  refreshTrayMenu();
  return statePayload();
});

ipc.handle('win:set-mode', (m) => {
  setMode(m);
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

ipc.handle('win:peek', (on) => {
  if (!win || win.isDestroyed()) return false;
  if (!collapsed || mode !== 'rail' || railDragging) return false;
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
  return true;
});

/* 边缘条拖动：只允许停在屏幕左/右边缘，上下留 RAIL_MARGIN 安全距离 */
function railDropPoint(p) {
  const pt = { x: Math.round(p.x), y: Math.round(p.y) };
  const wa = displayFor({ x: pt.x, y: pt.y, width: 1, height: 1 }).workArea;
  const r = COLLAPSED.rail;
  const side = pt.x < wa.x + wa.width / 2 ? 'left' : 'right';
  const minY = wa.y + RAIL_MARGIN;
  const maxY = wa.y + wa.height - r.height - RAIL_MARGIN;
  const y = Math.min(Math.max(Math.round(pt.y - r.height / 2), minY), maxY);
  const ratio = Math.max(0, Math.min(1, (y + r.height / 2 - wa.y) / wa.height));
  return { side, ratio, x: side === 'left' ? wa.x : wa.x + wa.width - r.width, y, width: r.width, height: r.height };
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

ipc.on('win:hide', () => { if (win) win.hide(); });
ipc.on('app:quit', () => { isQuitting = true; app.quit(); });
ipc.handle('app:reveal-data', () => { ensureDir(); shell.openPath(APP_DIR); return true; });
ipc.handle('app:set-autostart', (enabled) => applyAutostart(!!enabled));

/* ---------------- 生命周期 ---------------- */
/* 开发自检钩子要用的内部句柄，见 dev/hooks.js；只有这些钩子装上时才会被调用 */
function devContext() {
  return {
    win, store, APP_DIR, STORE_FILE, EXPANDED,
    readStore, writeStoreNow, test: testHandles,
    normalizeList, sanitizeList, rememberedDialogDir, exportDefaultPath,
    applyHotkey, registerAccel, applyAutostart, autostartInfo,
    shouldNotifyAllDone, clampNumber, zetaFromBounce,
    setCollapsed, setMode, autoStarted, toggleWindow,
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
    // 启动后先算"有待写的改动"：和以前一样，即使什么都不改，退出时也会把
    // 整理过的数据写回去（例如把 v1 文件升级成 v2）
    writeDirty = true;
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

    // 仅打包后的自检：写一次登录项、读回、撤销
    if (process.env.STICKY_AUTOTEST === '1' && app.isPackaged) require('./dev/hooks').autotest(devContext());
    // 用户配置的热键优先；被占用则退到 Control+Alt+Space
    applyHotkey(store.settings.hotkey || FALLBACK_HOTKEY, { fallback: true });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    flushWrite();
  });

  app.on('session-end', () => { sessionEnding = true; });

  app.on('before-quit', (e) => {
    isQuitting = true;
    if (sessionEnding) return;
    // 还有改动没写进文件（多半是被别的程序占着）：先别退，让用户决定
    if (abandonWrites || flushWrite()) return;
    e.preventDefault();
    isQuitting = false;
    if (win && !win.isDestroyed()) {
      try { win.show(); } catch (_) { /* ignore */ }
    }
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: '便签 TODO',
      message: '有改动还没保存到数据文件',
      detail: (writeLastError ? '上次失败的原因：' + writeLastError + '\n' : '') +
        '文件可能正被其它程序占用。可以关掉占用它的程序后重试；' +
        '选「仍要退出」会丢掉自上次成功保存以来的改动。',
      buttons: ['重试', '仍要退出'],
      defaultId: 0,
      cancelId: 0,             // 直接关掉对话框等同于「重试」，不会误丢数据
      noLink: true
    });
    abandonWrites = choice !== 0;
    isQuitting = true;
    // 等这次 before-quit 处理完再重新退出：写成功了就正常退出，否则还会回到这里
    setTimeout(() => app.quit(), 0);
  });

  // 交给托盘控制，不随窗口关闭退出
  app.on('window-all-closed', () => { });
}

