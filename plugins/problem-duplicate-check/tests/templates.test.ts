import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewData, previewEnvironment } from './fixtures';

test('results display both thresholds, color scores, detail links, controls and right sidebar', () => {
    const env = previewEnvironment(); const data = previewData();
    const html = env.render('problem_duplicate.html', data);
    assert.match(html, /题面 100.0%/); assert.match(html, /题名 83.0%/); assert.match(html, /yellow.*题面 85.6%/);
    assert.match(html, /href="\/problem-duplicates\/pair\/pair1"/); assert.match(html, /href="\/p\/1001"/);
    assert.match(html, /medium-3 columns/); assert.match(html, /重复题回收站/); assert.match(html, /name="titleThreshold"/);
    data.job.active = true; data.activeJob = data.job; data.job.status = 'running';
    assert.match(env.render('problem_duplicate.html', data), /data-pd-status="\/problem-duplicates\/status\/job1"/);
    assert.match(env.render('problem_duplicate.html', data), /停止检测/);
});

test('detail escapes statements and disables decisions for stale/incomplete/resolved reports', () => {
    const env = previewEnvironment(); const data = previewData();
    data.firstText = '<script>alert(1)</script>';
    let html = env.render('problem_duplicate_detail.html', data);
    assert.match(html, /&lt;script&gt;/); assert.ok(!html.includes('<script>alert'));
    assert.equal((html.match(/name="choice"/g) || []).length, 3);
    assert.match(html, /处理成功后自动进入下一对待处理题目/);
    assert.match(html, /href="\/p\/1001\/files"/); assert.match(html, /href="\/user\/2"/);
    data.pair.fresh = false; html = env.render('problem_duplicate_detail.html', data);
    assert.equal((html.match(/type="submit" disabled/g) || []).length, 3);
    data.pair.fresh = true; data.job.status = 'failed';
    html = env.render('problem_duplicate_detail.html', data);
    assert.equal((html.match(/type="submit" disabled/g) || []).length, 3);
    data.job.status = 'complete'; data.pair.decision = 'both';
    assert.equal((env.render('problem_duplicate_detail.html', data).match(/type="submit" disabled/g) || []).length, 3);
});

test('problem-bank entry is invisible for ordinary users, recycle offers restoration', () => {
    const env = previewEnvironment(); const data = previewData();
    assert.match(env.render('problem_main.html', data), /题目重复检测/);
    data.duplicateAllowed = false;
    assert.ok(!env.render('problem_main.html', data).includes('题目重复检测'));
    data.rows = [{ _id: 'source1', docId: 2086, title: '整数数列求和', archive: { keeperDocId: 1001, archivedAt: new Date() } }];
    const html = env.render('problem_duplicate_recycle.html', data);
    assert.match(html, /name="problemId" value="source1"/); assert.match(html, /恢复题目/);
});
