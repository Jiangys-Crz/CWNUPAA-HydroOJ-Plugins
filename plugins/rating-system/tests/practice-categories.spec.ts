import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expandPracticeCategories, practiceCategories } from '../lib/practice-categories';

test('a main-bank group searches its constituent tags and preserves every other constraint', () => {
    const other = { owner: 3 };
    const original = { hidden: false, difficulty: { $in: [1500] }, $and: [{ tag: '图与树' }, { tag: '周赛' }, other] };
    const query: any = { ...original };
    expandPracticeCategories(query);
    assert.equal(query.hidden, false);
    assert.equal(query.difficulty, original.difficulty);
    assert.ok(query.$and[0].$or.some((c: any) => c.tag?.$in?.includes('Dijkstra')));
    assert.ok(query.$and[1].$or.some((c: any) => c.pid?.test('ZS0019E')));
    assert.equal(query.$and[2], other);
    assert.equal(new Set(Object.values(practiceCategories).flat()).size, Object.values(practiceCategories).flat().length);
});

test('old alias links, source filters and exact tags with no menu entry can be combined', () => {
    const original = { tag: '用户自定义' };
    const q: any = { $and: [{ tag: '线性 DP' }, { tag: 'CSP-J' }, original] };
    expandPracticeCategories(q);
    assert.ok(q.$and[0].tag.$in.includes('线性DP'));
    assert.ok(q.$and[1].$or.some((c: any) => c.pid?.test('CSPJ2023C')));
    assert.ok(!q.$and[1].$or.some((c: any) => c.pid?.test('GESP042403A')));
    assert.equal(q.$and[2], original);
});
