import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewData, previewEnvironment } from './fixtures';
import { submissionTiming } from '../lib/submission-time';
export { previewData, previewEnvironment } from './fixtures';


test('results template renders red/yellow/green and the management sidebar', () => {
    const environment = previewEnvironment();
    const html = environment.render('contest_code_check.html', previewData());
    assert.match(html, /cc-high">100.0%/);
    assert.match(html, /cc-medium">67.4%/);
    assert.match(html, /cc-low">12.9%/);
    assert.match(html, /比赛代码查重/);
    assert.match(html, /查看对比/);
    assert.match(html, /medium-9 columns/);
    assert.match(html, /medium-3 columns/);
    assert.match(html, /name="pid"/);
    assert.match(html, /name="submissionScope"/);
    assert.match(html, /仅已通过（AC）提交/);
    assert.match(html, /href="\/p\/100"[^>]*>A\. 数列计算/);
    assert.match(html, /href="\/user\/2"[^>]*>jiangys/);
    assert.match(html, /href="\/user\/3"[^>]*>alice/);
    assert.match(html, /<td>C\/C\+\+<\/td>/);
});

test('detail template escapes submitted HTML and preserves matched line metadata', () => {
    const environment = previewEnvironment();
    const data: any = {
        ...previewData(), pair: { _id: 'pair1', jobId: 'job1', pid: 100, language: 'c-cpp', versions: 4,
            similarity: 1, firstSimilarity: 1, secondSimilarity: 1,
            matches: [{ startInFirst: { line: 1 }, endInFirst: { line: 1 }, startInSecond: { line: 1 }, endInSecond: { line: 1 } }] },
        first: { uid: 2, id: 'r1', lang: 'c.gcc', submittedAt: new Date('2026-10-06T07:03:05Z') },
        second: { uid: 3, id: 'r2', lang: 'cc.17', submittedAt: new Date('2026-10-06T07:08:07Z') },
        firstLines: [{ number: 1, text: '<script>alert("xss")</script>', blocks: [1] }],
        secondLines: [{ number: 1, text: 'int main(){}', blocks: [1] }],
    };
    data.timing = submissionTiming(data.first, data.second);
    const html = environment.render('contest_code_check_detail.html', data);
    assert.ok(!html.includes('<script>alert('));
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /data-blocks="1"/);
    assert.match(html, /data-cc-first="1"/);
    assert.match(html, /id="cc-second-1"/);
    assert.match(html, /href="\/p\/100"/);
    assert.match(html, /href="\/user\/2"/);
    assert.match(html, /href="\/user\/3"/);
    assert.match(html, /C\/C\+\+/);
    assert.match(html, /c\.gcc · 提交 r1/);
    assert.match(html, /cc\.17 · 提交 r2/);
    assert.match(html, /提交时间对比/);
    assert.match(html, /左侧先提交，右侧晚 5 分钟 2 秒/);
    assert.match(html, /datetime="2026-10-06T07:03:05.000Z"/);
    assert.match(html, /datetime="2026-10-06T07:08:07.000Z"/);
    assert.match(html, /2026-10-06 07:03:05/);
    assert.match(html, /2026-10-06 07:08:07/);
    data.timing = submissionTiming(data.second, data.first);
    assert.match(environment.render('contest_code_check_detail.html', data), /右侧先提交，左侧晚 5 分钟 2 秒/);
    data.timing = submissionTiming(data.first, data.first);
    assert.match(environment.render('contest_code_check_detail.html', data), /同一秒提交，无法据此确定先后/);
    data.timing = submissionTiming({ id: 'missing' }, data.second);
    assert.match(environment.render('contest_code_check_detail.html', data), /部分提交时间缺失/);
    data.job.engine = 'Syntax tokens 1.1.0 (variables only)';
    assert.match(environment.render('contest_code_check_detail.html', data), /旧报告.*重新查重/);
});

test('partial and queued states are visible and can be refreshed', () => {
    const environment = previewEnvironment();
    const data: any = previewData();
    data.job.status = 'partial'; data.job.warnings = ['ruby：2 份未分析'];
    const partial = environment.render('contest_code_check.html', data);
    assert.match(partial, /没有完成全部代码检查/);
    assert.match(partial, /ruby：2 份未分析/);
    data.polling = true; data.job.status = 'running';
    data.activeJob = data.job;
    const running = environment.render('contest_code_check.html', data);
    assert.match(running, /data-active-id="job1"/);
    assert.match(running, /查重进行中/);
    assert.match(running, /停止查重/);
    assert.ok(!/select name="minTokens"[^>]*disabled/.test(running));
    data.job.status = 'cancelled'; data.activeJob = null;
    assert.match(environment.render('contest_code_check.html', data), /已停止/);
    data.job.engine = 'Syntax tokens 1.1.0 (variables only)';
    assert.match(environment.render('contest_code_check.html', data), /生成 C\/C\+\+ 合并报告/);
    data.job = null; data.rows = []; data.count = 0; data.polling = false; data.activeJob = null;
    assert.match(environment.render('contest_code_check.html', data), /尚未开始查重/);
});
