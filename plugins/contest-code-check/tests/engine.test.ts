import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import {
    aggregateComparisons, analyzeGroup, checkEngine, codeLines, comparisonBatches, comparisonsForBatch,
    Comparison, languageFor, languageLabel, percent, severity, Submission,
} from '../lib/engine';

const options = {
    parserPath: path.join(__dirname, '../engine/tokens'), workerPath: path.join(__dirname, '../token-worker.js'),
    heapMb: 512, timeoutSeconds: 45, minTokens: 9,
};
const id = (value: number) => value.toString(16).padStart(24, '0');

export const cpp = `#include <bits/stdc++.h>
using namespace std;
int main(){
 int n; cin>>n;
 vector<int> a(n);
 for(int i=0;i<n;i++) cin>>a[i];
 sort(a.begin(),a.end());
 long long s=0;
 for(int x:a){s+=x*x;}
 cout<<s<<endl;
 return 0;
}`;
const renamedCpp = cpp.replace(/\bn\b/g, 'count').replace(/\ba\b/g, 'numbers')
    .replace(/\bi\b/g, 'position').replace(/\bs\b/g, 'sum').replace(/\bx\b/g, 'element')
    .replace('int main(){', '// Different formatting and comments\nint main() {').replace(/;/g, ';\n');
const unrelatedCpp = `#include <cstdio>
int gcd(int a,int b){if(b==0)return a;return gcd(b,a%b);}
int main(){int x,y;while(scanf("%d%d",&x,&y)==2){printf("%d\\n",gcd(x,y));}return 0;}`;

test('language families and color boundaries are explicit', () => {
    for (const lang of ['cc', 'cpp', 'cpp17', 'cpp.17', 'g++20']) assert.equal(languageFor(lang)?.id, 'cpp');
    for (const lang of ['c', 'c99', 'c11', 'c.gcc', 'c.clang', 'cc', 'cc.17', 'cpp.23', 'c++20', 'g++20']) {
        assert.equal(languageFor(lang)?.family, 'c-cpp', lang);
    }
    assert.equal(languageLabel('c-cpp'), 'C/C++');
    assert.equal(languageFor('py.py3')?.id, 'python3');
    assert.equal(languageFor('pypy3')?.id, 'python3');
    assert.equal(languageFor('py.py3')?.family, languageFor('pypy3')?.family);
    assert.equal(languageFor('java.8')?.family, languageFor('java.21')?.family);
    assert.equal(languageFor('js')?.family, languageFor('node.22')?.family);
    assert.notEqual(languageFor('c')?.family, languageFor('csharp')?.family);
    assert.notEqual(languageFor('javascript')?.family, languageFor('typescript')?.family);
    assert.equal(languageFor('ruby'), null);
    assert.equal(languageFor('text'), null);
    assert.equal(severity(0.8), 'high');
    assert.equal(severity(0.79999), 'medium');
    assert.equal(severity(0.5), 'medium');
    assert.equal(severity(0.49999), 'low');
    assert.equal(percent(1), '100.0');
});

test('C and C++ share comparisons and historical maxima while retaining their own syntax parsers', async () => {
    // new and class are valid C variable names, but reserved C++ keywords.
    const c = 'int sum(int new){int class=0;for(int i=0;i<new;i++){class+=i*i;}return class;}';
    const cppCode = c.replace(/\bnew\b/g, 'count').replace(/\bclass\b/g, 'total').replace(/\bi\b/g, 'item');
    const submissions: Submission[] = [
        { id: id(1), uid: 2, pid: 100, lang: 'c.gcc', code: c },
        { id: id(2), uid: 3, pid: 100, lang: 'cc.17', code: cppCode },
        { id: id(3), uid: 4, pid: 100, lang: 'c11', code: c.replace('i*i', 'i+i') },
        { id: id(4), uid: 2, pid: 100, lang: 'cpp.20', code: cppCode },
    ];
    const result = await analyzeGroup(submissions, options);
    assert.deepEqual(result.failed, []);
    assert.equal(result.comparisons.length, 5);
    const cross = result.comparisons.find((item) => item.firstSubmissionId === id(1) && item.secondSubmissionId === id(2))!;
    assert.equal(cross.similarities.AVG, 1);
    assert.ok(cross.matches.length);
    const changed = result.comparisons.find((item) => item.firstSubmissionId === id(2) && item.secondSubmissionId === id(3))!;
    assert.ok(changed.similarities.AVG < 1);
    const rows = aggregateComparisons(result.comparisons, submissions);
    assert.equal(rows.length, 3);
    assert.equal(rows.reduce((sum, row) => sum + row.versions, 0), 5);
    const maximum = rows.find((row) => new Set([row.first.uid, row.second.uid]).has(3) && new Set([row.first.uid, row.second.uid]).has(2))!;
    assert.equal(maximum.versions, 2);
    assert.equal(maximum.comparison.similarities.AVG, 1);
    assert.deepEqual(new Set([maximum.first.lang, maximum.second.lang]), new Set(['c.gcc', 'cc.17']));
    await assert.rejects(analyzeGroup([submissions[0], { ...submissions[1], lang: 'java' }], options), /无效的提交分组/);
    await assert.rejects(analyzeGroup([submissions[0], { ...submissions[1], pid: 200 }], options), /无效的提交分组/);
});

