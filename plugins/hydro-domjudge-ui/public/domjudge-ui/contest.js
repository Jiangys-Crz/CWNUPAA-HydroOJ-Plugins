(() => {
    'use strict';
    document.body.classList.add('dj-enhanced');
    const dialog = document.querySelector('#dj-dialog');
    const mobile = document.querySelector('.dj-nav-toggle');
    const navigation = document.querySelector('#dj-navigation');
    function expandNav(expanded) {
        navigation.dataset.expanded = String(expanded);
        mobile.setAttribute('aria-expanded', String(expanded));
    }
    mobile.addEventListener('click', () => expandNav(navigation.dataset.expanded !== 'true'));
    const openMenus = '.dj-brand-menu[open], .dj-board-filter[open]';
    document.addEventListener('click', (event) => {
        for (const menu of document.querySelectorAll(openMenus)) {
            if (!menu.contains(event.target)) menu.open = false;
        }
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        for (const menu of document.querySelectorAll(openMenus)) {
            menu.open = false;
            menu.querySelector('summary').focus();
        }
    });

    const clock = document.querySelector('.dj-clock');
    const timer = clock.querySelector('[role=timer]');
    const progress = clock.querySelector('.dj-progress');
    const start = Number(clock.dataset.start);
    const end = Number(clock.dataset.end);
    const initial = Number(clock.dataset.now);
    const loadedAt = performance.now();
    function tick() {
        const now = initial + performance.now() - loadedAt;
        const before = now < start;
        const left = Math.ceil(Math.max(0, (before ? start : end) - now) / 1000);
        const hms = [Math.floor(left / 3600), Math.floor(left / 60) % 60, left % 60]
            .map((n) => String(n).padStart(2, '0')).join(':');
        timer.textContent = now >= end ? 'contest over' : hms;
        clock.title = now >= end ? 'contest over' : before ? 'starts in' : 'time left';
        if (progress) {
            const percent = Math.max(0, Math.min(100, 100 * (now - start) / Math.max(1, end - start)));
            progress.firstElementChild.style.width = percent + '%';
            progress.setAttribute('aria-valuenow', String(Math.floor(percent)));
        }
        if ((initial < start && !before) || (initial < end && now >= end)) {
            if (!document.querySelector('[data-upload-form], .dj-inline-dialog[open]') && !dialog.open) location.reload();
        }
    }
    tick();
    setInterval(tick, 1000);

    async function fetchDocument(url) {
        const res = await fetch(url, { headers: { Accept: 'text/html' }, cache: 'no-store' });
        if (!res.ok) throw new Error('Page unavailable');
        return new DOMParser().parseFromString(await res.text(), 'text/html');
    }

    async function fetchForm(url) {
        const page = await fetchDocument(url);
        const form = page.querySelector('[data-upload-form]');
        if (!form) throw new Error('Form unavailable');
        return form;
    }

    function inferLanguage(form) {
        const file = form.elements.file.files[0];
        if (!file || form.dataset.manualLanguage) return;
        const ext = file.name.split('.').pop().toLowerCase();
        const select = form.elements.lang;
        const matches = (o) => o.dataset.extensions?.split(' ').includes(ext);
        if (!matches(select.selectedOptions[0])) {
            const first = Array.from(select.options).find(matches);
            if (first) select.value = first.value;
        }
    }

    async function changeProblem(form) {
        const picker = form.querySelector('[data-problem]');
        const url = picker.value;
        const button = form.querySelector('[type=submit]');
        const error = form.querySelector('[role=alert]');
        // Selecting A, B, A in quick succession can leave three GETs in flight.
        const update = String(Number(form.dataset.update || 0) + 1);
        form.dataset.update = update;
        form.dataset.loading = 'true';
        button.disabled = true;
        error.hidden = true;
        try {
            const next = await fetchForm(url);
            if (form.dataset.update !== update) return;
            const lang = form.elements.lang;
            const previous = lang.value;
            lang.replaceChildren(...Array.from(next.elements.lang.options, (o) => document.importNode(o, true)));
            if (previous && Array.from(lang.options).some((o) => o.value === previous)) lang.value = previous;
            else delete form.dataset.manualLanguage;
            form.action = next.getAttribute('action');
            form.dataset.current = url;
            inferLanguage(form);
        } catch {
            if (form.dataset.update !== update) return;
            picker.value = form.dataset.current;
            error.textContent = 'Could not load that problem. Your previous selection and source are still here.';
            error.hidden = false;
        } finally {
            if (form.dataset.update === update) {
                delete form.dataset.loading;
                button.disabled = form.elements.lang.options.length < 2;
            }
        }
    }

    function prepareForm(form, inferProblem) {
        const picker = form.querySelector('[data-problem]');
        const file = form.elements.file;
        const source = form.elements.code;
        const paste = form.querySelector('[data-toggle-paste]');
        picker.disabled = false;
        form.dataset.current = picker.value;
        if (inferProblem && picker.options.length > 1) {
            const placeholder = new Option('Select a problem', '');
            placeholder.disabled = true;
            picker.prepend(placeholder);
            picker.value = '';
        }
        const useEditor = (active) => {
            form.querySelector('[data-file-field]').hidden = active;
            form.querySelector('[data-code-field]').hidden = !active;
            file.disabled = active;
            file.required = !active;
            source.disabled = !active;
            source.required = active;
            paste.setAttribute('aria-expanded', String(active));
            paste.textContent = active ? 'Upload file' : 'Paste code';
        };
        useEditor(false);
        paste.hidden = !picker.value;
        paste.addEventListener('click', () => {
            useEditor(source.disabled);
            (source.disabled ? file : source).focus();
        });
        form.elements.lang.addEventListener('change', () => { form.dataset.manualLanguage = 'true'; });
        picker.addEventListener('change', () => {
            inferProblem = false;
            paste.hidden = !picker.value;
            changeProblem(form);
        });
        file.addEventListener('change', () => {
            const stem = file.files[0]?.name.replace(/\.[^.]+$/, '').toUpperCase();
            const candidate = inferProblem && Array.from(picker.options).find((o) => o.dataset.letter === stem);
            if (candidate && picker.value !== candidate.value) {
                picker.value = candidate.value;
                paste.hidden = false;
                if (candidate.value !== form.dataset.current || form.dataset.loading) changeProblem(form);
                else inferLanguage(form);
            } else inferLanguage(form);
        });
        form.addEventListener('submit', (event) => {
            if (form.dataset.loading || form.dataset.sending) event.preventDefault();
            else {
                form.dataset.sending = 'true';
                form.querySelector('[type=submit]').disabled = true;
            }
        });
    }

    document.querySelectorAll('[data-upload-form]').forEach((form) => prepareForm(form, false));
    let openRequest = 0;
    const body = dialog.querySelector('[data-dialog-body]');
    const title = dialog.querySelector('#dj-dialog-title');
    const previewHost = document.querySelector('[data-preview-host]');
    const previewFrame = previewHost?.querySelector('iframe');
    let previewTrigger;
    if (previewHost && dialog.showModal) previewHost.hidden = true;
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        openRequest++;
        if (previewTrigger) {
            previewFrame.removeAttribute('src');
            previewHost.append(previewFrame);
            previewTrigger.focus({ preventScroll: true });
            previewTrigger = null;
        }
        body.replaceChildren();
    });
    dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    document.addEventListener('click', async (event) => {
        if (event.target.closest('[data-close]') && dialog.open) {
            dialog.close();
            return;
        }
        if (!dialog.showModal || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const summary = event.target.closest('.dj-inline-dialog > summary');
        if (summary) {
            event.preventDefault();
            openRequest++;
            const details = summary.parentElement;
            title.textContent = details.dataset.dialogTitle;
            body.replaceChildren(details.querySelector('[data-panel-content]').cloneNode(true));
            dialog.showModal();
            const row = details.closest('[data-read-key]');
            if (row) {
                try { localStorage.setItem(row.dataset.readKey, row.dataset.version); } catch { /* Storage is optional. */ }
                row.classList.remove('dj-unread');
            }
            return;
        }
        const link = event.target.closest('a[data-upload-link], a[data-runs-link], a[data-preview]');
        if (!link) return;
        event.preventDefault();
        const request = ++openRequest;
        if (link.hasAttribute('data-preview')) {
            previewTrigger = link;
            previewFrame.title = title.textContent = link.dataset.preview;
            body.replaceChildren(previewFrame);
            previewFrame.src = link.href;
            dialog.showModal();
            return;
        }
        expandNav(false);
        const history = link.hasAttribute('data-runs-link');
        title.textContent = history ? link.dataset.runsLink : 'Submit Solution';
        const loading = document.createElement('p');
        loading.className = 'dj-dialog-message';
        loading.textContent = history ? 'Loading submissions…' : 'Loading submission form…';
        body.replaceChildren(loading);
        dialog.showModal();
        try {
            if (history) {
                const url = new URL(link.href);
                url.searchParams.set('partial', '1');
                const table = (await fetchDocument(url)).querySelector('[data-run-history]');
                if (!table) throw new Error('History unavailable');
                if (dialog.open && openRequest === request) body.replaceChildren(document.importNode(table, true));
                return;
            }
            const form = document.importNode(await fetchForm(link.href), true);
            if (!dialog.open || openRequest !== request) return;
            body.replaceChildren(form);
            prepareForm(form, link.dataset.uploadLink === 'any');
            form.elements.file.focus();
        } catch {
            if (!dialog.open || openRequest !== request) return;
            const fallback = document.createElement('a');
            fallback.className = 'dj-dialog-message dj-editor-link';
            fallback.href = link.href;
            fallback.textContent = history ? 'Open submission history' : 'Open submission page';
            body.replaceChildren(fallback);
        }
    });

    const localTime = {
        clock: new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' }),
        full: new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'long' }),
    };
    let boardObserver;
    function prepareRegion(root) {
        for (const logo of root.querySelectorAll('.dj-school-logo')) {
            const hide = () => { logo.hidden = true; };
            logo.addEventListener('error', hide, { once: true });
            if (logo.complete && !logo.naturalWidth) hide();
        }
        for (const time of root.querySelectorAll('[data-local-time]')) {
            time.textContent = localTime[time.dataset.localTime].format(new Date(time.dateTime));
        }
        for (const row of root.querySelectorAll('[data-read-key]')) {
            try { row.classList.toggle('dj-unread', localStorage.getItem(row.dataset.readKey) !== row.dataset.version); } catch { /* Storage is optional. */ }
        }
        boardObserver?.disconnect();
        const viewport = root.querySelector('.dj-board-viewport');
        if (!viewport) return;
        const table = viewport.querySelector('.dj-board-table');
        boardObserver = new ResizeObserver(() => {
            const overflow = table.offsetWidth > viewport.clientWidth;
            viewport.dataset.overflow = String(overflow);
            if (overflow) viewport.tabIndex = 0;
            else viewport.removeAttribute('tabindex');
        });
        boardObserver.observe(viewport);
        boardObserver.observe(table);
    }
    prepareRegion(document);

    const pendingVerdict = '.dj-result-pending[data-verdict-rid]';
    let recordSocket;
    let refreshTimer;
    let refreshing = false;
    let refreshAgain = false;

    function watchRecords(region) {
        const pending = Array.from(region.querySelectorAll(pendingVerdict), (node) => node.dataset.verdictRid);
        if (!pending.length || !region.dataset.recordFeed) {
            const previous = recordSocket;
            recordSocket = null;
            previous?.close();
            return;
        }
        if (recordSocket || !window.WebSocket) return;
        try {
            const url = new URL(region.dataset.recordFeed, location.href);
            url.protocol = url.protocol.replace(/^http/, 'ws');
            const socket = new WebSocket(url);
            recordSocket = socket;
            const detailId = url.searchParams.get('rid');
            const inProgress = new Set(region.dataset.pendingStatuses.split(',').map(Number));
            // The list socket needs a snapshot to catch verdicts issued between the GET and the handshake.
            // The detail socket sends its current status on connection.
            if (!detailId) socket.onopen = () => socket.send(JSON.stringify({ rids: pending }));
            socket.onmessage = ({ data }) => {
                if (recordSocket !== socket) return;
                if (data === 'ping') { socket.send('pong'); return; }
                if (data === 'pong') return;
                const { rdoc, status } = JSON.parse(data);
                const code = rdoc?.status ?? status;
                const rid = detailId || rdoc?._id;
                if (typeof code !== 'number' || inProgress.has(code) || !rid) return;
                const badge = document.querySelector(`[data-verdict-rid="${CSS.escape(rid)}"]`);
                // Re-read the contest's projected HTML for the verdict, score and judge output.
                if (badge?.matches(pendingVerdict)) refresh();
            };
            socket.onclose = () => { if (recordSocket === socket) scheduleRefresh(); };
        } catch { /* The HTTP refresh also works when the browser cannot open the socket. */ }
    }

    function regionInUse(region) {
        return dialog.open || region.querySelector('details[open]') || region.contains(document.activeElement);
    }

    async function refresh() {
        const region = document.querySelector('[data-refresh]');
        if (!region) return;
        if (refreshing) { refreshAgain = true; return; }
        clearTimeout(refreshTimer);
        refreshing = true;
        try {
            if (!document.hidden && (region.querySelector(pendingVerdict) || !regionInUse(region))) {
                const page = await fetchDocument(location.href);
                const next = page.querySelector('[data-refresh]');
                if (next && !regionInUse(region)) {
                    const updated = document.importNode(next, true);
                    region.replaceWith(updated);
                    prepareRegion(updated);
                } else if (next) {
                    // Update results and score values inside their links without disturbing focus or a draft.
                    for (const badge of region.querySelectorAll(pendingVerdict)) {
                        const result = next.querySelector(`[data-verdict-rid="${CSS.escape(badge.dataset.verdictRid)}"]`);
                        if (result && !result.matches(pendingVerdict)) badge.replaceWith(document.importNode(result, true));
                    }
                    for (const value of region.querySelectorAll('[data-home-score]')) {
                        const score = next.querySelector(`[data-home-score="${CSS.escape(value.dataset.homeScore)}"]`);
                        if (score) value.replaceWith(document.importNode(score, true));
                    }
                }
            }
        } catch { /* Keep the last rendered result until the next refresh. */ }
        finally {
            refreshing = false;
            scheduleRefresh(refreshAgain);
            refreshAgain = false;
        }
    }
    function scheduleRefresh(immediate = false) {
        clearTimeout(refreshTimer);
        const region = document.querySelector('[data-refresh]');
        if (!region) return;
        watchRecords(region);
        let delay = Number(region.dataset.refresh);
        if (region.querySelector(pendingVerdict)) {
            delay = recordSocket && recordSocket.readyState === WebSocket.OPEN ? (delay || 12000) : 2000;
        }
        if (delay > 0 || immediate) refreshTimer = setTimeout(refresh, immediate ? 0 : delay);
    }
    scheduleRefresh();
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && document.querySelector(pendingVerdict)) refresh();
    });

    const bell = document.querySelector('[data-notifications]');
    if (!bell || !window.isSecureContext || !('Notification' in window)) return;
    const key = bell.dataset.key;
    const seenKey = key + ':last';
    let checking = false;
    function showBell() {
        const enabled = localStorage.getItem(key) === 'on' && Notification.permission === 'granted';
        bell.hidden = false;
        bell.disabled = Notification.permission === 'denied';
        bell.setAttribute('aria-pressed', String(enabled));
        bell.classList.toggle('dj-secondary', enabled);
        bell.classList.toggle('dj-notify', !enabled);
        bell.querySelector('use').setAttribute('href', enabled ? '#dj-icon-BellSlash' : '#dj-icon-Bell');
        bell.querySelector('span').textContent = bell.disabled ? 'Notifications blocked'
            : enabled ? 'Disable Notifications' : 'Enable Notifications';
    }
    async function checkJury() {
        if (checking || bell.getAttribute('aria-pressed') !== 'true') return;
        checking = true;
        try {
            const reply = await fetch(bell.dataset.feed, { headers: { Accept: 'application/json' }, cache: 'no-store' });
            if (!reply.ok) return;
            const { latest } = await reply.json();
            if (typeof latest !== 'string' || bell.getAttribute('aria-pressed') !== 'true') return;
            const seen = localStorage.getItem(seenKey);
            if (seen !== null && latest > seen) {
                const notice = new Notification('New clarification', { body: bell.dataset.contest, tag: key + ':' + latest });
                notice.onclick = () => { window.focus(); location.assign(bell.dataset.home); };
            }
            if (seen === null || latest > seen) localStorage.setItem(seenKey, latest);
        } catch { /* A closed session or unavailable notification service leaves the team page usable. */ }
        finally { checking = false; }
    }
    try {
        showBell();
        bell.addEventListener('click', async () => {
            if (bell.getAttribute('aria-pressed') === 'true') localStorage.removeItem(key);
            else if (await Notification.requestPermission() === 'granted') {
                localStorage.setItem(key, 'on');
                localStorage.removeItem(seenKey);
            }
            showBell();
            checkJury();
        });
        window.addEventListener('storage', (event) => { if (event.key === key) showBell(); });
        checkJury();
        setInterval(checkJury, 30000);
    } catch { bell.hidden = true; }
})();
