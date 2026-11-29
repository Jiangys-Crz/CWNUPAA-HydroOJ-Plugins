(function () {
  'use strict';
  if (window.__problemDuplicateCheck) { window.__problemDuplicateCheck.bind(); return; }
  var state = { timer: null, request: null, sequence: 0 };
  function bind() {
    if (state.timer) clearTimeout(state.timer);
    if (state.request) state.request.abort();
    state.timer = null;
    var root = document.querySelector('[data-pd-status]');
    var sequence = ++state.sequence;
    if (!root) return;
    async function poll() {
      if (sequence !== state.sequence || !root.isConnected) return;
      if (document.hidden) { state.timer = setTimeout(poll, 3000); return; }
      state.request = new AbortController();
      try {
        var response = await fetch(root.dataset.pdStatus, { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: state.request.signal });
        if (!response.ok) throw new Error('无法读取进度');
        var job = await response.json();
        if (sequence !== state.sequence || !root.isConnected) return;
        root.querySelector('[data-pd-error]').hidden = true;
        ['label', 'phase', 'total', 'checked', 'comparisons', 'resultCount', 'skipped'].forEach(function (key) {
          var field = root.querySelector('[data-pd-' + key + ']');
          if (field && field.textContent !== String(job[key])) field.textContent = String(job[key]);
        });
        if (!job.active) {
          root.querySelector('[data-pd-ready]').hidden = false;
          var start = document.querySelector('[data-pd-start] button');
          var cancel = document.querySelector('[data-pd-cancel]');
          if (start) { start.disabled = false; start.textContent = '重新检测'; }
          if (cancel) cancel.hidden = true;
          return;
        }
      } catch (error) {
        if (sequence !== state.sequence || error.name === 'AbortError') return;
        root.querySelector('[data-pd-error]').hidden = false;
      } finally { state.request = null; }
      if (sequence === state.sequence) state.timer = setTimeout(poll, 3000);
    }
    state.timer = setTimeout(poll, 1500);
  }
  state.bind = bind;
  window.__problemDuplicateCheck = state;
  document.addEventListener('submit', function (event) {
    var form = event.target.closest('[data-pd-decision]');
    if (!form) return;
    // No second confirmation dialog. Prevent double submissions while keeping
    // the clicked button's choice in the normal form POST.
    if (form.dataset.busy) { event.preventDefault(); return; }
    form.dataset.busy = '1';
  });
  document.addEventListener('pjax:complete', bind);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
}());
