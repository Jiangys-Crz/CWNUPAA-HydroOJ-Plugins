import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submissionTime, submissionTiming } from '../lib/submission-time';

const source = (date: string) => ({ id: Math.floor(Date.parse(date) / 1000).toString(16).padStart(8, '0') + '0000000000000000' });

test('submission time uses saved snapshots and falls back to the original ObjectId for old reports', () => {
    const first = source('2026-10-06T07:00:00Z');
    assert.equal(submissionTime(first)!.toISOString(), '2026-10-06T07:00:00.000Z');
    assert.equal(submissionTime({ ...first, submittedAt: 'invalid' })!.toISOString(), '2026-10-06T07:00:00.000Z');
    assert.equal(submissionTime({ ...first, submittedAt: new Date('2026-10-06T07:15:00Z') })!.toISOString(), '2026-10-06T07:15:00.000Z');
    assert.equal(submissionTime({ id: 'unknown' }), null);
    assert.equal(submissionTiming(first, { id: 'unknown' }).earlier, null);
    assert.equal(submissionTiming(first, { id: 'unknown' }).differenceSeconds, null);
});

test('time comparisons report either order, full elapsed duration and same-second uncertainty', () => {
    const first = source('2026-10-06T07:00:00Z');
    const second = source('2026-10-07T09:03:04Z');
    const timing = submissionTiming(first, second);
    assert.equal(timing.earlier, 'first');
    assert.equal(timing.differenceSeconds, 93784);
    assert.equal(timing.differenceText, '1 天 2 小时 3 分钟 4 秒');
    assert.equal(submissionTiming(second, first).earlier, 'second');
    assert.equal(submissionTiming(second, first).differenceSeconds, timing.differenceSeconds);
    const same = submissionTiming(first, { ...first, id: first.id.slice(0, 8) + '0000000000000001' });
    assert.equal(same.earlier, 'same');
    assert.equal(same.differenceSeconds, 0);
    assert.equal(submissionTiming(first, source('2026-10-06T07:01:00Z')).differenceText, '1 分钟');
});
