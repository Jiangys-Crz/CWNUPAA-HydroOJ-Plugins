(function () {
  'use strict';
  if (window.__contestCodeCheck) { window.__contestCodeCheck.bind(); return; }
  // One listener and one GET timer, including repeated PJAX script loads.
  // Only an explicit form submission creates a job; POSTs are never retried.
  var state = { timer: null, request: null, sequence: 0, busy: false, awaitingRefresh: false, root: null, url: window.location.href };
  window.__contestCodeCheck = state;
  function clearTimer() {
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = null;
  }
  function showError(message) {
    var box = document.querySelector('[data-cc-error]');
    if (box) { box.textContent = message || ''; box.hidden = !message; }
  }
  function syncControls() {
    var root = document.querySelector('[data-cc-controls]');
    if (!root) return;
    var active = !!root.dataset.activeId;
    var stopping = root.dataset.activeStatus === 'cancelling';
    var start = root.querySelector('[data-cc-start] button[type="submit"]');
    start.disabled = state.busy || state.awaitingRefresh || active;
    start.textContent = active ? '查重进行中' : (root.dataset.reportId ? '重新查重' : '开始查重');
    var cancel = root.querySelector('[data-cc-cancel]');
    cancel.hidden = !active;
    cancel.querySelector('[name="jobId"]').value = root.dataset.activeId || '';
    var stop = cancel.querySelector('button[type="submit"]');
    stop.disabled = state.busy || state.awaitingRefresh || stopping;
    stop.textContent = stopping ? '正在停止…' : '停止查重';
  }
  function schedule() {
    clearTimer();
    var root = document.querySelector('[data-cc-controls]');
    if (!root || state.busy || (!root.dataset.activeId && !state.awaitingRefresh)) return;
    state.timer = window.setTimeout(async function () {
      state.timer = null;
      if (!document.hidden) {
        try { await load(state.url, false, true); }
        catch (error) { if (error.name !== 'AbortError') showError('进度更新暂时失败，将自动重试。'); }
      }
      schedule();
    }, 2500);
  }
  async function load(url, changeUrl, preserveFilter) {
    if (state.request) state.request.abort();
    var controller = new AbortController();
    state.request = controller;
    var sequence = ++state.sequence;
    var root = document.querySelector('[data-cc-controls]');
    var timeout = window.setTimeout(function () { controller.abort(); }, 15000);
    try {
      var response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'text/html' }, signal: controller.signal });
      if (!response.ok) throw new Error('无法读取查重结果，请检查登录状态与权限。');
      var html = new DOMParser().parseFromString(await response.text(), 'text/html');
      var fresh = html.querySelector('[data-cc-controls]');
      if (!fresh) throw new Error('无法读取查重结果，请检查登录状态与权限。');
      if (sequence !== state.sequence || root !== document.querySelector('[data-cc-controls]')) return;
      ['activeId', 'activeStatus', 'reportId'].forEach(function (key) { root.dataset[key] = fresh.dataset[key]; });
      document.querySelectorAll('[data-cc-region]').forEach(function (region) {
        var next = html.querySelector('[data-cc-region="' + region.dataset.ccRegion + '"]');
        if (!next || region.__ccHtml === next.innerHTML) return;
        var open = region.querySelector('details[open]');
        var select = region.querySelector('[data-cc-filter] [name="pid"]');
        var choice = select && select.value;
        var scroll = region.querySelector('.cc-table-scroll');
        var left = scroll && scroll.scrollLeft;
        region.innerHTML = next.innerHTML;
        region.__ccHtml = next.innerHTML;
        if (open && region.querySelector('details')) region.querySelector('details').open = true;
        if (preserveFilter && select) region.querySelector('[data-cc-filter] [name="pid"]').value = choice;
        if (scroll && region.querySelector('.cc-table-scroll')) region.querySelector('.cc-table-scroll').scrollLeft = left;
      });
      state.url = new URL(url, window.location.href).href;
      if (changeUrl || state.awaitingRefresh) window.history.replaceState(null, '', state.url);
      state.awaitingRefresh = false;
      showError('');
      syncControls();
    } finally {
      window.clearTimeout(timeout);
      if (state.request === controller) state.request = null;
    }
  }
  async function submit(form) {
    if (state.busy || state.awaitingRefresh) return;
    var controls = document.querySelector('[data-cc-controls]');
    if (form.hasAttribute('data-cc-start') && controls.dataset.activeId) return;
    if (form.hasAttribute('data-cc-cancel') && (!controls.dataset.activeId || controls.dataset.activeStatus === 'cancelling')) return;
    state.busy = true;
    clearTimer();
    if (state.request) state.request.abort();
    state.sequence++;
    showError('');
    syncControls();
    form.querySelector('button[type="submit"]').textContent = form.hasAttribute('data-cc-start') ? '正在创建任务…' : '正在停止…';
    var controller = new AbortController();
    var timeout = window.setTimeout(function () { controller.abort(); }, 30000);
    try {
      // Recover a possibly accepted POST by reading its state, never re-posting.
      state.awaitingRefresh = true;
      var data = new URLSearchParams(new FormData(form));
      for (var entry of Array.from(data.entries())) if (!entry[1]) data.delete(entry[0]);
      var response = await fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, body: data, signal: controller.signal });
      var result = await response.json();
      if (!response.ok || result.error) {
        state.awaitingRefresh = false;
        throw new Error((result.error && (result.error.params && result.error.params[0] || result.error.message)) || '任务请求失败，请检查权限与服务器日志。');
      }
      var url = new URL(result.url || state.url, window.location.href);
      if (url.origin !== window.location.origin) throw new Error('任务请求已提交，请刷新查看状态。');
      state.url = url.href;
      await load(state.url, true, false);
    } catch (error) {
      if (state.awaitingRefresh) {
        var recovery = new URL(controls.querySelector('[data-cc-start]').action);
        if (form.hasAttribute('data-cc-cancel')) recovery.searchParams.set('jobId', form.querySelector('[name="jobId"]').value);
        state.url = recovery.href;
      }
      showError(state.awaitingRefresh ? '任务请求已发送，正在确认状态；请等待进度更新。' : error.message);
    } finally {
      window.clearTimeout(timeout);
      state.busy = false;
      syncControls();
      schedule();
    }
  }
  async function view(url) {
    if (state.busy || state.awaitingRefresh) return;
    clearTimer();
    try { await load(url, true, false); }
    catch (error) { if (error.name !== 'AbortError') showError(error.message); }
    finally { schedule(); }
  }
  state.bind = function () {
    var root = document.querySelector('[data-cc-controls]');
    if (state.root !== root) {
      clearTimer();
      if (state.request) state.request.abort();
      state.sequence++;
      state.root = root;
      state.url = window.location.href;
      document.querySelectorAll('[data-cc-region]').forEach(function (region) { region.__ccHtml = region.innerHTML; });
    }
    syncControls();
    schedule();
  };
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (form.matches('[data-cc-start], [data-cc-cancel]')) {
      event.preventDefault();
      void submit(form);
    } else if (form.matches('[data-cc-filter]')) {
      event.preventDefault();
      var url = new URL(form.action);
      new FormData(form).forEach(function (value, key) { if (value) url.searchParams.set(key, value); });
      void view(url.href);
    }
  });
  document.addEventListener('click', function (event) {
    var link = event.target.closest('[data-cc-view]');
    if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) {
      event.preventDefault();
      void view(link.href);
      return;
    }
    var button = event.target.closest('[data-cc-block]');
    if (!button) return;
    document.querySelectorAll('[data-cc-block]').forEach(function (node) { node.classList.remove('is-active'); });
    button.classList.add('is-active');
    document.querySelectorAll('[data-blocks]').forEach(function (row) {
      row.classList.toggle('cc-selected', row.dataset.blocks.split(',').includes(button.dataset.ccBlock));
    });
    ['first', 'second'].forEach(function (side) {
      var row = document.getElementById('cc-' + side + '-' + button.getAttribute('data-cc-' + side));
      var pane = document.querySelector('[data-cc-source="' + side + '"]');
      if (row && pane) pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - 24;
    });
  });
  document.addEventListener('vjContentNew', state.bind);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', state.bind);
  else state.bind();
})();