test('syntax tokens detect renamed C++ and distinguishes unrelated structure', { timeout: 60000 }, async () => {
    await checkEngine(options);
    const submissions = [cpp, renamedCpp, unrelatedCpp].map((code, index) => ({
        id: id(index + 1), uid: index + 2, pid: 100, lang: 'cpp.17', code,
    }));
    const result = await analyzeGroup(submissions, options);
    assert.deepEqual(result.failed, []);
    const rows = aggregateComparisons(result.comparisons, submissions);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].comparison.similarities.AVG, 1);
    assert.equal(rows[0].first.uid + rows[0].second.uid, 5);
    assert.ok(rows[0].comparison.matches.length);
    assert.ok(rows.at(-1)!.comparison.similarities.AVG < 0.5);
    const lines = codeLines(rows[0].first.code, rows[0].comparison.matches, 'First');
    assert.ok(lines.some((line) => line.blocks.length));
    assert.ok(lines.every((line) => line.number >= 1));
});

test('Python indentation/comments/renaming and Java renaming use syntax parsers', { timeout: 90000 }, async () => {
    const examples = [
        { lang: 'py.py3', code: `def solve(values):\n    total = 0\n    for item in sorted(values):\n        if item > 0:\n            total += item * item\n    print(total)\n    return total\ncount = int(input())\nsolve([int(input()) for _ in range(count)])\n` },
        { lang: 'java', code: `import java.util.*;\npublic class Main { public static void main(String[] args) { Scanner scan=new Scanner(System.in); int count=scan.nextInt(); int total=0; for(int item=0;item<count;item++){int value=scan.nextInt(); if(value>0){total+=value*value;}} System.out.println(total); } }` },
    ];
    for (const example of examples) {
        const renamed = example.code.replace(/\btotal\b/g, 'sum').replace(/\bitem\b/g, 'index')
            .replace(/\bcount\b/g, 'size').replace(/\bvalues\b/g, 'numbers');
        const submissions = [example.code, renamed].map((code, index) => ({
            id: id(index + 1), uid: index + 2, pid: 100, lang: example.lang, code,
        }));
        const result = await analyzeGroup(submissions, options);
        assert.deepEqual(result.failed, []);
        assert.equal(result.comparisons[0].similarities.AVG, 1, example.lang);
    }
});

test('aggregation keeps historical maximum, excludes self and other problems/languages', () => {
    const submissions: Submission[] = [
        { id: id(1), uid: 2, pid: 100, lang: 'cpp', code: '' },
        { id: id(2), uid: 3, pid: 100, lang: 'cpp.17', code: '' },
        { id: id(3), uid: 2, pid: 100, lang: 'cpp.14', code: '' },
        { id: id(4), uid: 4, pid: 200, lang: 'cpp', code: '' },
        { id: id(5), uid: 5, pid: 100, lang: 'python3', code: '' },
    ];
    const comparison = (a: number, b: number, similarity: number): Comparison => ({
        firstSubmissionId: id(a), secondSubmissionId: id(b), similarities: { AVG: similarity, MAX: similarity },
        firstSimilarity: similarity, secondSimilarity: similarity, matches: [],
    });
    const rows = aggregateComparisons([
        comparison(1, 2, 0.3), comparison(3, 2, 1), comparison(1, 3, 1),
        comparison(1, 4, 1), comparison(1, 5, 1),
    ], submissions);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].versions, 2);
    assert.equal(rows[0].first.id, id(3));
    assert.equal(rows[0].comparison.similarities.AVG, 1);
});

test('missing engine reports actionable error', async () => {
    await assert.rejects(checkEngine({ ...options, parserPath: '/no-such-path/parsers' }), /完整解压/);
});

test('large groups cover every submission pair exactly once within the batch limit', () => {
    for (const size of [2, 3, 4, 8]) {
        const ids = Array.from({ length: 11 }, (_, i) => id(i + 1));
        const covered: string[] = [];
        for (const batch of comparisonBatches(ids, size)) {
            assert.ok(batch.ids.length <= size);
            const comparisons: Comparison[] = [];
            for (let i = 0; i < batch.ids.length; i++) {
                for (let j = i + 1; j < batch.ids.length; j++) comparisons.push({
                    firstSubmissionId: batch.ids[i], secondSubmissionId: batch.ids[j],
                    similarities: { AVG: 0, MAX: 0 }, firstSimilarity: 0, secondSimilarity: 0, matches: [],
                });
            }
            for (const comparison of comparisonsForBatch(comparisons, batch)) {
                covered.push([comparison.firstSubmissionId, comparison.secondSubmissionId].sort().join(':'));
            }
        }
        assert.equal(covered.length, 55);
        assert.equal(new Set(covered).size, 55);
    }
});
