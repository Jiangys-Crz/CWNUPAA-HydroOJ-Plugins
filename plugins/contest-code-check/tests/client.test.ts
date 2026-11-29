import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { previewData, previewEnvironment } from './fixtures';

const script = readFileSync(path.join(__dirname, '../public/contest-code-check.js'), 'utf8');
const render = (data: any) => previewEnvironment().render('contest_code_check.html', data);
const flush = async () => { for (let n = 0; n < 5; n++) await new Promise((resolve) => setImmediate(resolve)); };
function browser(data: any, fetch: Function) {
    const dom = new JSDOM(render(data), {
        url: `https://oj.test${data.codeCheckUrl}`, runScripts: 'outside-only', pretendToBeVisual: true,
    });
    const window: any = dom.window;
    const timers = new Map<number, { callback: Function, delay: number }>();
    let id = 0;
    window.setTimeout = (callback: Function, delay: number) => { timers.set(++id, { callback, delay }); return id; };
    window.clearTimeout = (timer: number) => timers.delete(timer);
    window.fetch = fetch;
    window.eval(script);
    window.__contestCodeCheck.bind();
    const submit = (selector: string) => window.document.querySelector(selector)
        .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    const poll = async () => {
        const entry = [...timers].find(([, value]) => value.delay === 2500);
        assert.ok(entry, 'active job should schedule a read-only progress check');
        timers.delete(entry[0]);
        await entry[1].callback();
        await flush();
    };
    return { dom, window, timers, submit, poll };
}
const htmlResponse = (data: any) => ({ ok: true, text: async () => render(data) });

test('one click creates one task; passive updates preserve controls and stop after completion', async () => {
    const initial: any = previewData();
    let live: any = { ...initial, job: { ...initial.job, _id: 'job2', status: 'running', phase: '分析第 1 批' } };
    live.activeJob = live.job;
    const posts: any[] = [];
    let resolvePost: Function;
    const b = browser(initial, async (url: string, options: any) => {
        if (options.method === 'POST') {
            posts.push({ url, data: new URLSearchParams(options.body.toString()) });
            return new Promise((resolve) => { resolvePost = resolve; });
        }
        return htmlResponse(live);
    });
    try {
        const root = b.window.document.querySelector('[data-cc-controls]');
        const method = root.querySelector('[name="minTokens"]'); method.value = '5';
        root.querySelector('[name="pid"]').value = '101';
        root.querySelector('[name="submissionScope"]').value = 'accepted';
        b.window.eval(script); // A second PJAX load must not register another listener.
        b.submit('[data-cc-start]'); b.submit('[data-cc-start]');
        assert.equal(posts.length, 1);
        assert.equal(posts[0].data.get('minTokens'), '5');
        assert.equal(posts[0].data.get('pid'), '101');
        assert.equal(posts[0].data.get('submissionScope'), 'accepted');
        resolvePost!({ ok: true, json: async () => ({ url: `${initial.codeCheckUrl}?jobId=job2` }) });
        await flush();
        assert.equal(b.window.document.querySelector('[data-cc-controls]'), root);
        assert.equal(root.querySelector('[name="minTokens"]'), method);
        const status = b.window.document.querySelector('.cc-job');
        method.value = '15';
        await b.poll();
        assert.equal(b.window.document.querySelector('.cc-job'), status, 'unchanged responses should not redraw content');
        assert.equal(method.value, '15');
        live = { ...live, activeJob: null, job: { ...live.job, status: 'complete', phase: '分析结束' } };
        await b.poll();
        assert.equal(posts.length, 1);
        assert.equal(method.value, '15');
        assert.equal(root.querySelector('[name="pid"]').value, '101');
        assert.equal(root.querySelector('[name="submissionScope"]').value, 'accepted');
        assert.equal(root.querySelector('[data-cc-start] button').disabled, false);
        assert.equal(root.querySelector('[data-cc-cancel]').hidden, true);
        assert.equal([...b.timers.values()].filter((timer) => timer.delay === 2500).length, 0);
    } finally { b.dom.window.close(); }
});

