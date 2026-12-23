(function () {
  'use strict';
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (c) { return ESC[c]; });
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function formatDateTime(value) {
    var d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return '-';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function formatRelative(value) {
    var d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return '';
    var days = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (days <= 0) return '今天';
    if (days === 1) return '昨天';
    if (days < 7) return days + ' 天前';
    return d.toLocaleDateString('zh-CN');
  }
  function initial(value) { return (Array.from(String(value || '?'))[0] || '?').toUpperCase(); }
  var SCOPES = { read: '读取基本信息', read_email: '读取邮箱', read_phone: '读取手机', write: '修改信息', admin: '管理权限' };
  function scopeLabels(scope) {
    return String(scope || '').split(' ').filter(Boolean).map(function (s) { return SCOPES[s] || s; });
  }
  /* Empty / error / logged-out block: icon + title + description + optional action. */
  function emptyState(icon, title, desc, action) {
    return '<div class="empty-state">' +
      '<div class="empty-state-icon">' + icon + '</div>' +
      '<div class="empty-state-title">' + escapeHtml(title) + '</div>' +
      '<div class="empty-state-desc">' + desc + '</div>' +
      (action ? '<div class="empty-state-action">' + action + '</div>' : '') + '</div>';
  }
  /* Named state blocks shared by apps.html and index.html. */
  var ICONS = {
    lock: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><rect x="10" y="21" width="28" height="18" rx="4"/><path d="M17 21v-5a7 7 0 0 1 14 0v5"/></svg>',
    apps: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M8 16h32v22a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4z"/><path d="M8 16l4-8h24l4 8"/><path d="M24 24v9"/></svg>',
    warn: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M24 9.5 42 39H6L24 9.5Z" stroke-linejoin="round"/><path d="M24 21v8" stroke-linecap="round"/><circle cx="24" cy="33.5" r="1.6" fill="currentColor" stroke="none"/></svg>'
  };
  function state(kind, title, desc, action) { return emptyState(ICONS[kind] || ICONS.warn, title, desc, action); }
  function loginPrompt(next) {
    return state('lock', '请先登录', '登录后查看已授权的第三方应用。',
      '<a class="btn btn-primary btn-sm" href="/login?redirect=' + encodeURIComponent(next || '/') + '">前往登录</a>');
  }
  function errorState(err, retry) {
    return state('warn', '加载失败', escapeHtml((err && err.message) || '请稍后重试'),
      retry ? '<button class="btn btn-secondary btn-sm" type="button" data-retry>重新加载</button>' : '');
  }
  /* One app card, shared by index.html and apps.html (escaping happens here). */
  function appCard(app, options) {
    var opts = options || {};
    var hue = Array.from(String(app.client_id || '')).reduce(function (a, c) { return a + c.charCodeAt(0); }, 0) % 360;
    var card = document.createElement('div');
    card.className = 'app-card';
    var logo = app.app_logo_url
      ? '<img src="' + escapeHtml(app.app_logo_url) + '" alt="">'
      : escapeHtml(initial(app.app_name));
    card.innerHTML =
      '<div class="app-logo" style="background:hsl(' + hue + ',60%,85%)">' + logo + '</div>' +
      '<div class="app-info">' +
      '<div class="app-name">' + escapeHtml(app.app_name) + '</div>' +
      '<div class="app-desc">' + escapeHtml(app.app_description || '无描述') + '</div>' +
      '<div class="app-id">' + escapeHtml(app.client_id) + '</div>' +
      '<div class="app-meta"><span>' + opts.timeLabel + ' ' + opts.formatDate(app.authorized_at) + '</span><span class="dot"></span>' +
      '<span>最近使用 ' + opts.formatDate(app.last_authorized_at) + '</span><span class="dot"></span>' +
      (app.client_status === 'revoked' ? '<span class="badge danger badge-dot">已吊销</span>' : '<span class="badge success badge-dot">有效</span>') +
      '</div>' +
      '<div class="app-meta">' + scopeLabels(app.scope).map(function (s) { return '<span class="meta-tag">' + escapeHtml(s) + '</span>'; }).join('') + '</div>' +
      '</div>' +
      (opts.revoke ? '<div class="app-actions"><button class="revoke-btn" type="button">' + escapeHtml(opts.revoke) + '</button></div>' : '');
    if (opts.revoke) card.querySelector('.revoke-btn').addEventListener('click', function (e) { opts.onRevoke(app, e.currentTarget); });
    return card;
  }
  function apiFetch(url, options) {
    var opts = Object.assign({ credentials: 'same-origin' }, options || {});
    if (opts.body && typeof opts.body === 'string' && !opts.headers) opts.headers = { 'Content-Type': 'application/json' };
    return fetch(url, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var err = new Error(data.message || '请求失败 (' + res.status + ')');
        err.status = res.status;
        throw err;
      });
    });
  }
  
  function toast(element, message, type, timer) {
    if (!element) return;
    element.textContent = message;
    element.classList.add('show');
    element.classList.toggle('error', type === 'error');
    clearTimeout(timer.h);
    timer.h = setTimeout(function () { element.classList.remove('show'); }, 3000);
  }
  
  function initTabs(root, options) {
    var opts = options || {}, dataKey = opts.dataKey || 'tab';
    var tabs = Array.prototype.slice.call(root.querySelectorAll('[data-' + dataKey + ']'));
    if (!tabs.length) return;
    root.setAttribute('role', opts.listRole || 'tablist');
    function activate(tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
      });
      if (opts.onChange) opts.onChange(tab.getAttribute('data-' + dataKey));
      if (focus) tab.focus();
    }
    tabs.forEach(function (tab) {
      tab.setAttribute('role', 'tab');
      tab.addEventListener('click', function () { activate(tab); });
      tab.addEventListener('keydown', function (e) {
        var i = tabs.indexOf(tab);
        var next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
        if (next < 0) return;
        e.preventDefault();
        activate(tabs[(next + tabs.length) % tabs.length], true);
      });
    });
    activate(tabs.find(function (t) { return t.classList.contains('active'); }) || tabs[0]);
  }
  function initPasswordToggles(root) {
    root.querySelectorAll('.toggle-password, .toggle-pw').forEach(function (btn) {
      var input = document.getElementById(btn.getAttribute('data-target'));
      if (!input) return;
      btn.setAttribute('aria-label', '显示密码');
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', function () {
        var hidden = input.type === 'password';
        input.type = hidden ? 'text' : 'password';
        btn.textContent = hidden ? '隐藏' : '显示';
        btn.setAttribute('aria-label', hidden ? '隐藏密码' : '显示密码');
        btn.setAttribute('aria-pressed', hidden ? 'true' : 'false');
      });
    });
  }
  function focusables(container) {
    return Array.prototype.slice.call(container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter(function (el) { return el.offsetWidth > 0 || el.offsetHeight > 0; });
  }
  function trapFocus(container, e) {
    var items = focusables(container);
    if (!items.length) return;
    var first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function openDialog(overlay, opener) {
    overlay.dataset.opener = opener && opener.id ? opener.id : '';
    overlay.classList.add('show');
    var panel = overlay.querySelector('[role="dialog"], [role="alertdialog"], .modal') || overlay;
    if (!panel.hasAttribute('role')) { panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); }
    var target = panel.querySelector('[autofocus], input:not([type=hidden]), button');
    if (target) setTimeout(function () { target.focus(); }, 0);
  }
  function closeDialog(overlay) {
    overlay.classList.remove('show');
    var opener = overlay.dataset.opener && document.getElementById(overlay.dataset.opener);
    if (opener) opener.focus();
  }
  function wireDialog(overlay, onClose) {
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); if (onClose) onClose(); }
      else if (e.key === 'Tab') trapFocus(overlay, e);
    });
  }
  window.AzUI = {
    escapeHtml: escapeHtml, formatDateTime: formatDateTime, formatRelative: formatRelative, initial: initial,
    scopeLabels: scopeLabels, emptyState: emptyState, state: state, loginPrompt: loginPrompt, errorState: errorState,
    appCard: appCard,
    apiFetch: apiFetch, toast: toast, initTabs: initTabs, initPasswordToggles: initPasswordToggles,
    openDialog: openDialog, closeDialog: closeDialog, wireDialog: wireDialog, trapFocus: trapFocus
  };
})();
