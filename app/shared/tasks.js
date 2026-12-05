// 任务形状与导入合并：主进程与渲染层共用（无依赖，CommonJS + window 双导出）。
// 页面上要先于本文件加载 dates.js；Node 下直接 require('./dates')。
(function (root, factory) {
  const Dates = root.TodoDates || (typeof require === 'function' ? require('./dates') : null);
  const api = factory(Dates);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TodoTasks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Dates) {
  'use strict';

  /* 待办 / 归档的固定字段。主进程落盘前只认这些字段，缺的会被兜底：
     待办的 due 补成今天，归档的 due 置空。两边都从这两个函数造任务，字段不会再各写一套 */
  function toTask(raw) {
    raw = raw || {};
    return {
      id: raw.id,
      text: raw.text,
      p: raw.p ? 1 : 0,
      due: Dates.cleanDue(raw.due, Dates.todayStr()),
      at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : Date.now()
    };
  }

  function toArchived(raw) {
    raw = raw || {};
    return {
      id: raw.id,
      text: raw.text,
      p: raw.p ? 1 : 0,
      due: Dates.isValidDate(raw.due) ? raw.due : null,   // 归档保留原截止日，没有就留空
      doneAt: Number.isFinite(Number(raw.doneAt)) ? Number(raw.doneAt) : Date.now()
    };
  }

  /* 撤回到待办时用：原截止日已经过了就抬到今天，避免刚撤回就逾期（方案 §5）。
     today 可传入冻结日期（STICKY_TODAY），不在测试里偷偷用真实日期 */
  function liftDue(due, today) {
    const base = Dates.isValidDate(today) ? today : Dates.todayStr();
    const d = Dates.cleanDue(due, null);
    return d && d > base ? d : base;
  }

  /* 主清单：今天及以后，不含逾期。排序与 docs 一致：due 升序 → 重要降序 → 创建时间升序。
     逾期是派生视图，不从数组里搬走；这两个函数都返回新数组，不改动原清单 */
  function byMainOrder(a, b) {
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
    const pa = a.p ? 1 : 0;
    const pb = b.p ? 1 : 0;
    if (pa !== pb) return pb - pa;
    return (Number(a.at) || 0) - (Number(b.at) || 0);
  }

  function mainTasks(tasks, today) {
    const t = Dates.cleanDue(today, Dates.todayStr());
    return (Array.isArray(tasks) ? tasks : [])
      .filter((x) => x && Dates.isValidDate(x.due) && x.due >= t)
      .sort(byMainOrder);
  }

  function overdueTasks(tasks, today) {
    const t = Dates.cleanDue(today, Dates.todayStr());
    return (Array.isArray(tasks) ? tasks : [])
      .filter((x) => x && Dates.isValidDate(x.due) && x.due < t)
      .sort((a, b) => (a.due !== b.due ? (a.due < b.due ? -1 : 1) : (Number(a.at) || 0) - (Number(b.at) || 0)));
  }

  /* 导入合并：按 id 去重，不覆盖现有清单；文件里重复的 id 也只算第一条。
     截止日期、创建时间原样带回。返回新数组，不改动传进来的两个清单 */
  function mergeImport(tasks, archived, incoming) {
    const curTasks = Array.isArray(tasks) ? tasks : [];
    const curArchived = Array.isArray(archived) ? archived : [];
    const inTasks = (incoming && Array.isArray(incoming.tasks)) ? incoming.tasks : [];
    const inArchived = (incoming && Array.isArray(incoming.archived)) ? incoming.archived : [];
    const seen = new Set(curTasks.map((t) => t.id));
    const archSeen = new Set(curArchived.map((a) => a.id));
    const newTasks = [];
    const newArchived = [];
    for (const t of inTasks) {
      if (!t || !t.text || seen.has(t.id)) continue;
      seen.add(t.id);
      newTasks.push(toTask(t));
    }
    for (const a of inArchived) {
      if (!a || !a.text || archSeen.has(a.id)) continue;
      archSeen.add(a.id);
      newArchived.push(toArchived(a));
    }
    return {
      tasks: curTasks.concat(newTasks),
      archived: curArchived.concat(newArchived),
      added: newTasks.length + newArchived.length
    };
  }

  return { toTask, toArchived, liftDue, mainTasks, overdueTasks, mergeImport };
});
