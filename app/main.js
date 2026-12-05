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
  nativeImage, screen, shell, desktopCapturer, dialog
} = require('electron');
const fs = require('fs');
const path = require('path');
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
    showInTaskbar: false,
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
    skipTaskbar: !store.settings.showInTaskbar,
    alwaysOnTop: !!store.settings.alwaysOnTop,
    backgroundColor: '#00000000',
    show: false,
    hasShadow: false,
    title: '便签 TODO',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });


  if (store.settings.alwaysOnTop) {
    try { win.setAlwaysOnTop(true, 'floating'); } catch (e) { /* ignore */ }
  }

  // 玻璃只走 CSS：透明窗 + 半透明白卡（圆角完全由页面控制）。
  // 原生亚克力已移除：Windows 下材质铺满矩形、不跟随 CSS 圆角，会露出直角色块。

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

  if (process.env.STICKY_SMOKE === '1') {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        // 顺带报出数据状态：启动后清单为空、却是只读/带异常提示的，一眼能看出来
        console.log('SMOKE_OK tasks=' + store.tasks.length + ' readOnly=' + storeReadOnly +
          (storeNotice ? ' notice=' + storeNotice.message : ''));
        flushWrite();
        isQuitting = true;
        app.quit();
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
        flushWrite();
        isQuitting = true;
        app.quit();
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
        flushWrite();
        isQuitting = true;
        app.quit();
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
        flushWrite();
        console.log('STRIP_OK');
        isQuitting = true;
        app.quit();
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
          if (win.getBounds().width !== EXPANDED.w) {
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
          await run("window.api.save({tasks:[{id:'x1',text:'自检任务',p:1,due:'2026-12-05'},{id:'x2',text:'坏日期',p:0,due:'2026-02-31'}],archived:[{id:'a9',text:'旧事',p:0,due:'2026-12-01',doneAt:1}],settings:{mode:'pill',theme:'mint',glass:70}})");
          await sleep(700);
          const st = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'tasks.json'), 'utf8'));
          check('save-tasks', st.tasks.length === 2 && st.tasks[0].text === '自检任务' && st.tasks[1].text === '坏日期');
          check('save-archived', st.archived.length === 1);
          check('save-settings', st.settings.theme === 'mint' && st.settings.glass === 70);
          const todayForTest = TodoDates.todayStr();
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
            return { s, ro: storeReadOnly, notice: storeNotice };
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
          storeReadOnly = false;
          storeNotice = null;
          // 落盘失败：把临时文件的位置换成目录，制造一次真实的写失败
          fs.mkdirSync(STORE_FILE + '.tmp');
          writeDirty = true;
          writeFails = 0;
          writeNotified = false;
          check('write-fail-silent', writeStoreNow() === false && writeFails === 1 && !writeNotified && !!writeTimer);
          clearTimeout(writeTimer);
          writeTimer = null;
          check('write-fail-notified', writeStoreNow() === false && writeFails === 2 && writeNotified && writeDirty);
          fs.rmdirSync(STORE_FILE + '.tmp');
          clearTimeout(writeTimer);
          writeTimer = null;
          check('write-recover', writeStoreNow() === true && writeFails === 0 && !writeNotified && !writeDirty &&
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
          // 「全部完成」只认勾选完成：删除最后一条（不带 reason）不触发
          check('notify-reason',
            shouldNotifyAllDone('finish', 1, 0) === true &&
            shouldNotifyAllDone(undefined, 1, 0) === false &&
            shouldNotifyAllDone('finish', 2, 1) === false &&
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
        } catch (err) {
          check('exception', false, err && err.message);
        }
        console.log(results.join('\n'));
        console.log(results.every((r) => r.startsWith('PASS')) ? 'SELFTEST_OK' : 'SELFTEST_FAIL');
        flushWrite();
        isQuitting = true;
        app.quit();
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
          await run("document.getElementById('btnOpenSettings').click(); true");
          await sleep(650);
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
          // 开机自启：开发模式下点开关应提示原因且保持关闭
          await run("document.querySelector('[data-switch=\"autostart\"]').click(); true");
          await sleep(350);
          const autoToast = await run("document.getElementById('toast').textContent");
          const autoOn = await run("document.querySelector('[data-switch=\"autostart\"]').classList.contains('on')");
          console.log('[uitest] autostart toast=', autoToast, 'on=', autoOn);
          const autostartOk = !autoOn && /开发模式/.test(autoToast);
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
            const Du = window.TodoDates;
            const today = Du.todayStr();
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
          // 勾选链路与撤回/导入：连点只归档一次、勾后立刻删除不归档、重绘不让已勾的行复活、
          // 撤回保留截止日期（已过期则抬到今天）、导入原样带回日期与创建时间
          const lock = await run(`(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const T = window.__uitest;
            const Du = window.TodoDates;
            if (!T) return { hook: false };
            const tomorrow = Du.addDays(Du.todayStr(), 1);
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
            // 4) 撤回：截止日期原样带回
            document.getElementById('openArch').click();
            archRow('UI 回归：连点').querySelector('button').click();
            const back = T.state().tasks.find((x) => x.id === a.id);
            const restore = !!back && back.due === tomorrow && archCount(a.id) === 0;
            // 5) 导入：due / at 原样带回，重复导入不新增；已过期的归档撤回后抬到今天
            const batch = {
              tasks: [{ id: 'ui-imp-1', text: 'UI 回归：导入', p: 0, due: '2026-12-24', at: 123 }],
              archived: [{ id: 'ui-imp-a1', text: 'UI 回归：导入归档', p: 1, due: '2026-01-10', doneAt: 456 }]
            };
            const first = T.applyImport(batch);
            const again = T.applyImport(batch);
            const it = T.state().tasks.find((x) => x.id === 'ui-imp-1');
            const ia = T.state().archived.find((x) => x.id === 'ui-imp-a1');
            const imp = first === 2 && again === 0 && !!it && it.due === '2026-12-24' && it.at === 123 &&
              !!ia && ia.due === '2026-01-10' && ia.p === 1 && ia.doneAt === 456;
            archRow('UI 回归：导入归档').querySelector('button').click();
            const lifted = T.state().tasks.find((x) => x.id === 'ui-imp-a1');
            const lift = !!lifted && lifted.due === Du.todayStr();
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
            const yst = Du.addDays(Du.todayStr(), -1);
            const dueBtn = document.getElementById('btnDue');
            T.setComposerDue(yst);
            T.fakeDay(yst);
            const travelled = T.checkDay() === true && dueBtn.textContent.trim() === '今天';
            T.setComposerDue(Du.addDays(Du.todayStr(), 2));
            T.fakeDay(yst);
            const keptFuture = T.checkDay() === true && dueBtn.textContent.trim() === '后天';
            T.setComposerDue(yst);
            T.fakeDay(yst);
            const z = await add('UI 回归：跨零点', null);
            const addHealed = !!z && z.due === Du.todayStr() && dueBtn.textContent.trim() === '今天';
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
            return { hook: true, dbl, del, revive, restore, imp, lift, editOk, undoOk, dayOk, focused: document.hasFocus() };
          })()`);
          console.log('[uitest] finish lock / restore / import', JSON.stringify(lock));
          const lockOk = !!(lock && lock.hook && lock.dbl && lock.del && lock.revive && lock.restore && lock.imp &&
            lock.lift && lock.editOk && lock.undoOk && lock.dayOk);
          // 落盘失败 → 提示条 + 设置页「数据」留一行；写成功后撤掉
          clearTimeout(writeTimer);
          writeTimer = null;
          writeFails = 0;
          writeNotified = false;
          writeDirty = true;
          fs.mkdirSync(STORE_FILE + '.tmp');
          const w1 = writeStoreNow();
          clearTimeout(writeTimer);
          writeTimer = null;
          const w2 = writeStoreNow();
          clearTimeout(writeTimer);
          writeTimer = null;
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
          console.log(sheetClosed && cursorOk && hotkeyOk && autostartOk && motionOk && enterOk && dueOk && lockOk && writeOk ? 'UITEST_PASS' : 'UITEST_FAIL');
        } catch (err) {
          console.error('[uitest]', err);
        }
        isQuitting = true;
        app.quit();
      }, 1500);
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
        flushWrite();
        isQuitting = true;
        app.quit();
      }, 2500);
    });
  }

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
        if (!win) return;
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
function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && !win.isMinimized()) {
    win.hide();
  } else {
    win.show();
    win.focus();
  }
}

