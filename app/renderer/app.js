'use strict';

/*
 * 便签 TODO · 渲染层逻辑
 * 与主进程的契约见 preload.js：window.api
 */
(function () {
  const api = window.api;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const THEMES = [
    { id: 'mist',   name: '雾蓝', accent: '#5b7cfa', tint: '255,255,255', tintDark: '43,48,62' },
    { id: 'sakura', name: '樱粉', accent: '#d9779b', tint: '255,251,253', tintDark: '52,40,50' },
    { id: 'mint',   name: '薄荷', accent: '#3fa38c', tint: '250,255,253', tintDark: '36,50,48' },
    { id: 'sand',   name: '沙金', accent: '#b98537', tint: '255,250,240', tintDark: '52,46,38' }
  ];

  const DEFAULTS = {
    mode: 'pill',
    theme: 'mist',
    appearance: 'system',
    glass: 88,
    alwaysOnTop: true,
    rememberPosition: true,
    hotkey: 'Alt+Space',
    motionExpand: 460,
    motionCollapse: 300,
    motionBounce: 0.8,
    autostart: false,
    notifyAllDone: true
  };

  const S = { tasks: [], archived: [], settings: Object.assign({}, DEFAULTS) };
  let view = {
    collapsed: false, mode: 'pill', storeFile: '', hotkey: 'Alt+Space', hotkeyOk: true,
    autostart: false, autostartSupported: false,
    motion: { expand: 460, collapse: 300, bounce: 0.8 },
    railShell: null
  };

  /* 仅在 STICKY_PERF=1（主进程以 ?perf=1 载入）时采集 rAF 间隔，供动效诊断 */
  if (new URLSearchParams(location.search).has('perf')) {
    const marks = [];
    let base = performance.now();
    const loop = (ts) => {
      marks.push(ts);
      if (marks.length > 6000) marks.splice(0, 3000);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.__perfMark = () => { base = performance.now(); };
    window.__perfDigest = () => {
      const ts = marks.filter((t) => t >= base);
      const d = [];
      for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]);
      if (!d.length) return { n: 0, p50: 0, p95: 0, max: 0 };
      const a = d.slice().sort((x, y) => x - y);
      const q = (p) => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))] * 10) / 10;
      return { n: a.length, p50: q(0.5), p95: q(0.95), max: q(1) };
    };
  }
  let booted = false;

  /* 截止日期工具（shared/dates.js 由 index.html 先加载） */
  const Dates = window.TodoDates;
  /* STICKY_TODAY 由主进程转成 ?today=YYYY-MM-DD：测试/截图时冻结"今天"，不影响真实运行 */
  const TODAY_PARAM = new URLSearchParams(location.search).get('today');
  const TODAY_FIXED = Dates.isValidDate(TODAY_PARAM) ? TODAY_PARAM : null;
  function todayStr() {
    return TODAY_FIXED || Dates.todayStr();
  }
  let composerDue = todayStr();
  let dueTarget = null;
  let dueAnchor = null;

  /* 小工具 */
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /* 任务形状、导入合并、弹簧曲线、窗口几何都在 shared/：和主进程用同一份，别在这里再写一遍 */
  const Tasks = window.TodoTasks;
  const Motion = window.TodoMotion;
  const Geo = window.TodoGeometry;

  /* ---------------- 跨零点 ---------------- */
  /* "今天"按本地日期算。应用挂过夜后，输入框的默认日期、列表里的"今天 / 明天"、
     药丸条上的日期都得跟着换，所以记着上次看到的日期，变了就重算一遍。 */
  let dayStamp = todayStr();

  function checkDayChange() {
    const today = todayStr();
    if (today === dayStamp) return false;
    dayStamp = today;
    // 输入框里还停着昨天或更早的日期：回到今天。选过的未来日期不动。
    // 只在跨天这一刻做——平时用户主动选一个过去的日期是允许的（新建一条已逾期的）
    if (composerDue < today) composerDue = today;
    renderComposerDue();
    render();
    return true;
  }

  /* ---------------- 截止日期 ---------------- */
  function dueLabel(due) {
    const d = Dates.cleanDue(due, todayStr());
    const n = Dates.diffDays(todayStr(), d);
    if (n === 0) return '今天';
    if (n === 1) return '明天';
    if (n === 2) return '后天';
    if (n < 0) return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
    const dt = new Date(d + 'T00:00:00');
    if (n < 7) return '周' + '日一二三四五六'[dt.getDay()];
    return `${dt.getMonth() + 1}/${dt.getDate()}`;
  }

  function dueState(due) {
    const n = Dates.diffDays(todayStr(), Dates.cleanDue(due, todayStr()));
    if (n < 0) return 'late';
    if (n === 0) return 'today';
    return '';
  }

  function renderComposerDue() {
    const btn = $('#btnDue');
    if (!btn) return;
    const label = dueLabel(composerDue);
    btn.textContent = label;
    btn.title = '截止日期：' + composerDue + '（点击修改）';
    btn.classList.toggle('soft', label !== '今天');
  }

  function closeDuePop(opts) {
    const o = opts || {};
    const anchor = dueAnchor;
    const pop = $('#duePop');
    if (pop) pop.hidden = true;
    if (pop) pop.setAttribute('inert', '');
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
    dueAnchor = null;
    dueTarget = null;
    // 选完日期 / 按 Esc 时把焦点还给触发按钮；点面板外关闭则不抢用户新点击的焦点
    if (o.restoreFocus && anchor && anchor.isConnected && !document.body.classList.contains('is-collapsed')) {
      anchor.focus({ preventScroll: true });
    }
  }

  function openDuePop(anchor, target) {
    const pop = $('#duePop');
    if (!pop) return;
    closeDuePop({ restoreFocus: false });
    dueTarget = target;
    dueAnchor = anchor;
    const current = target === 'composer'
      ? composerDue
      : (S.tasks.find((t) => t.id === target.id) || {}).due;
    const due = Dates.cleanDue(current, todayStr());
    $('#dueInput').value = due;
    pop.hidden = false;
    pop.removeAttribute('inert');
    anchor.setAttribute('aria-expanded', 'true');

    const a = anchor.getBoundingClientRect();
    const f = $('#floater').getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    let left = a.left - f.left + a.width / 2 - pw / 2;
    left = Math.max(8, Math.min(f.width - pw - 8, left));
    let top;
    if (target === 'composer') {
      top = a.top - f.top - ph - 8;
      if (top < 8) top = a.bottom - f.top + 8;
    } else {
      top = a.bottom - f.top + 8;
      if (top + ph > f.height - 8) top = a.top - f.top - ph - 8;
    }
    top = Math.max(8, Math.min(f.height - ph - 8, top));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';

    const n = Dates.diffDays(todayStr(), due);
    $$('.due-quick button').forEach((b) => b.classList.toggle('on', Number(b.dataset.offset) === n && n >= 0));
    // 气泡在面板末尾，Tab 顺序到不了；打开后把焦点送进快捷按钮
    requestAnimationFrame(() => {
      const first = pop.querySelector('.due-quick button.on') || pop.querySelector('.due-quick button');
      if (first && !pop.hidden) first.focus({ preventScroll: true });
    });
  }

  function applyDue(date) {
    const wasComposer = dueTarget === 'composer';
    const clean = Dates.cleanDue(date, todayStr());
    if (wasComposer) {
      composerDue = clean;
      renderComposerDue();
    } else if (dueTarget && dueTarget.id) {
      const t = S.tasks.find((x) => x.id === dueTarget.id);
      if (t) {
        const wasOverdue = t.due < todayStr();
        t.due = clean;
        persist();
        render();
        if (wasOverdue) {
          const d = new Date(clean + 'T00:00:00');
          toast(`已安排到 ${d.getMonth() + 1}月${d.getDate()}日`);
        } else {
          toast('截止日期改为' + dueLabel(clean));
        }
      }
    }
    closeDuePop({ restoreFocus: wasComposer });
  }

  /* 逾期行的一键改期：改完立刻离开逾期清单，回主清单对应位置 */
  function reschedule(t, date) {
    const clean = Dates.cleanDue(date, todayStr());
    t.due = clean;
    persist();
    closeDuePop();
    render();
    const d = new Date(clean + 'T00:00:00');
    toast(`已安排到 ${d.getMonth() + 1}月${d.getDate()}日`);
  }

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
  }

  let toastTimer = null;
  /* action 可选：{ label, fn }。带按钮的提示条可以点（删除后的「撤销」） */
  function toast(msg, ms, action) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = '';
    const span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);
    el.classList.toggle('has-action', !!action);
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', action.fn);
      el.appendChild(btn);
    }
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms || 1600);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastTimer = null;
    const el = $('#toast');
    if (el) el.classList.remove('show');
  }

  /* 设置页「数据」分区的常驻说明：按来源各记一行，问题解决了就撤掉 */
  const warns = new Map();
  function setWarn(key, text) {
    if (text) warns.set(key, text); else warns.delete(key);
    const el = $('#dataWarn');
    if (!el) return;
    const lines = Array.from(warns.values());
    el.hidden = !lines.length;
    el.textContent = lines.join('\n');
  }

  /* 启动时的数据异常（损坏 / 读不了 / 来自更高版本）：toast 一次，并在「数据」里留一行，
     关掉窗口再回来还能看到 */
  function showNotice(notice) {
    setWarn('boot', notice.detail || notice.message);
    toast(notice.message, 9000);
  }

  /* 落盘失败（文件被占用等）：主进程连续失败后才通知，写成功后再通知一次 */
  function onWriteState(s) {
    if (!s) return;
    if (s.ok) {
      setWarn('write', null);
      toast('数据已保存');
    } else {
      setWarn('write', `改动还没写进 ${s.file}（${s.error}），正在自动重试；文件可能被其它程序占用。`);
      toast('数据保存失败，正在重试…', 8000);
    }
  }

  /* reason 可选：'finish' 表示这次保存是勾选完成造成的，主进程据此决定要不要发"全部完成" */
  function persist(reason) {
    if (!api) return;
    api.save({
      tasks: S.tasks,
      archived: S.archived,
      settings: Object.assign({}, S.settings, { mode: view.mode }),
      reason: reason || null
    });
  }

  /* ---------------- 外观 ---------------- */
  // 外观是"浅色/深色"这一维，和主题色（强调色 id）分开；system 时跟随系统。
  const APPEARANCES = ['system', 'light', 'dark'];
  const APPEARANCE_MEDIA = window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

  function normalizeAppearance(v) {
    return APPEARANCES.includes(v) ? v : 'system';
  }

  function systemAppearance() {
    return APPEARANCE_MEDIA && APPEARANCE_MEDIA.matches ? 'dark' : 'light';
  }

  function effectiveAppearance(v) {
    const value = normalizeAppearance(v);
    return value === 'system' ? systemAppearance() : value;
  }

  function applyAppearance(v) {
    const value = normalizeAppearance(v);
    S.settings.appearance = value;
    // 只给根元素一个有效值：CSS 用 html[data-appearance="dark"] 覆盖令牌
    document.documentElement.dataset.appearance = effectiveAppearance(value);
    $$('#appearanceCards .appearance-card').forEach((b) => {
      const on = b.dataset.appearance === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }

  if (APPEARANCE_MEDIA) {
    const onChange = () => {
      if (normalizeAppearance(S.settings.appearance) === 'system') applyAppearance('system');
    };
    if (APPEARANCE_MEDIA.addEventListener) APPEARANCE_MEDIA.addEventListener('change', onChange);
    else if (APPEARANCE_MEDIA.addListener) APPEARANCE_MEDIA.addListener(onChange);
  }

  function applyTheme(id) {
    const t = THEMES.find((x) => x.id === id) || THEMES[0];
    S.settings.theme = t.id;
    const root = document.documentElement.style;
    root.setProperty('--accent', t.accent);
    root.setProperty('--tint', t.tint);
    root.setProperty('--tint-dark', t.tintDark || t.tint);
    root.setProperty('--accent-soft', `rgba(${hexToRgb(t.accent)},.12)`);
    $$('#swatches .sw').forEach((b) => {
      const on = b.dataset.theme === t.id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function applyGlass(v) {
    const val = Math.max(0, Math.min(100, Math.round(v)));
    S.settings.glass = val;
    // 纯 CSS 玻璃：窗口透明，白层负责可读性，圆角由页面自己控制
    const ga = 0.55 + (val / 100) * 0.38;
    const gb = Math.max(0.18, ga - 0.12);
    const root = document.documentElement.style;
    root.setProperty('--ga', ga.toFixed(3));
    root.setProperty('--gb', gb.toFixed(3));
    const label = $('#glassVal');
    const range = $('#glassRange');
    if (label) label.textContent = val + '%';
    if (range && Number(range.value) !== val) range.value = String(val);
  }

  function reflectSettings() {
    $('#glassRange').value = String(S.settings.glass);
    $('#glassVal').textContent = S.settings.glass + '%';
    const mExp = $('#motionExpandRange');
    if (mExp) {
      mExp.value = String(S.settings.motionExpand);
      $('#motionExpandVal').textContent = S.settings.motionExpand + 'ms';
      $('#motionCollapseRange').value = String(S.settings.motionCollapse);
      $('#motionCollapseVal').textContent = S.settings.motionCollapse + 'ms';
      $('#motionBounceRange').value = String(S.settings.motionBounce);
      $('#motionBounceVal').textContent = Number(S.settings.motionBounce).toFixed(1) + '%';
    }
    $$('#modeCards .mode-card').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.settings.mode));
    $$('#appearanceCards .appearance-card').forEach((b) => {
      const on = b.dataset.appearance === normalizeAppearance(S.settings.appearance);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    $$('.sw-track').forEach((b) => {
      const k = b.dataset.switch;
      const on = !!S.settings[k];
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    document.body.dataset.shape = S.settings.mode;
    renderHotkey();
  }

  function buildSwatches() {
    const box = $('#swatches');
    box.innerHTML = '';
    THEMES.forEach((t) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sw';
      b.dataset.theme = t.id;
      b.title = t.name;
      b.setAttribute('aria-label', '主题：' + t.name);
      b.setAttribute('aria-pressed', t.id === S.settings.theme ? 'true' : 'false');
      b.innerHTML = `<span style="--c:${t.accent}"></span>`;
      b.addEventListener('click', () => {
        applyTheme(t.id);
        persist();
      });
      box.appendChild(b);
    });
  }

  /* ---------------- 形态 ---------------- */
  let morphTimer = 0;
  let pendingRender = false;
  const QUERY = new URLSearchParams(location.search);
  const MORPH_FX = !QUERY.has('nofx');
  const NO_FADE = QUERY.has('nofade');
  const MOTION2 = QUERY.has('motion2');
  const M2_SLOW = Math.max(1, Math.min(8, Number(QUERY.get('slow') || 1) || 1));
  // 系统「减少动态效果」：CSS 已经关掉了 transition，但页面内的弹簧和主进程的窗口补间还在跑。
  // 这里统一成"直接落终态"，并把偏好同步给主进程（托盘/回退路径也用得上）。
  const REDUCE_MEDIA = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reduceOverride = null;
  function prefersReducedMotion() {
    return reduceOverride != null ? reduceOverride : !!(REDUCE_MEDIA && REDUCE_MEDIA.matches);
  }
  function syncReducedMotion() {
    if (api && api.setReducedMotion) api.setReducedMotion(prefersReducedMotion());
  }
  if (REDUCE_MEDIA && REDUCE_MEDIA.addEventListener) {
    REDUCE_MEDIA.addEventListener('change', () => {
      if (reduceOverride == null) syncReducedMotion();
    });
  }
  // 页面内的目标矩形：展开 320×452，药丸贴左上、圆钮贴右下（单位 DIP，和主进程同一份常量）
  const M2_EXPANDED = { left: 0, top: 0, ...Geo.EXPANDED };
  const M2_SHAPES = { pill: Geo.shapeAnchor('pill'), orb: Geo.shapeAnchor('orb') };
  if (MOTION2) document.body.classList.add('m2');
  if (MOTION2 && M2_SLOW > 1) document.body.classList.add('m2-slow');

  /* 回退路径（MOTION2 关闭时）据此决定 morphing 类停多久；MOTION2 的弹簧在 m2Spring 里自己取参数 */
  function motionDur(expand) {
    return Motion.motionParams(S.settings, expand).dur;
  }

  function beginMorph(ms) {
    if (MORPH_FX) document.body.classList.add('morphing');
    clearTimeout(morphTimer);
    morphTimer = setTimeout(() => {
      document.body.classList.remove('morphing');
      document.body.classList.remove('instant-collapse');
      if (pendingRender) { pendingRender = false; render(); }
    }, ms);
  }

  /* MOTION2：外壳在页面里变形，窗口只在首尾各 setBounds 一次 */
  function m2Floater() { return $('#floater'); }
  function m2Set(g) {
    const f = m2Floater();
    if (!f) return;
    f.style.left = g.left + 'px';
    f.style.top = g.top + 'px';
    f.style.width = g.width + 'px';
    f.style.height = g.height + 'px';
  }
  function m2Clear() {
    const f = m2Floater();
    if (!f) return;
    f.style.left = f.style.top = f.style.width = f.style.height = '';
  }
  function m2Spring(from, to, expand, done) {
    const f = m2Floater();
    // 减少动态效果：不逐帧补间，直接落到目标矩形；仍留一帧让调用方按顺序收尾
    if (prefersReducedMotion()) {
      m2Set(to);
      requestAnimationFrame(() => done());
      return;
    }
    const t0 = performance.now();
    const mp = Motion.motionParams(S.settings, expand);
    // 时长只缩放角频率，阻尼形状不变；M2_SLOW 用于抓帧慢放
    const omega = mp.omega / M2_SLOW;
    function frame() {
      const k = Math.min(1, (performance.now() - t0) / M2_SLOW / mp.dur);
      const e = Motion.springValue(k, mp.zeta, omega);
      if (f) {
        f.style.left = (from.left + (to.left - from.left) * e).toFixed(2) + 'px';
        f.style.top = (from.top + (to.top - from.top) * e).toFixed(2) + 'px';
        f.style.width = (from.width + (to.width - from.width) * e).toFixed(2) + 'px';
        f.style.height = (from.height + (to.height - from.height) * e).toFixed(2) + 'px';
      }
      if (k >= 1) done();
      else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function m2Collapse() {
    if (view.collapsed) return;
    if (view.mode === 'rail') { railCollapse(); return; }
    const shape = M2_SHAPES[view.mode] || M2_SHAPES.pill;
    view.collapsed = true;
    closeSheets({ silent: true });
    closeDuePop();
    document.body.classList.add('is-collapsed', 'm2-anim');
    m2Set(M2_EXPANDED);
    if (window.__perfMark) window.__perfMark();
    m2Spring(M2_EXPANDED, shape, false, async () => {
      try { if (api) await api.motion2End({ collapsed: true, mode: view.mode }); } catch (_) { /* ignore */ }
      m2Clear();
      document.body.classList.remove('m2-anim');
    });
  }

  /* 边缘条收起：如果边缘条还在当前窗口里，就在窗口内演过去；否则先淡出再由主进程瞬时跳位。
     两种情况都不逐帧改窗口尺寸，避免窄条动画撕裂。 */
  async function railCollapse() {
    view.collapsed = true;
    closeSheets({ silent: true });
    closeDuePop();
    document.body.classList.add('is-collapsed', 'm2-anim');
    if (window.__perfMark) window.__perfMark();
    let plan = null;
    try { if (api && api.railPlan) plan = await api.railPlan(); } catch (_) { /* ignore */ }
    if (plan && plan.inside && plan.shell) {
      m2Set(M2_EXPANDED);
      m2Spring(M2_EXPANDED, plan.shell, false, async () => {
        try { if (api) await api.motion2End({ collapsed: true, mode: 'rail' }); } catch (_) { /* ignore */ }
        m2Clear();
        document.body.classList.remove('m2-anim');
      });
      return;
    }
    // 窗口离屏幕边缘较远：面板已经淡出，等一小拍再瞬时跳到边缘条（减少动态效果时不等）
    if (!prefersReducedMotion()) await new Promise((r) => setTimeout(r, 160));
    try { if (api) await api.motion2End({ collapsed: true, mode: 'rail' }); } catch (_) { /* ignore */ }
    m2Clear();
    document.body.classList.remove('m2-anim');
  }

  async function m2Expand() {
    if (!view.collapsed) return;
    view.collapsed = false;
    const start = (view.mode === 'rail' && view.railShell)
      ? view.railShell
      : (M2_SHAPES[view.mode] || M2_SHAPES.pill);
    document.body.classList.add('m2-anim', 'm2-expanding');
    m2Set(start);
    // 先把窗口托到目标矩形（边缘条时贴边），外壳仍在起点，再在页面里长出来
    try { if (api) await api.motion2Begin({ mode: view.mode }); } catch (_) { /* ignore */ }
    if (window.__perfMark) window.__perfMark();
    m2Spring(start, M2_EXPANDED, true, async () => {
      document.body.classList.remove('is-collapsed');
      document.body.classList.remove('m2-anim');
      document.body.classList.remove('m2-expanding');
      m2Clear();
      try { if (api) await api.motion2End({ collapsed: false, mode: view.mode }); } catch (_) { /* ignore */ }
    });
  }

  if (MOTION2) {
    window.__motion2 = {
      collapse: () => { m2Collapse(); return true; },
      expand: () => { m2Expand(); return true; },
      slow: M2_SLOW,
      digest: () => (window.__perfDigest ? window.__perfDigest() : null),
      // 测试用：强制/还原「减少动态效果」，同时同步给主进程
      reduce: (on) => {
        reduceOverride = on == null ? null : !!on;
        syncReducedMotion();
        return prefersReducedMotion();
      }
    };
  }

  // 仅供 STICKY_UITEST 驱动内部逻辑（主进程只在带该环境变量时附加 ?uitest=1）
  if (QUERY.has('uitest')) {
    window.__uitest = {
      state: () => S,
      today: () => todayStr(),
      applyImport,
      rerender: () => render(),
      setComposerDue: (d) => { composerDue = d; renderComposerDue(); },
      fakeDay: (d) => { dayStamp = d; },            // 假装上次看到的日期是 d
      checkDay: () => checkDayChange()
    };
  }

  function setCollapsed(next) {
    if (view.collapsed === next) return;
    // 收起后窗口只有一条药丸那么大，提示条会盖在上面挡点击
    if (next) { closeDuePop(); hideToast(); }
    if (MOTION2 && api && api.motion2Begin) {
      if (next) m2Collapse();
      else m2Expand();
      return;
    }
    view.collapsed = next;

    // 先切 DOM 再改窗口尺寸：避免中间一帧把 320 宽的面板塞进 274 的窗口
    document.body.classList.toggle('is-collapsed', next);
    if (!next) {
      document.body.classList.remove('peeking');
      closeSheets();
    }
    beginMorph(prefersReducedMotion() ? 20 : motionDur(next ? false : true) + 120);
    if (next && NO_FADE) document.body.classList.add('instant-collapse');
    if (api) {
      api.collapse({ collapsed: next, mode: view.mode, instant: prefersReducedMotion() }).then((st) => {
        if (st) applyGlass(S.settings.glass);
      }).catch(() => {});
    }
  }

  function collapse() { setCollapsed(true); }
  function expand() { setCollapsed(false); }

  function applyModeLocal(m) {
    view.mode = m;
    S.settings.mode = m;
    document.body.dataset.shape = m;
    $$('#modeCards .mode-card').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  }

  function chooseMode(m) {
    applyModeLocal(m);
    persist();
    if (api) api.setMode(m, { instant: prefersReducedMotion() }).catch(() => {});
  }

  /* ---------------- 收起态拖拽（原生 drag-region 会吞掉 click） ---------------- */
  function bindDrag(el) {
    let down = false;
    let moved = 0;
    let sx = 0;
    let sy = 0;
    let pendingPt = null;
    let moveRaf = 0;

    // 高频 pointermove 合并到一帧一次：窗口位置只跟最新坐标，避免 IPC 排队
    function flushMove() {
      moveRaf = 0;
      if (!pendingPt) return;
      const pt = pendingPt;
      pendingPt = null;
      if (api) api.dragMove(pt);
    }
    function queueMove(x, y) {
      pendingPt = { x, y };
      if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
    }
    function flushNow() {
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      flushMove();
    }

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      down = true;
      moved = 0;
      sx = e.screenX;
      sy = e.screenY;
      pendingPt = null;
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      document.body.classList.add('dragging');
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (api) api.dragStart({ x: e.screenX, y: e.screenY });
      e.preventDefault();
    });

    el.addEventListener('pointermove', (e) => {
      if (!down) return;
      moved = Math.max(moved, Math.abs(e.screenX - sx) + Math.abs(e.screenY - sy));
      if (moved > 3) queueMove(e.screenX, e.screenY);
    });

    function end() {
      if (!down) return;
      down = false;
      document.body.classList.remove('dragging');
      flushNow();
      if (api) api.dragEnd();
      if (moved < 5) expand();
    }

    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', () => {
      if (!down) return;
      down = false;
      document.body.classList.remove('dragging');
      flushNow();
      if (api) api.dragEnd();
    });
  }

  function setRailSide(side) {
    document.body.dataset.rail = side === 'left' ? 'left' : 'right';
  }

  function bindRail() {
    const rail = $('#rail');
    let down = false;
    let moved = 0;
    let dragging = false;
    let peeked = false;
    let sx = 0;
    let sy = 0;
    let pendingPt = null;
    let moveRaf = 0;

    function flushMove() {
      moveRaf = 0;
      if (!pendingPt) return;
      const pt = pendingPt;
      pendingPt = null;
      if (api) api.railDrag(pt);
    }
    function queueMove(x, y) {
      pendingPt = { x, y };
      if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
    }
    function flushNow() {
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      flushMove();
    }

    rail.addEventListener('pointerenter', () => {
      if (!view.collapsed || view.mode !== 'rail' || dragging) return;
      peeked = true;
      document.body.classList.add('peeking');
      if (api) api.peek(true);
    });
    rail.addEventListener('pointerleave', () => {
      if (dragging) return;
      if (!peeked) return;
      peeked = false;
      document.body.classList.remove('peeking');
      if (api) api.peek(false);
    });
    // pointerleave 丢失时主进程会主动缩回并通知；这里只清 UI 状态，不再发 peek(false)
    if (api && api.onPeekEnd) {
      api.onPeekEnd(() => {
        if (dragging) return;
        peeked = false;
        document.body.classList.remove('peeking');
      });
    }

    rail.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      down = true;
      moved = 0;
      dragging = false;
      sx = e.screenX;
      sy = e.screenY;
      pendingPt = null;
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      try { rail.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      e.preventDefault();
    });

    rail.addEventListener('pointermove', (e) => {
      if (!down) return;
      moved = Math.max(moved, Math.abs(e.screenX - sx) + Math.abs(e.screenY - sy));
      if (!dragging && moved > 4) {
        // 真正拖动：先取消探头宽度，再沿屏幕边缘跟手
        dragging = true;
        peeked = false;
        document.body.classList.remove('peeking');
        document.body.classList.add('rail-dragging');
        if (api) api.peek(false);
      }
      if (dragging) queueMove(e.screenX, e.screenY);
    });

    function end() {
      if (!down) return;
      down = false;
      const wasDragging = dragging;
      dragging = false;
      document.body.classList.remove('rail-dragging');
      if (wasDragging) flushNow();
      if (wasDragging && api) api.railDragEnd();
      if (!wasDragging && moved < 5) expand();
    }

    rail.addEventListener('pointerup', end);
    rail.addEventListener('pointercancel', () => {
      if (!down) return;
      down = false;
      const wasDragging = dragging;
      dragging = false;
      document.body.classList.remove('rail-dragging');
      if (wasDragging) flushNow();
      if (wasDragging && api) api.railDragEnd();
    });
  }

  /* ---------------- 面板 ---------------- */
  // #duePop 是本地气泡，不是模态面板：打开时它必须保持可交互，不能跟着 sheet 一起 inert
  const SHEET_BACKDROP = ['#panel', '#pill', '#orb', '#rail'];
  let sheetReturnFocus = null;

  /* 没有 sheet 打开时，sheet 必须彻底退场：inert 挡住 Tab 与指针，aria-hidden 让读屏跳过；
     sheet 打开时反过来把主界面设为 inert，焦点才真正留在面板里。 */
  function applySheetState() {
    const open = $('.sheet.open');
    $$('.sheet').forEach((s) => {
      const active = s === open;
      s.toggleAttribute('inert', !active);
      if (active) s.removeAttribute('aria-hidden');
      else s.setAttribute('aria-hidden', 'true');
    });
    SHEET_BACKDROP.forEach((sel) => {
      const el = $(sel);
      if (el) el.toggleAttribute('inert', !!open);
    });
    const settingsBtn = $('#btnOpenSettings');
    const archBtn = $('#openArch');
    const overdueBtn = $('#openOverdue');
    if (settingsBtn) settingsBtn.setAttribute('aria-expanded', String(!!open && open.id === 'settings'));
    if (archBtn) archBtn.setAttribute('aria-expanded', String(!!open && open.id === 'arch'));
    if (overdueBtn) overdueBtn.setAttribute('aria-expanded', String(!!open && open.id === 'overdue'));
  }

  function openSheet(sel, opener) {
    const el = $(sel);
    if (!el) return;
    const active = document.activeElement;
    const returnTo = opener || (active && active !== document.body && !active.closest('.sheet') ? active : null);
    closeSheets({ silent: true });
    sheetReturnFocus = returnTo;
    el.classList.add('open', 'animating');
    applySheetState();
    if (sel === '#arch') renderArch();
    if (sel === '#overdue') renderOverdue();
    clearTimeout(el._animTimer);
    el._animTimer = setTimeout(() => el.classList.remove('animating'), 380);
    // 打开后把焦点送进面板：关闭时再还给触发它的按钮
    const focusTarget = el.querySelector('.sheet-head .back') || el;
    requestAnimationFrame(() => {
      try { focusTarget.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    });
  }
  function closeSheets(opts) {
    stopHotkeyRecording();
    stopArchRender();
    const open = $$('.sheet.open');
    if (!open.length) {
      applySheetState();
      return;
    }
    const active = document.activeElement;
    const focusInside = open.some((s) => s.contains(active));
    const closedId = open[0].id;
    open.forEach((s) => {
      s.classList.add('animating');
      clearTimeout(s._animTimer);
      s._animTimer = setTimeout(() => s.classList.remove('animating'), 380);
      s.classList.remove('open');
    });
    const returnTo = sheetReturnFocus;
    sheetReturnFocus = null;
    applySheetState();
    if (opts && opts.silent) return;
    if (focusInside) {
      const fallback = closedId === 'settings' ? $('#btnOpenSettings')
        : (closedId === 'overdue' ? $('#openOverdue') : $('#openArch'));
      const target = returnTo && returnTo.isConnected ? returnTo : fallback;
      if (target && !document.body.classList.contains('is-collapsed') && target.offsetParent !== null) {
        requestAnimationFrame(() => {
          try { target.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        });
      } else if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
    }
  }

  function syncComposer() {
    const input = $('#input');
    const btn = $('#btnAdd');
    if (!input || !btn) return;
    const has = input.value.trim().length > 0;
    btn.disabled = !has;
    const box = input.closest('.composer');
    if (box) box.classList.toggle('has-text', has);
  }

  function addTask() {
    const input = $('#input');
    let v = input.value.trim();
    if (!v) return;
    checkDayChange();     // 挂过夜、定时检查还没跑到：先把默认日期拉回今天
    let p = 0;
    if (/!!\s*$/.test(v)) {
      p = 1;
      v = v.replace(/!!\s*$/, '').trim();
    }
    if (!v) return;
    S.tasks.unshift(Tasks.toTask({ id: uid(), text: v, p, due: composerDue }));
    input.value = '';
    composerDue = todayStr();
    renderComposerDue();
    syncComposer();
    persist();
    render();
  }

  /* 勾选到归档之间有 600ms 的退场动画，这期间任务还在 S.tasks。
     登记在这里：render() 跳过这些行（重绘时不会变回未勾选），连点也只归档一次 */
  const finishing = new Set();

  function finish(id, row) {
    if (!booted || finishing.has(id)) return;
    const t = S.tasks.find((x) => x.id === id);
    if (!t) return;
    finishing.add(id);
    row.classList.add('done');           // 0ms：打勾
    setTimeout(() => {
      row.classList.add('vanish');       // 300ms：行塌缩
      setTimeout(() => {                 // 600ms：归档 + 重排
        // 这期间被删掉了（先勾后删）：删除时已经取消登记，这里就不归档
        if (!finishing.delete(id)) return;
        S.tasks = S.tasks.filter((x) => x.id !== id);
        S.archived.push(Tasks.toArchived(t));
        persist('finish');
        render();
      }, 300);
    }, 300);
  }

  /* 归档列表只在面板打开时渲染；归档多了以后按 50 条/帧分批，避免一次重排整屏。
     计数（已完成 N）仍每次 render 更新，和列表是否打开无关。 */
  const ARCH_CHUNK = 50;
  let archRenderToken = 0;
  let archRaf = 0;

  function stopArchRender() {
    archRenderToken++;
    if (archRaf) {
      cancelAnimationFrame(archRaf);
      archRaf = 0;
    }
  }

  function archRow(t) {
    const row = document.createElement('div');
    row.className = 'arch-row';
    const txt = document.createElement('s');
    txt.textContent = t.text;
    const btn = document.createElement('button');
    btn.textContent = '撤回';
    btn.addEventListener('click', () => {
      S.archived = S.archived.filter((x) => x.id !== t.id);
      S.tasks.unshift(Tasks.toTask(Object.assign({}, t, { due: Tasks.liftDue(t.due, todayStr()) })));
      persist();
      render();
      toast('已恢复到列表');
    });
    row.append(txt, btn);
    return row;
  }

  function renderArch() {
    const box = $('#archList');
    if (!box) return;
    stopArchRender();
    const token = archRenderToken;
    box.innerHTML = '';
    box.removeAttribute('aria-busy');
    if (!S.archived.length) {
      const el = document.createElement('div');
      el.style.cssText = 'font-size:11.5px;color:var(--ink-3);padding:18px 2px';
      el.textContent = '还没有归档内容';
      box.appendChild(el);
      return;
    }
    const items = S.archived.slice().reverse();
    let i = 0;
    const paint = () => {
      const frag = document.createDocumentFragment();
      const end = Math.min(i + ARCH_CHUNK, items.length);
      for (; i < end; i++) frag.appendChild(archRow(items[i]));
      box.appendChild(frag);
    };
    paint();   // 第一帧同步出前 50 条：打开面板立即可见，也能被键盘/测试直接点到
    if (i < items.length) {
      box.setAttribute('aria-busy', 'true');
      const more = () => {
        if (token !== archRenderToken) return;
        paint();
        if (i < items.length) archRaf = requestAnimationFrame(more);
        else {
          archRaf = 0;
          box.removeAttribute('aria-busy');
        }
      };
      archRaf = requestAnimationFrame(more);
    }
  }

  /* ---------------- 逾期清单 ---------------- */
  /* 逾期是从 due 派生的视图，不从 S.tasks 里搬走；行结构复用主列表，
     操作区给「今天 / 明天 / 选日期」，改完 due 就自然回到主清单 */
  function overdueRow(t) {
    const row = document.createElement('div');
    row.className = 'row overdue-row';

    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'check';
    check.title = '完成';
    check.setAttribute('aria-label', '完成：' + t.text);
    check.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
    check.addEventListener('click', (e) => { e.stopPropagation(); finish(t.id, row); });

    const body = document.createElement('div');
    body.className = 'row-body';
    fillRowBody(body, t);
    const days = document.createElement('div');
    days.className = 'overdue-days';
    days.textContent = `逾期 ${Dates.diffDays(t.due, todayStr())} 天`;
    body.appendChild(days);

    const actions = document.createElement('div');
    actions.className = 'overdue-actions';
    const todayBtn = document.createElement('button');
    todayBtn.type = 'button';
    todayBtn.textContent = '今天';
    todayBtn.addEventListener('click', () => reschedule(t, todayStr()));
    const tomorrowBtn = document.createElement('button');
    tomorrowBtn.type = 'button';
    tomorrowBtn.textContent = '明天';
    tomorrowBtn.addEventListener('click', () => reschedule(t, Dates.addDays(todayStr(), 1)));
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'overdue-pick';
    pickBtn.textContent = '选日期';
    pickBtn.setAttribute('aria-haspopup', 'dialog');
    pickBtn.setAttribute('aria-controls', 'duePop');
    pickBtn.setAttribute('aria-expanded', 'false');
    pickBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = $('#duePop');
      if (pop && !pop.hidden && dueTarget && dueTarget.id === t.id) closeDuePop();
      else openDuePop(pickBtn, { id: t.id });
    });
    actions.append(todayBtn, tomorrowBtn, pickBtn);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.title = '删除';
    del.setAttribute('aria-label', '删除：' + t.text);
    del.textContent = '×';
    del.addEventListener('click', (e) => { e.stopPropagation(); removeTask(t); });

    row.append(check, body, actions, del);
    return row;
  }

  function renderOverdue() {
    const box = $('#overdueList');
    if (!box) return;
    const items = Tasks.overdueTasks(S.tasks.filter((t) => !finishing.has(t.id)), todayStr());
    box.innerHTML = '';
    if (!items.length) {
      const el = document.createElement('div');
      el.className = 'overdue-empty';
      el.textContent = '没有逾期任务，保持住。';
      box.appendChild(el);
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((t) => frag.appendChild(overdueRow(t)));
    box.appendChild(frag);
  }

  /* ---------------- 删除撤销 ---------------- */
  /* 删除立即生效、不进归档，但留 5 秒可以撤销：提示条上的「撤销」或 Ctrl+Z。
     只记最后一次删除，连着删几条时撤销的是最后那条。 */
  const UNDO_MS = 5000;
  let undoDeleted = null;      // { task, index }
  let undoTimer = null;

  function removeTask(t) {
    const index = S.tasks.indexOf(t);
    if (index < 0) return;
    finishing.delete(t.id);    // 勾选动画还没走完就删了：取消这次归档
    S.tasks.splice(index, 1);
    persist();
    render();
    undoDeleted = { task: t, index };
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoDeleted = null; }, UNDO_MS);
    const brief = t.text.length > 14 ? t.text.slice(0, 14) + '…' : t.text;
    toast(`已删除「${brief}」`, UNDO_MS, { label: '撤销', fn: undoRemove });
  }

  function undoRemove() {
    const item = undoDeleted;
    undoDeleted = null;
    if (!item) return;
    clearTimeout(undoTimer);
    // 原位置还在就放回去；列表已经变短就放到末尾
    S.tasks.splice(Math.min(item.index, S.tasks.length), 0, item.task);
    hideToast();
    persist();
    render();
  }

  /* ---------------- 行内编辑 ---------------- */
  /* 双击任务文字进入编辑；回车 / 点别处保存，Esc 取消。
     结尾的 !! 与输入框是同一套语法：编辑框里带出来，删掉就是取消「重要」。 */
  let editState = null;      // { id, input, draft }：正在编辑的任务，重绘时据此恢复编辑框
  let rendering = false;     // 列表重建期间置位，见 startEdit 里的 blur 处理

  function startEdit(t, body, draft) {
    const input = document.createElement('input');
    input.className = 'row-edit';
    input.maxLength = 200;
    input.value = draft != null ? draft : t.text + (t.p ? ' !!' : '');
    body.textContent = '';
    body.appendChild(input);
    editState = { id: t.id, input, draft: () => input.value };
    input.focus();
    if (draft == null) input.select();

    let closed = false;      // 提交时重建这一行还会再触发一次 blur，close 只能走一遍
    const close = (save, restoreFocus) => {
      if (closed) return;
      // 重绘后同一任务换了个新编辑框，旧框迟到的 blur 不该动现在的编辑状态
      if (editState && editState.input !== input) return;
      closed = true;
      editState = null;
      let changed = false;
      if (save) {
        let v = input.value.trim();
        let p = 0;
        if (/!!\s*$/.test(v)) {
          p = 1;
          v = v.replace(/!!\s*$/, '').trim();
        }
        if (v && (v !== t.text || p !== (t.p ? 1 : 0))) {   // 清空文字视为放弃修改
          t.text = v;
          t.p = p;
          changed = true;
        }
      }
      // 只更新这一行，不重建列表：否则点向别处的那一下会被吞掉
      fillRowBody(body, t);
      if (restoreFocus) {
        const txt = body.querySelector('.row-text');
        if (txt) txt.focus({ preventScroll: true });
      }
      if (changed) {
        persist();
        document.body.classList.toggle('urgent', S.tasks.some((x) => x.p && !finishing.has(x.id)));
      }
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();     // 不触发全局快捷键（n 聚焦、Esc 收起）
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); close(true, true); }
      if (e.key === 'Escape') { e.preventDefault(); close(false, true); }
    });
    // 页面持有焦点时，重建列表会在摘掉编辑框之前先派发一次 blur。那不是用户点到别处：
    // 这时保留编辑状态，render() 随后会用新编辑框接上，草稿不丢
    input.addEventListener('blur', () => { if (!rendering) close(true, false); });
  }

  function fillRowBody(body, t) {
    body.textContent = '';
    const txt = document.createElement('div');
    txt.className = 'row-text';
    txt.tabIndex = 0;
    txt.setAttribute('role', 'button');
    txt.setAttribute('aria-label', '编辑任务：' + t.text);
    txt.title = '双击修改文字';
    txt.textContent = t.text;
    if (t.p) {
      const em = document.createElement('span');
      em.className = 'em';
      em.textContent = '重要';
      txt.appendChild(em);
    }
    txt.addEventListener('dblclick', (e) => { e.stopPropagation(); startEdit(t, body); });
    txt.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== 'F2') return;
      e.preventDefault();
      e.stopPropagation();
      startEdit(t, body);
    });
    body.append(txt);
  }

  function render() {
    rendering = true;
    try {
      renderNow();
    } finally {
      rendering = false;
    }
  }

  function renderNow() {
    // 列表重建会把锚点节点换掉；先关掉气泡，避免 dueAnchor 指向游离节点
    const openDue = $('#duePop');
    if (openDue && !openDue.hidden) closeDuePop({ restoreFocus: false });
    const today = todayStr();
    const pending = S.tasks.filter((t) => !finishing.has(t.id));
    const main = Tasks.mainTasks(pending, today);
    const overdue = Tasks.overdueTasks(pending, today);
    const todayPending = main.filter((t) => t.due === today);
    const doneToday = S.archived.filter((a) => a.due === today).length;
    const done = S.archived.length;
    const totalToday = todayPending.length + doneToday;
    const pct = totalToday ? Math.round((doneToday / totalToday) * 100) : 0;

    const list = $('#list');
    list.innerHTML = '';

    if (!main.length) {
      const el = document.createElement('div');
      el.className = 'empty';
      if (overdue.length) {
        el.innerHTML = `<span>!</span>还有 ${overdue.length} 条逾期<br>`;
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'empty-link';
        link.textContent = '去处理 →';
        link.addEventListener('click', () => openSheet('#overdue', link));
        el.appendChild(link);
      } else if (doneToday) {
        el.innerHTML = '<span>✓</span>今天的事都做完了<br>按 n 记一笔临时的事';
      } else {
        el.innerHTML = '<span>＋</span>还没有任务<br>在下面输入，回车添加';
      }
      list.appendChild(el);
    } else {
      main.forEach((t) => {
        const row = document.createElement('div');
        row.className = 'row';

        const check = document.createElement('button');
        check.type = 'button';
        check.className = 'check';
        check.title = '完成';
        check.setAttribute('aria-label', '完成：' + t.text);
        check.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
        check.addEventListener('click', (e) => { e.stopPropagation(); finish(t.id, row); });

        const body = document.createElement('div');
        body.className = 'row-body';
        fillRowBody(body, t);
        // 重绘时正在编辑的这一行保持编辑状态，草稿不丢
        if (editState && editState.id === t.id) startEdit(t, body, editState.draft());

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'del';
        del.title = '删除';
        del.setAttribute('aria-label', '删除：' + t.text);
        del.textContent = '×';
        del.addEventListener('click', (e) => { e.stopPropagation(); removeTask(t); });

        const due = document.createElement('button');
        due.type = 'button';
        due.className = 'due-chip ' + dueState(t.due);
        due.textContent = dueLabel(t.due);
        due.title = '截止 ' + Dates.cleanDue(t.due, today) + '（点击改期）';
        due.setAttribute('aria-haspopup', 'dialog');
        due.setAttribute('aria-controls', 'duePop');
        due.setAttribute('aria-expanded', 'false');
        due.addEventListener('click', (e) => {
          e.stopPropagation();
          const pop = $('#duePop');
          if (pop && !pop.hidden && dueTarget && dueTarget.id === t.id) closeDuePop();
          else openDuePop(due, { id: t.id });
        });

        row.append(check, body, due, del);
        list.appendChild(row);
      });
    }

    // 进度环只算今天：未来任务不拉低完成度，逾期也不混进来
    $('#bigArc').style.strokeDashoffset = String(100.5 - (100.5 * pct) / 100);
    $('#pillArc').style.strokeDashoffset = String(75.4 - (75.4 * pct) / 100);
    $('#orbArc').style.strokeDashoffset = String(157 - (157 * pct) / 100);
    $('#bigPct').textContent = pct + '%';
    $('#progressFill').style.width = (todayPending.length ? Math.max(pct, 4) : (totalToday ? 100 : 0)) + '%';

    // 日期：测试/截图用 ?today= 冻结时，标题也跟着冻结
    const d = new Date(today + 'T00:00:00');
    const dateTxt = `周${'日一二三四五六'[d.getDay()]} · ${d.getMonth() + 1}月${d.getDate()}日`;
    $('#hSub').textContent = dateTxt;

    // 三种收起态
    const n = todayPending.length;
    $('#pillNum').textContent = String(n);
    $('#pillMain').textContent = n
      ? `今天还有 ${n} 件事`
      : (doneToday ? '今天的事都完成了' : (overdue.length ? '今天没有到期任务' : '今天还没有任务'));
    $('#pillSub').textContent = `${dateTxt} · 已完成 ${doneToday}` + (overdue.length ? ` · 逾期 ${overdue.length}` : '');
    $('#orbN').textContent = String(n);
    $('#railN').textContent = String(n);

    // 归档条：逾期徽标只在有逾期时出现
    $('#archCount').textContent = `已完成 ${done}`;
    const badge = $('#openOverdue');
    const sep = $('#overdueSep');
    const num = $('#overdueNum');
    if (badge) badge.hidden = !overdue.length;
    if (sep) sep.hidden = !overdue.length;
    if (num) num.textContent = String(overdue.length);
    const sub = $('#overdueSub');
    if (sub) sub.textContent = `${overdue.length} 条`;
    document.body.classList.toggle('urgent', main.some((t) => t.p) || overdue.some((t) => t.p));

    // 面板没打开就不碰它的 DOM；打开时数据变了（勾选/改期/撤回/导入）再重排
    const archSheet = $('#arch');
    if (archSheet && archSheet.classList.contains('open')) renderArch();
    const overdueSheet = $('#overdue');
    if (overdueSheet && overdueSheet.classList.contains('open')) renderOverdue();
  }

  /* ---------------- 高光跟随 ---------------- */
  function bindPointerLight() {
    let lightRaf = 0;
    let lightPt = null;
    function paintLight() {
      lightRaf = 0;
      const pt = lightPt;
      lightPt = null;
      if (!pt) return;
      const body = document.body;
      if (body.classList.contains('is-collapsed') ||
          body.classList.contains('morphing') ||
          body.classList.contains('m2-anim')) return;
      const f = $('#floater');
      if (!f) return;
      const r = f.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      f.style.setProperty('--mx', ((pt.x - r.left) / r.width) * 100 + '%');
      f.style.setProperty('--my', ((pt.y - r.top) / r.height) * 100 + '%');
    }
    document.addEventListener('mousemove', (e) => {
      const body = document.body;
      if (body.classList.contains('is-collapsed') ||
          body.classList.contains('morphing') ||
          body.classList.contains('m2-anim')) return;
      lightPt = { x: e.clientX, y: e.clientY };
      if (!lightRaf) lightRaf = requestAnimationFrame(paintLight);
    });
  }

  /* ---------------- 全局热键录制 ---------------- */
  const hotkeyState = { recording: false, handler: null };

  function prettyAccel(accel) {
    return String(accel || '')
      .split('+')
      .map((s) => (s === 'Control' ? 'Ctrl' : s === 'Super' ? 'Win' : s))
      .join(' + ');
  }

  function renderHotkey() {
    const text = $('#hotkeyText');
    const hint = $('#hotkeyHint');
    if (!text) return;
    if (!hotkeyState.recording) text.textContent = prettyAccel(view.hotkey || S.settings.hotkey || 'Alt+Space');
    if (hint) {
      const bad = view.hotkeyOk === false;
      hint.hidden = !bad;
      if (bad) hint.textContent = '当前组合键注册失败（可能被系统或其它应用占用），已退回 Control + Alt + Space；请换一个组合。';
    }
  }

  function keyFromEvent(e) {
    const code = e.code || '';
    let m;
    if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
    if ((m = /^Digit([0-9])$/.exec(code))) return m[1];
    if ((m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code))) return code;
    const map = {
      Space: 'Space', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Delete',
      Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right'
    };
    return map[code] || '';
  }

  function stopHotkeyRecording() {
    if (!hotkeyState.recording) return;
    hotkeyState.recording = false;
    const btn = $('#btnHotkey');
    if (btn) btn.classList.remove('recording');
    if (hotkeyState.handler) window.removeEventListener('keydown', hotkeyState.handler, true);
    hotkeyState.handler = null;
    renderHotkey();
  }

  async function finishHotkeyRecording(accel) {
    stopHotkeyRecording();
    if (!api || !api.setHotkey) return;
    const r = await api.setHotkey(accel);
    if (r) {
      if (r.hotkey) { view.hotkey = r.hotkey; S.settings.hotkey = r.hotkey; }
      view.hotkeyOk = r.hotkeyOk !== false;
    }
    renderHotkey();
    if (r && r.ok) toast(`快捷键已改为 ${prettyAccel(r.hotkey)}`);
    else toast((r && r.error) || '设置快捷键失败');
  }

  function startHotkeyRecording() {
    if (hotkeyState.recording || !api) return;
    hotkeyState.recording = true;
    const btn = $('#btnHotkey');
    const text = $('#hotkeyText');
    if (btn) btn.classList.add('recording');
    if (text) text.textContent = '按下新的组合键…';
    hotkeyState.handler = (e) => {
      if (e.repeat) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        stopHotkeyRecording();
        toast('已取消');
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta'].indexOf(e.key) >= 0) return; // 还在按修饰键
      e.preventDefault();
      e.stopPropagation();
      const key = keyFromEvent(e);
      if (!key) { toast('这个键不支持，换字母 / 数字 / F1–F24'); return; }
      const mods = [];
      if (e.ctrlKey) mods.push('Control');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      if (e.metaKey) mods.push('Super');
      const isFn = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
      if (!mods.length && !isFn) { toast('至少加一个 Ctrl / Alt / Shift'); return; }
      finishHotkeyRecording(mods.concat(key).join('+'));
    };
    window.addEventListener('keydown', hotkeyState.handler, true);
  }

  /* ---------------- 导入 ---------------- */
  /* 导入是按 id 去重的合并，不覆盖现有清单；截止日期、创建时间原样带回。
     规则在 shared/tasks.js（有单测），这里只负责落到页面状态上。返回新增条数 */
  function applyImport(r) {
    const merged = Tasks.mergeImport(S.tasks, S.archived, r);
    S.tasks = merged.tasks;
    S.archived = merged.archived;
    if (merged.added) { persist(); render(); }
    return merged.added;
  }

  /* ---------------- 事件 ---------------- */
  function bind() {
    $('#btnCollapse').addEventListener('click', collapse);
    $('#btnHide').addEventListener('click', () => { if (api) api.hide(); });
    $('#btnOpenSettings').addEventListener('click', (e) => openSheet('#settings', e.currentTarget));
    $('#closeSettings').addEventListener('click', () => closeSheets());
    $('#openArch').addEventListener('click', (e) => openSheet('#arch', e.currentTarget));
    $('#closeArch').addEventListener('click', () => closeSheets());
    $('#openOverdue').addEventListener('click', (e) => openSheet('#overdue', e.currentTarget));
    $('#closeOverdue').addEventListener('click', () => closeSheets());

    $('#btnFocus').addEventListener('click', () => $('#input').focus());
    $('#input').addEventListener('input', syncComposer);
    $('#btnAdd').addEventListener('click', addTask);
    $('#btnDue').addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = $('#duePop');
      if (pop && !pop.hidden && dueTarget === 'composer') closeDuePop();
      else openDuePop(e.currentTarget, 'composer');
    });
    $('#duePop').addEventListener('click', (e) => {
      const quick = e.target.closest('button[data-offset]');
      if (!quick) return;
      e.preventDefault();
      applyDue(Dates.addDays(todayStr(), Number(quick.dataset.offset)));
    });
    $('#dueInput').addEventListener('change', () => applyDue($('#dueInput').value));
    document.addEventListener('pointerdown', (e) => {
      const pop = $('#duePop');
      if (!pop || pop.hidden) return;
      if (pop.contains(e.target) || e.target.closest('#btnDue') ||
          e.target.closest('.due-chip') || e.target.closest('.overdue-pick')) return;
      closeDuePop();
    }, true);
    $('#input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addTask(); }
      if (e.key === 'Escape') { e.currentTarget.blur(); }
    });
    syncComposer();

    // 收起形态
    $$('#modeCards .mode-card').forEach((card) => {
      card.addEventListener('click', () => chooseMode(card.dataset.mode));
    });

    // 外观：点了立即生效；system 继续监听系统深浅变化。方向键按 radiogroup 习惯切换。
    const appCards = $$('#appearanceCards .appearance-card');
    appCards.forEach((card, i) => {
      card.addEventListener('click', () => {
        applyAppearance(card.dataset.appearance);
        persist();
      });
      card.addEventListener('keydown', (e) => {
        let next = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = appCards[(i + 1) % appCards.length];
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = appCards[(i - 1 + appCards.length) % appCards.length];
        else if (e.key === 'Home') next = appCards[0];
        else if (e.key === 'End') next = appCards[appCards.length - 1];
        if (!next) return;
        e.preventDefault();
        next.focus();
        next.click();
      });
    });

    // 浓度：拖动只改视觉，松手才落盘
    const range = $('#glassRange');
    range.addEventListener('input', () => applyGlass(range.value));
    range.addEventListener('change', () => { applyGlass(range.value); persist(); });

    // 动效参数：时长 / 回弹，松手落盘，下一次展开收起生效
    const mExp = $('#motionExpandRange');
    if (mExp) {
      mExp.addEventListener('input', () => { $('#motionExpandVal').textContent = mExp.value + 'ms'; });
      mExp.addEventListener('change', () => {
        S.settings.motionExpand = Number(mExp.value);
        persist();
        toast('展开动效已更新');
      });
      const mCol = $('#motionCollapseRange');
      mCol.addEventListener('input', () => { $('#motionCollapseVal').textContent = mCol.value + 'ms'; });
      mCol.addEventListener('change', () => {
        S.settings.motionCollapse = Number(mCol.value);
        persist();
        toast('收起动效已更新');
      });
      const mBounce = $('#motionBounceRange');
      mBounce.addEventListener('input', () => { $('#motionBounceVal').textContent = Number(mBounce.value).toFixed(1) + '%'; });
      mBounce.addEventListener('change', () => {
        S.settings.motionBounce = Number(mBounce.value);
        persist();
        toast('回弹已更新');
      });
    }

    const resetMotion = $('#btnMotionReset');
    if (resetMotion) {
      resetMotion.addEventListener('click', () => {
        S.settings.motionExpand = 460;
        S.settings.motionCollapse = 300;
        S.settings.motionBounce = 0.8;
        reflectSettings();
        persist();
        toast('动效已恢复默认');
      });
    }

    // 窗口开关
    $$('.sw-track').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const k = btn.dataset.switch;
        // 开机自启要写系统登录项，成败由主进程返回，失败时开关保持原状
        if (k === 'autostart') {
          if (!api || !api.setAutostart) return;
          const next = !btn.classList.contains('on');
          const r = await api.setAutostart(next);
          if (!r || !r.ok) {
            toast((r && r.error) || '无法设置开机自启');
            return;
          }
          S.settings.autostart = !!r.autostart;
          btn.classList.toggle('on', !!r.autostart);
          btn.setAttribute('aria-checked', r.autostart ? 'true' : 'false');
          toast(r.autostart ? '已开启开机自启' : '已关闭开机自启');
          return;
        }
        const val = !S.settings[k];
        S.settings[k] = val;
        btn.classList.toggle('on', val);
        btn.setAttribute('aria-checked', val ? 'true' : 'false');
        persist();
        if (k === 'rememberPosition') toast(val ? '已开启位置记忆' : '已关闭位置记忆');
        if (k === 'notifyAllDone') toast(val ? '已开启全部完成提醒' : '已关闭全部完成提醒');
      });
    });

    // 全局热键：点一下进入录制，按组合键保存，Esc 取消
    const btnHotkey = $('#btnHotkey');
    if (btnHotkey) btnHotkey.addEventListener('click', startHotkeyRecording);

    // 导出 / 导入
    const btnExport = $('#btnExport');
    if (btnExport) {
      btnExport.addEventListener('click', async () => {
        if (!api || !api.exportList) return;
        const r = await api.exportList();
        if (r && r.ok) toast(`已导出 ${r.count} 条`);
        else if (r && !r.canceled) toast(r.error || '导出失败');
      });
    }
    const btnImport = $('#btnImport');
    if (btnImport) {
      btnImport.addEventListener('click', async () => {
        if (!api || !api.importList) return;
        const r = await api.importList();
        if (!r || !r.ok) {
          if (r && !r.canceled) toast(r.error || '导入失败');
          return;
        }
        const added = applyImport(r);
        if (!added) { toast('没有新增条目（清单里都已存在）'); return; }
        toast(`导入 ${added} 条`);
      });
    }

    // 键盘
    document.addEventListener('keydown', (e) => {
      const inField = /^(input|textarea)$/i.test(e.target.tagName || '');
      if (e.key === 'Escape') {
        const pop = $('#duePop');
        if (pop && !pop.hidden) { closeDuePop({ restoreFocus: true }); return; }
        if ($('.sheet.open')) { closeSheets(); return; }
        if (inField) { e.target.blur(); return; }
        collapse();
        return;
      }
      if (inField) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        undoRemove();
        return;
      }
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        if (view.collapsed) {
          expand();
          setTimeout(() => $('#input').focus(), 120);
        } else {
          $('#input').focus();
        }
      }
    });

    // 跨零点：对齐到整分，每分钟查一次；窗口重新可见或聚焦时也查（休眠唤醒、从托盘唤出）
    function tickMinute() {
      checkDayChange();
      setTimeout(tickMinute, (60 - new Date().getSeconds()) * 1000 + 5);
    }
    tickMinute();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDayChange(); });
    window.addEventListener('focus', checkDayChange);

    bindDrag($('#pill'));
    bindDrag($('#orb'));
    bindRail();
    bindPointerLight();
    applySheetState();
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    buildSwatches();
    bind();
    applyAppearance(S.settings.appearance);

    if (!api) {
      toast('preload 未加载：窗口能力不可用');
      render();
      return;
    }
    syncReducedMotion();

    try {
      const data = await api.load();
      S.tasks = Array.isArray(data.tasks) ? data.tasks : [];
      S.archived = Array.isArray(data.archived) ? data.archived : [];
      S.settings = Object.assign({}, DEFAULTS, data.settings || {});
      view = Object.assign(view, data.view || {});

      document.body.dataset.shape = view.mode || 'pill';
      setRailSide(view.railSide);
      document.body.classList.toggle('is-collapsed', !!view.collapsed);

      applyTheme(S.settings.theme);
      applyAppearance(S.settings.appearance);
      applyGlass(S.settings.glass);
      reflectSettings();
      renderComposerDue();
      $('#storePath').textContent = view.storeFile || '%APPDATA%\\StickyTodo\\tasks.json';
      // 版本号由主进程从 package.json 读来：页脚与设置页标题各显示一份
      if (view.version) {
        $('#verFooter').textContent = 'STICKY · v' + view.version;
        $('#verSheet').textContent = 'v' + view.version;
      }
      render();
      booted = true;
      if (data.notice) showNotice(data.notice);
      else if (data.recovered) toast('界面刚才出错了，已自动恢复');
    } catch (err) {
      console.error(err);
      toast('数据读取失败，已用空白列表启动');
      render();
      booted = true;
    }

    api.onState((st) => {
      if (!st) return;
      const wasCollapsed = view.collapsed;
      const wasMode = view.mode;
      const wasRail = view.railSide;
      view = Object.assign(view, st);
      if (view.mode) S.settings.mode = view.mode;
      document.body.dataset.shape = view.mode || 'pill';
      setRailSide(view.railSide);
      document.body.classList.toggle('is-collapsed', !!view.collapsed);
      if (view.collapsed !== wasCollapsed) {
        if (view.collapsed) { closeSheets({ silent: true }); hideToast(); }
        if (!view.collapsed) document.body.classList.remove('peeking');
      }
      reflectSettings();
      applyGlass(S.settings.glass);
      if (document.body.classList.contains('morphing')) pendingRender = true;
      // 只是窗口形态/停靠边变了：列表数据没动，别重建整棵 DOM
      else if (view.collapsed === wasCollapsed && view.mode === wasMode && view.railSide === wasRail) render();
    });

    api.onOpenSettings(() => {
      if (view.collapsed) expand();
      setTimeout(() => openSheet('#settings'), 140);
    });

    // 托盘选收起形态：主进程不直接动窗口，交给渲染层按 MOTION2 收起，窗口和内容一起到位。
    // 窗口隐藏 / 渲染层未就绪时主进程会走瞬时回退，不会发这条命令。
    if (api.onTrayShape) {
      api.onTrayShape((p) => {
        if (!p || !p.mode) return;
        applyModeLocal(p.mode);
        if (!view.collapsed) setCollapsed(true);
        else api.setMode(p.mode, { instant: prefersReducedMotion() }).catch(() => {});
      });
    }

    if (api.onRailSide) api.onRailSide((side) => setRailSide(side));
    if (api.onWriteState) api.onWriteState(onWriteState);
  }

  boot();
})();
