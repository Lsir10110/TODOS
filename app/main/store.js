'use strict';

/*
 * 便签 TODO · 本地存储与导入导出模块
 * ------------------------------------------------------------
 * 无 Electron UI 依赖，可被主进程与 Node 单测直接引入：
 *   - 数据结构归一化 / v1→v2 迁移（parseStore / normalizeList）
 *   - 容错读取（占用重试、UTF-8 BOM、高版本只读、损坏现场备份）
 *   - 原子写入（.tmp + rename）、每日备份与 7 天清理、失败退避重试
 *   - 清单导入/导出校验、内容指纹稳定 ID、对话框目录记忆
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const TodoTasks = require('../shared/tasks');
const { clampNumber } = require('../shared/motion');

const STORE_VERSION = 2;
const FALLBACK_HOTKEY = 'Control+Alt+Space';  // 用户热键被占用时的兜底
const APPEARANCES = ['system', 'light', 'dark'];
/* 导入文件上限：一条任务（200 字中文 + 字段）约 700 字节，8 MB 够放一万多条，再多就不是清单了 */
const IMPORT_MAX_BYTES = 8 * 1024 * 1024;

const READ_RETRY_CODES = { EBUSY: 1, EPERM: 1, EACCES: 1 };
const DEFAULT_READ_RETRIES = 5;
const DEFAULT_READ_RETRY_WAIT = 150;
const DEFAULT_WRITE_DEBOUNCE_MS = 300;
const DEFAULT_WRITE_RETRY_DELAYS = [1000, 3000, 10000];

const DEFAULTS = {
  version: STORE_VERSION,
  tasks: [],
  archived: [],
  settings: {
    mode: 'pill',
    theme: 'mist',
    appearance: 'system',     // 浅色/深色：system / light / dark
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

function normalizeAppearance(v) {
  return APPEARANCES.includes(v) ? v : 'system';
}

function cleanText(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 200);
}

function cleanId(v) {
  const s = String(v == null ? '' : v).trim();
  return s ? s.slice(0, 48) : null;
}

/* 无 id 的导入项用内容指纹生成稳定 id：同一份文件反复导入才能按 id 去重。
   不同 due/p/时间戳会得到不同指纹；文件里完全相同的重复项则合并为一条。 */
function importFingerprint(kind, item, text) {
  const raw = [
    kind,
    text,
    (item && item.due) || '',
    item && item.p ? 1 : 0,
    (item && item.at) || 0,
    (item && item.doneAt) || 0
  ].join('\u0000');
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
}

/* ---------------- 任务清洗（v2：待办必须有截止日期，归档保留历史日期） ---------------- */
function normalizeTask(raw, archived) {
  if (!raw || typeof raw !== 'object') return null;
  const text = cleanText(raw.text);
  if (!text) return null;
  const id = cleanId(raw.id) ||
    ((archived ? 'impa-' : 't-') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  // 字段形状只有 shared/tasks.js 一份定义
  return archived ? TodoTasks.toArchived({ ...raw, id, text }) : TodoTasks.toTask({ ...raw, id, text });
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

function emptyStore() {
  return { version: STORE_VERSION, tasks: [], archived: [], settings: { ...DEFAULTS.settings } };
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
  settings.appearance = normalizeAppearance(settings.appearance);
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

function sanitizeList(data) {
  const tasksIn = Array.isArray(data) ? data : (data && Array.isArray(data.tasks) ? data.tasks : []);
  const archIn = (!Array.isArray(data) && data && Array.isArray(data.archived)) ? data.archived : [];
  const taskSeen = new Set();
  const tasks = [];
  for (const t of tasksIn) {
    const text = cleanText(t && t.text);
    if (!text) continue;
    const id = cleanId(t.id) || ('imp-' + importFingerprint('task', t, text));
    if (taskSeen.has(id)) continue;
    taskSeen.add(id);
    tasks.push(TodoTasks.toTask({ ...t, id, text }));
  }
  const archSeen = new Set();
  const archived = [];
  for (const a of archIn) {
    const text = cleanText(a && a.text);
    if (!text) continue;
    const id = cleanId(a.id) || ('impa-' + importFingerprint('archived', a, text));
    if (archSeen.has(id)) continue;
    archSeen.add(id);
    archived.push(TodoTasks.toArchived({ ...a, id, text }));
  }
  return { tasks, archived };
}

/* 读并校验导入文件。先看大小再读（选错了大文件不至于整个读进内存），再看版本
   （比当前程序新的不导：降级导入会丢掉它不认识的字段），最后清洗成任务 */
function readImportFile(file) {
  let raw;
  try {
    if (fs.statSync(file).size > IMPORT_MAX_BYTES) {
      return { ok: false, error: '文件超过 ' + (IMPORT_MAX_BYTES / 1024 / 1024) + ' MB，不是一份清单文件' };
    }
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, error: '文件读不出来：' + String((e && e.message) || e) };
  }
  let data;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));   // 记事本等编辑器会在文件头留 BOM
  } catch (e) {
    // 解析器的英文报错对用户没用，提示条也放不下
    return { ok: false, error: '不是有效的清单文件：内容不是合法的 JSON' };
  }
  const v = Number(data && data.version);
  if (Number.isFinite(v) && v > STORE_VERSION) {
    return { ok: false, error: '文件来自更新的版本（v' + v + '），请先把便签 TODO 升级到最新版本再导入' };
  }
  const { tasks, archived } = sanitizeList(data);
  if (!tasks.length && !archived.length) {
    return { ok: false, error: '文件里没有可识别的任务' };
  }
  return { ok: true, tasks, archived, path: file };
}

