// 日期工具：主进程与渲染层共用（无依赖、CommonJS + window 双导出）
(function (root) {
  'use strict';

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function dateStr(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function todayStr(now) {
    return dateStr(now instanceof Date ? now : new Date());
  }

  function isValidDate(s) {
    if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
    const d = new Date(s + 'T00:00:00');
    return !isNaN(d.getTime()) && dateStr(d) === s;
  }

  // 非法/缺失日期回退到 fallback（null 表示允许为空）
  function cleanDue(value, fallback) {
    if (isValidDate(value)) return value;
    if (fallback === null) return null;
    return isValidDate(fallback) ? fallback : todayStr();
  }

  function addDays(s, n) {
    const d = new Date(s + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return dateStr(d);
  }

  // b - a，按自然日计算
  function diffDays(a, b) {
    const da = new Date(a + 'T00:00:00');
    const db = new Date(b + 'T00:00:00');
    return Math.round((db - da) / 86400000);
  }

  const api = { DATE_RE, pad2, dateStr, todayStr, isValidDate, cleanDue, addDays, diffDays };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TodoDates = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