test('stop preserves next-run selections and restart sends those selections exactly once', async () => {
    let live: any = previewData(); live.job.status = 'running'; live.activeJob = live.job;
    const posts: any[] = [];
    const b = browser(live, async (url: string, options: any) => {
        if (options.method === 'POST') {
            posts.push({ url, data: new URLSearchParams(options.body.toString()) });
            live = { ...live, job: { ...live.job, status: url.endsWith('/cancel') ? 'cancelling' : 'queued' } };
            live.activeJob = live.job;
            return { ok: true, json: async () => ({ url: `${live.codeCheckUrl}?jobId=job1` }) };
        }
        return htmlResponse(live);
    });
    try {
        const root = b.window.document.querySelector('[data-cc-controls]');
        root.querySelector('[name="minTokens"]').value = '15';
        root.querySelector('[name="pid"]').value = '102';
        root.querySelector('[name="submissionScope"]').value = 'accepted';
        b.submit('[data-cc-cancel]'); await flush();
        assert.equal(posts.length, 1);
        assert.equal(posts[0].data.get('jobId'), 'job1');
        assert.equal(root.querySelector('[data-cc-start] button').disabled, true);
        live = { ...live, activeJob: null, job: { ...live.job, status: 'cancelled', phase: '已停止查重' } };
        await b.poll();
        assert.match(b.window.document.querySelector('[data-cc-region="status"]').textContent, /已停止/);
        assert.equal(root.querySelector('[data-cc-start] button').disabled, false);
        b.submit('[data-cc-start]'); await flush();
        assert.equal(posts.length, 2);
        assert.equal(posts[1].data.get('minTokens'), '15');
        assert.equal(posts[1].data.get('pid'), '102');
        assert.equal(posts[1].data.get('submissionScope'), 'accepted');
    } finally { b.dom.window.close(); }
});

test('lost POST response is recovered by GET rather than creating another job', async () => {
    const initial: any = previewData();
    let postCount = 0;
    let getCount = 0;
    const b = browser(initial, async (_url: string, options: any) => {
        if (options.method === 'POST') { postCount++; throw new Error('connection lost'); }
        getCount++;
        const live = { ...initial, job: { ...initial.job, status: 'running' }, activeJob: initial.job };
        return htmlResponse(live);
    });
    try {
        b.submit('[data-cc-start]'); await flush();
        assert.match(b.window.document.querySelector('[data-cc-error]').textContent, /正在确认状态/);
        await b.poll();
        assert.equal(postCount, 1);
        assert.equal(getCount, 1);
        assert.equal(b.window.__contestCodeCheck.awaitingRefresh, false);
    } finally { b.dom.window.close(); }
});

test('problem result filters only read existing reports and preserve next-run choices', async () => {
    const data: any = previewData();
    const requests: any[] = [];
    const b = browser(data, async (url: string, options: any) => {
        requests.push({ url, options });
        return htmlResponse({ ...data, pid: 101, count: 1, rows: [data.rows[1]] });
    });
    try {
        b.window.document.querySelector('[data-cc-start] [name="minTokens"]').value = '15';
        b.window.document.querySelector('[data-cc-filter] [name="pid"]').value = '101';
        b.submit('[data-cc-filter]'); await flush();
        assert.equal(requests.length, 1);
        assert.equal(requests[0].options.method, undefined);
        assert.equal(new URL(requests[0].url).searchParams.get('pid'), '101');
        assert.equal(b.window.document.querySelectorAll('.cc-results tbody tr').length, 1);
        assert.equal(b.window.document.querySelector('[data-cc-start] [name="minTokens"]').value, '15');
        assert.equal(new URL(b.window.location.href).searchParams.get('pid'), '101');
    } finally { b.dom.window.close(); }
});