function dateStamp(nowMs) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 创建带状态机（防抖落盘、退避重试、每日备份、只读保护）的本地存储实例。
 */
function createStore(options) {
  const opts = options || {};
  const appDir = opts.appDir;
  if (!appDir) throw new Error('appDir is required');
  const storeFile = opts.storeFile || path.join(appDir, 'tasks.json');
  const getDocumentsDir = typeof opts.getDocumentsDir === 'function' ? opts.getDocumentsDir : () => appDir;
  const onWriteState = typeof opts.onWriteState === 'function' ? opts.onWriteState : null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const readRetries = Number.isFinite(opts.readRetries) ? opts.readRetries : DEFAULT_READ_RETRIES;
  const readRetryWait = Number.isFinite(opts.readRetryWait) ? opts.readRetryWait : DEFAULT_READ_RETRY_WAIT;
  const writeDebounceMs = Number.isFinite(opts.writeDebounceMs) ? opts.writeDebounceMs : DEFAULT_WRITE_DEBOUNCE_MS;
  const writeRetryDelays = Array.isArray(opts.writeRetryDelays) && opts.writeRetryDelays.length
    ? opts.writeRetryDelays
    : DEFAULT_WRITE_RETRY_DELAYS;

  let current = null;
  let writeTimer = null;
  let writeDirty = false;      // 有改动还没成功写进文件
  let writeFails = 0;          // 连续写失败的次数，成功后清零
  let writeNotified = false;   // 已经告诉过渲染层"保存失败"，成功后要再告诉一次
  let writeLastError = '';     // 最近一次写失败的原因，退出拦截时给用户看
  let abandonWrites = false;   // 退出时用户选了「仍要退出」：放弃没写进去的改动
  let storeReadOnly = false;   // 数据文件读不了 / 来自更高版本：本次运行只读，不落盘
  let storeNotice = null;      // 启动时的数据异常说明，随 store:load 交给渲染层提示
  let bootWriteNeeded = false; // 启动时是否确实需要写回：旧版本迁移、损坏文件重建；干净 v2 不再空写

  function ensureDir() {
    try {
      if (!fs.existsSync(appDir)) fs.mkdirSync(appDir, { recursive: true });
    } catch (e) { /* ignore */ }
  }

  function notifyWriteState(ok) {
    if (!onWriteState) return;
    onWriteState({
      ok,
      file: path.basename(storeFile),
      error: ok ? null : writeLastError
    });
  }

  /* 读数据文件。顺带设置只读/提示/是否需要写回标记。
     原则：只要不能确定文件是坏的，就不用空数据去盖它。 */
  async function readStore() {
    storeReadOnly = false;
    storeNotice = null;
    bootWriteNeeded = false;
    const unreadable = (e) => {
      storeReadOnly = true;
      storeNotice = {
        message: '数据文件读取失败，本次不保存修改',
        detail: path.basename(storeFile) + ' 无法读取（' + ((e && e.code) || '未知错误') + '），可能被其它程序占用。' +
          '已用空白内容打开；关闭占用它的程序后重启即可恢复。'
      };
      return emptyStore();
    };
    let raw;
    for (let attempt = 0; ; attempt++) {
      try {
        raw = fs.readFileSync(storeFile, 'utf8');
        break;
      } catch (e) {
        if (e.code === 'ENOENT') return emptyStore();               // 首次运行
        if (!READ_RETRY_CODES[e.code] || attempt >= readRetries) return unreadable(e);
        console.warn('[store] ' + path.basename(storeFile) + ' busy (' + e.code + '), retry ' +
          (attempt + 1) + '/' + readRetries);
        await new Promise((resolve) => setTimeout(resolve, readRetryWait));
      }
    }
    try {
      // 记事本等编辑器保存 UTF-8 时会留 BOM；JSON.parse 不认它，别把正常数据误判成损坏
      const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
      const v = Number(data && data.version);
      // 只有旧版本/缺版本需要写回；更高版本只读，不能因为 dirty 去碰文件
      bootWriteNeeded = !Number.isFinite(v) || v < STORE_VERSION;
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
      bootWriteNeeded = true;
      const backup = storeFile + '.corrupt-' + now();
      try { fs.copyFileSync(storeFile, backup); } catch (_) { /* ignore */ }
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
      if (!fs.existsSync(storeFile)) return;
      const nowMs = now();
      const target = path.join(appDir, `backup-${dateStamp(nowMs)}.json`);
      if (!fs.existsSync(target)) fs.copyFileSync(storeFile, target);

      // 只保留 7 天
      const files = fs.readdirSync(appDir).filter((f) => /^backup-\d{4}-\d{2}-\d{2}\.json$/.test(f));
      const cutoff = nowMs - 7 * 24 * 3600 * 1000;
      files.forEach((f) => {
        const m = f.match(/backup-(\d{4})-(\d{2})-(\d{2})\.json/);
        if (!m) return;
        const ts = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00`).getTime();
        if (ts < cutoff) {
          try { fs.unlinkSync(path.join(appDir, f)); } catch (_) { /* ignore */ }
        }
      });
    } catch (e) {
      console.error('[store] backup failed:', e && e.message);
    }
  }

  /* 写一次。返回"是否已经没有待写的改动"：写失败不算完，会排一次退避重试 */
  function writeStoreNow() {
    if (!current) return true;
    // 只读会话、或退出时用户选了放弃：本来就不落盘
    if (storeReadOnly || abandonWrites) return true;
    try {
      ensureDir();
      dailyBackup();
      const tmp = storeFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(current, null, 2), 'utf8');
      fs.renameSync(tmp, storeFile);
    } catch (e) {
      console.error('[store] write failed:', e && e.message);
      writeFails += 1;
      writeDirty = true;
      writeLastError = String((e && (e.code || e.message)) || e);
      // 第一次失败多半是杀毒扫描之类的一瞬间，不打扰用户；连着失败才提示
      if (writeFails >= 2 && !writeNotified) {
        writeNotified = true;
        notifyWriteState(false);
      }
      clearTimeout(writeTimer);
      const wait = writeRetryDelays[Math.min(writeFails - 1, writeRetryDelays.length - 1)];
      writeTimer = setTimeout(() => { writeTimer = null; writeStoreNow(); }, wait);
      return false;
    }
    writeDirty = false;
    writeFails = 0;
    if (writeNotified) {
      writeNotified = false;
      notifyWriteState(true);
    }
    return true;
  }

  function scheduleWrite() {
    writeDirty = true;
    // 正在失败重试：按退避的节奏来，不因为新改动提前再去撞同一个占用
    if (writeFails > 0 && writeTimer) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => { writeTimer = null; writeStoreNow(); }, writeDebounceMs);
  }

  /* 立即写一次（退出前、自检收尾）。返回"是否已经没有待写的改动" */
  function flushWrite() {
    clearTimeout(writeTimer);
    writeTimer = null;
    if (!writeDirty) return true;
    return writeStoreNow();
  }

  /* 导入/导出目录记忆：上次目录失效（被删 / 拔盘 / 无权限）时回退到文档目录 */
  function rememberedDialogDir() {
    const dir = current && current.settings ? current.settings.lastDialogDir : '';
    if (!dir) return '';
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch (e) {
      /* 目录不存在或不可访问，下面清掉记忆 */
    }
    if (current && current.settings) {
      current.settings.lastDialogDir = '';
      scheduleWrite();
    }
    return '';
  }

  function rememberDialogDir(filePath) {
    try {
      if (!filePath || !current || !current.settings) return;
      const dir = path.dirname(filePath);
      if (dir && dir !== current.settings.lastDialogDir && fs.statSync(dir).isDirectory()) {
        current.settings.lastDialogDir = dir;
        scheduleWrite();
      }
    } catch (e) {
      /* 记不住就算了，不影响本次导入/导出 */
    }
  }

  function exportDefaultPath() {
    const dir = rememberedDialogDir() || getDocumentsDir();
    return path.join(dir, `便签TODO-${dateStamp(now())}.json`);
  }

  function exportPayload() {
    return {
      app: 'sticky-todo',
      kind: 'todo-list',
      version: STORE_VERSION,
      exportedAt: new Date(now()).toISOString(),
      tasks: current ? current.tasks : [],
      archived: current ? current.archived : []
    };
  }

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
      return { readOnly: storeReadOnly, notice: storeNotice, bootWriteNeeded };
    },
    clearReadFlags() {
      storeReadOnly = false;
      storeNotice = null;
    }
  };

  return {
    appDir,
    storeFile,
    get: () => current,
    set: (s) => { current = s; },
    ensureDir,
    readStore,
    dailyBackup,
    writeStoreNow,
    scheduleWrite,
    flushWrite,
    rememberedDialogDir,
    rememberDialogDir,
    exportDefaultPath,
    exportPayload,
    getNotice: () => storeNotice,
    isReadOnly: () => storeReadOnly,
    isBootWriteNeeded: () => bootWriteNeeded,
    setWriteDirty: (v) => { writeDirty = !!v; },
    setAbandonWrites: (v) => { abandonWrites = !!v; },
    isAbandonWrites: () => abandonWrites,
    getWriteLastError: () => writeLastError,
    test: testHandles
  };
}

module.exports = {
  STORE_VERSION,
  FALLBACK_HOTKEY,
  APPEARANCES,
  IMPORT_MAX_BYTES,
  DEFAULTS,
  normalizeAppearance,
  cleanText,
  cleanId,
  importFingerprint,
  normalizeTask,
  normalizeList,
  emptyStore,
  parseStore,
  sanitizeList,
  readImportFile,
  createStore
};
