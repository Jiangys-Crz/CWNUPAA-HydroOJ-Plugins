import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dice, fingerprint, grams, plainStatement, scan, titleScore, variants } from '../lib/similarity';
import { statement } from './fixtures';
const prepared = (id: number, title: string, content: any = statement, pid?: string) => {
    const item = { id: String(id), docId: id, title, content, pid };
    return { ...item, fingerprint: fingerprint(item), variants: variants(item) };
};
const matches = (input: ReturnType<typeof prepared>[], titleThreshold = 0.6) => {
    const rows: any[] = [];
    scan(input, { titleThreshold, maxPairs: 10000, onBatch: (pairs) => rows.push(...pairs) });
    return rows;
};

test('Markdown and HTML formatting normalize while formulas, numbers and sample data remain', () => {
    const a = '# 题目描述\n\n**给定** $a+b$，输出答案。\n\n## 输入格式\n\n```\n1 2 3\n```';
    const b = '<h1>题目描述</h1><p><b>给定</b> $a+b$，输出答案。</p><h2>输入格式</h2><pre>1 2 3</pre>';
    assert.equal(plainStatement(a), plainStatement(b, true));
    assert.match(plainStatement(a), /a\+b/);
    assert.match(plainStatement(a), /1 2 3/);
    assert.ok(!plainStatement('<script>alert(1)</script><p>正文 &lt; x</p>', true).includes('alert'));
    assert.match(plainStatement('<script>alert(1)</script><p>正文 &lt; x</p>', true), /正文 < x/);
    assert.notDeepEqual(grams('a+b', 5), grams('a-b', 5));
    assert.notDeepEqual(grams('n<=100', 5), grams('n<=200', 5));
});

test('same statement alone is insufficient; actual title numbers are retained', () => {
    assert.equal(matches([prepared(1, '数列求和'), prepared(2, '数列求和')]).length, 1);
    assert.equal(matches([prepared(1, '数列求和'), prepared(2, '最短路径')]).length, 0);
    assert.equal(matches([prepared(1, '数列求和 1'), prepared(2, '数列求和 2')]).length, 0);
    assert.equal(titleScore('P1001: 数列求和', 'P2002: 数列求和', 'P1001', 'P2002'), 1);
    assert.ok(titleScore('数列求和', '整数数列求和') >= 0.6);
    assert.equal(matches([prepared(1, '数列求和'), prepared(2, '整数数列求和')], 1).length, 0);
    assert.equal(matches([prepared(1, 'abaca'), prepared(2, 'acaba')], 1).length, 0);
});

test('multilingual statements compare translations, include short bodies, and skip attachment-only statements', () => {
    const source = prepared(1, '数列求和', JSON.stringify({ zh_CN: statement, en: 'A completely unrelated translation that should never match another language.' }));
    const other = prepared(2, '数列求和', { zh: statement, en: 'Compute the sum of a given sequence of integers of length n. Return the resulting total.' });
    const pair = matches([source, other])[0];
    assert.equal(pair.similarity, 1);
    assert.equal(pair.firstLanguage, 'zh_CN');
    assert.equal(pair.secondLanguage, 'zh');
    assert.equal(matches([prepared(1, '标题', '短题面'), prepared(2, '标题', '短题面')]).length, 1);
    assert.equal(matches([prepared(1, 'A+B', '计算 $a+b$。'), prepared(2, 'A+B', '计算 $a+b$。')]).length, 1);
    assert.equal(matches([prepared(1, '标题', '@[PDF](file://statement.pdf)'), prepared(2, '标题', '@[PDF](file://statement.pdf)')]).length, 0);
    assert.equal(matches([prepared(1, '标题', ''), prepared(2, '标题', '')]).length, 0);
    assert.equal(matches([prepared(1, '标题', '![](file://long-attachment-123456789012345678901234567890.png)'), prepared(2, '标题', '![](file://long-attachment-123456789012345678901234567890.png)')]).length, 0);
    assert.equal(matches([prepared(1, '', statement), prepared(2, '', statement)]).length, 0);
});

test('frequency-aware overlap avoids inflating repetition and includes the 80% boundary', () => {
    assert.equal(dice(new Map([['a', 4], ['b', 1]]), new Map([['a', 4], ['c', 1]])), 0.8);
    assert.ok(dice(grams('aaaaa'.repeat(30) + 'bbb', 5), grams('aaaaabbb', 5)) < 0.2);
    assert.notEqual(fingerprint({ title: '题', content: 'a+b' }), fingerprint({ title: '题', content: 'a-b' }));
});

test('candidate pruning covers every qualifying pair and reports exact limits', () => {
    const input = Array.from({ length: 30 }, (_, i) => prepared(i, ['数列求和', '整数数列求和', '图上最短路径', '路径求解'][i % 4]));
    const actual = new Set(matches(input).map((p) => `${p.firstId}:${p.secondId}`));
    for (let i = 0; i < input.length; i++) for (let j = i + 1; j < input.length; j++) {
        assert.equal(actual.has(`${i}:${j}`), titleScore(input[i].title, input[j].title) >= 0.6);
    }
    assert.throws(() => scan(input, { titleThreshold: 0.6, maxPairs: 1, onBatch() {} }), /配对超过/);
});
