import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { previewData, previewEnvironment } from './fixtures';

test('progress polling is GET-only, leaves selected options and DOM intact, and stops after completion', async () => {
    const data = previewData(); data.job.active = true; data.activeJob = data.job; data.job.status = 'running';
    const dom = new JSDOM(previewEnvironment().render('problem_duplicate.html', data), { url: 'http://localhost/problem-duplicates', runScripts: 'outside-only', pretendToBeVisual: true });
    const window: any = dom.window;
    const timers = new Map<number, Function>(); let next = 1; const requests: any[] = [];
    window.setTimeout = (cb: Function) => { const id = next++; timers.set(id, cb); return id; };
    window.clearTimeout = (id: number) => timers.delete(id);
    let active = true;
    window.fetch = async (url: string, options: any) => {
        requests.push({ url, options });
        return { ok: true, json: async () => ({ status: active ? 'running' : 'complete', label: active ? '检测中' : '检测完成', phase: '最新进度', total: 256, checked: 32640, comparisons: 32640, resultCount: 3, skipped: 2, active }) };
    };
    const root = window.document.querySelector('[data-pd-status]');
    const select = window.document.querySelector('[name="titleThreshold"]'); select.value = '90';
    const code = readFileSync(`${__dirname}/../public/problem-duplicate-check.js`, 'utf8');
    window.eval(code); window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    assert.equal(timers.size, 1);
    const runTimer = async () => { const [id, cb] = [...timers][0]; timers.delete(id); await cb(); };
    await runTimer(); assert.equal(requests.length, 1); assert.equal(requests[0].options.method, undefined);
    assert.equal(root, window.document.querySelector('[data-pd-status]')); assert.equal(select.value, '90');
    window.eval(code); assert.equal(timers.size, 1); // PJAX does not multiply timers.
    active = false; await runTimer(); assert.equal(timers.size, 0);
    assert.equal(root.querySelector('[data-pd-ready]').hidden, false);
    assert.equal(select.value, '90'); assert.equal(root.querySelector('[data-pd-label]').textContent, '检测完成');
    dom.window.close();
});