/* ---------------- IPC ---------------- */
ipcMain.handle('store:load', () => ({
  ...store,
  settings: { ...store.settings },
  view: statePayload(),
  notice: storeNotice
}));

ipcMain.handle('store:save', (e, payload) => {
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
    if (typeof s.showInTaskbar === 'boolean' && s.showInTaskbar !== store.settings.showInTaskbar) {
      store.settings.showInTaskbar = s.showInTaskbar;
      if (win) win.setSkipTaskbar(!s.showInTaskbar);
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

ipcMain.handle('list:export', async () => {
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

ipcMain.handle('list:import', async () => {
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

ipcMain.handle('win:get-state', () => statePayload());

ipcMain.handle('hotkey:set', (e, accel) => {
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

ipcMain.handle('win:collapse', (e, payload) => {
  const next = !!(payload && payload.collapsed);
  const m = payload && payload.mode;
  setCollapsed(next, m);
  refreshTrayMenu();
  return statePayload();
});

ipcMain.handle('win:set-mode', (e, m) => {
  setMode(m);
  refreshTrayMenu();
  return statePayload();
});

/* ---------------- MOTION2：书挡式窗口缩放 ----------------
   渲染层在页面内把外壳从展开矩形缩到收起锚点，全程不动窗口；
   只在动画开始/结束时各做一次 setBounds，把窗口"托住"外壳。
   begin 只放大窗口、不发 state；end 落状态并瞬时收/放窗口。 */
ipcMain.handle('motion2:begin', (e, payload) => {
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
ipcMain.handle('win:rail-plan', () => {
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

ipcMain.handle('motion2:end', (e, payload) => {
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

ipcMain.handle('win:peek', (e, on) => {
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
ipcMain.on('win:rail-drag', (e, p) => {
  if (!win || win.isDestroyed() || !p) return;
  if (!collapsed || mode !== 'rail') return;
  railDragging = true;
  const t = railDropPoint(p);
  store.settings.railSide = t.side;
  store.settings.railRatio = t.ratio;
  win.setBounds({ x: t.x, y: t.y, width: t.width, height: t.height }, false);
  if (railSideSent !== t.side) {
    railSideSent = t.side;
    win.webContents.send('win:rail-side', t.side);
  }
});

ipcMain.on('win:rail-drag-end', () => {
  railDragging = false;
  if (!win || win.isDestroyed()) return;
  scheduleWrite();
  sendState();
});

ipcMain.on('win:drag-start', (e, p) => {
  if (!win || win.isDestroyed() || !p) return;
  dragState = {
    cursor: { x: p.x, y: p.y },
    origin: win.getPosition(),
    size: win.getSize()
  };
});

ipcMain.on('win:drag-move', (e, p) => {
  if (!dragState || !win || win.isDestroyed() || !p) return;
  const dx = p.x - dragState.cursor.x;
  const dy = p.y - dragState.cursor.y;
  const pos = clampPosition(
    dragState.origin[0] + dx,
    dragState.origin[1] + dy,
    dragState.size[0],
    dragState.size[1]
  );
  win.setPosition(pos.x, pos.y, false);
});

ipcMain.on('win:drag-end', () => {
  if (!dragState) return;
  dragState = null;
  commitDragPosition();
});

ipcMain.on('win:hide', () => { if (win) win.hide(); });
ipcMain.on('app:quit', () => { isQuitting = true; app.quit(); });
ipcMain.handle('app:reveal-data', () => { ensureDir(); shell.openPath(APP_DIR); return true; });
ipcMain.handle('app:set-autostart', (e, enabled) => applyAutostart(!!enabled));

/* ---------------- 生命周期 ---------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { win.show(); win.focus(); }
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

    // 开发辅助：STICKY_AUTOTEST=1（仅打包后）→ 写一次登录项、读回、再撤销，验证注册链路
    if (process.env.STICKY_AUTOTEST === '1' && app.isPackaged) {
      setTimeout(() => {
        const on = applyAutostart(true);
        const readOn = autostartInfo().enabled;
        const off = applyAutostart(false);
        const readOff = autostartInfo().enabled;
        console.log('AUTOTEST on=' + JSON.stringify(on), 'read=' + readOn, 'off=' + JSON.stringify(off), 'read2=' + readOff, 'autoStarted=' + autoStarted);
        console.log(on.ok && readOn && off.ok && !readOff ? 'AUTOTEST_PASS' : 'AUTOTEST_FAIL');
        flushWrite();
        isQuitting = true;
        app.quit();
      }, 1800);
    }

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

