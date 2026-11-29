import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { test } from 'node:test';
import { tokenize } from '../lib/tokenizer';
import { compare } from '../lib/matcher';
import { analyzeGroup, percent, Submission } from '../lib/engine';

const parserPath = path.join(__dirname, '../engine/tokens');
const workerPath = path.join(__dirname, '../token-worker.js');
const submission = (code: string, uid = 1, lang = 'cpp'): Submission => ({ id: String(uid).padStart(24, '0'), uid, pid: 100, lang, code });
const keys = async (code: string, language = 'cpp') => (await tokenize(code, language, parserPath)).map((token) => token.key);
const score = async (a: string, b: string, language = 'cpp', minTokens = 3) => compare(
    submission(a, 1, language), submission(b, 2, language), await tokenize(a, language, parserPath), await tokenize(b, language, parserPath), minTokens,
).similarities.AVG;

test('variable-only normalization works in every shipped language grammar', async () => {
    const examples = [
        ['c', 'int sum(int count){int total=0;for(int item=0;item<count;item++){total+=item*item;}return total;}'],
        ['cpp', 'int sum(int count){int total=0; int *ptr=&total; int nums[3]={1,2,3}; for(int item:nums){*ptr+=item;}return total+count;}'],
        ['python3', 'def sum(count):\n total=0\n for item in range(count):\n  total+=item*item\n return total\n'],
        ['java', 'class Main{int sum(int count){int total=0;for(int item=0;item<count;item++){total+=item*item;}return total;}}'],
        ['javascript', 'function sum(count){let total=0;for(let item=0;item<count;item++){total+=item*item;}return total;}'],
        ['typescript', 'function sum(count: number):number{let total=0;for(let item=0;item<count;item++){total+=item*item;}return total;}'],
        ['golang', 'package main\nfunc sum(count int) int { total:=0; for item:=0;item<count;item++ { total+=item*item };return total }'],
        ['rust', 'fn sum(count:i32)->i32{let mut total=0;for item in 0..count{total+=item*item;}total}'],
        ['csharp', 'class Main{int Sum(int count){int total=0;for(int item=0;item<count;item++){total+=item*item;}return total;}}'],
        ['kotlin', 'fun sum(count: Int): Int { var total=0; for (item in 0..count) { total+=item*item }; return total }'],
    ];
    for (const [language, code] of examples) {
        const renamed = code.replace(/\bcount\b/g, 'size').replace(/\btotal\b/g, 'answer').replace(/\bitem\b/g, 'element')
            .replace(/\bptr\b/g, 'pointer').replace(/\bnums\b/g, 'array');
        assert.deepEqual(await keys(code, language), await keys(renamed, language), language);
        assert.equal(await score(code, renamed, language), 1, language);
    }
});

test('operators, keywords, literals, type names and function names stay distinct', async () => {
    const code = 'int solve(int count){int total=0;for(int item=0;item<count;item++){if(item!=0){total+=item+item;}else{continue;}}printf("sum %d",total);return total;}';
    for (const changed of [
        code.replace('item+item', 'item*item'), code.replace('item+item', 'item-item'), code.replace('item+item', 'item/item'),
        code.replace('item+item', 'item%item'), code.replace('item++', 'item--'), code.replace('total+=', 'total-='),
        code.replace('item<count', 'item<=count'), code.replace('item!=0', 'item==0'), code.replace('continue;', 'break;'),
        code.replace('int total', 'long total'), code.replace('total=0', 'total=1'), code.replace('"sum %d"', '"answer %d"'),
        code.replace('printf(', 'otherPrint('), code.replace('solve(', 'differentSolve('),
    ]) {
        assert.notDeepEqual(await keys(code), await keys(changed), changed);
        assert.ok(await score(code, changed) < 1, changed);
    }
    assert.notDeepEqual(await keys('int f(int a,int b){return a&&b;}'), await keys('int f(int a,int b){return a||b;}'));
    assert.notDeepEqual(await keys('int f(int a){while(a>0){a--;}return a;}'), await keys('int f(int a){if(a>0){a--;}return a;}'));
});

test('reference relationships and shadowed variables survive renaming', async () => {
    const a = 'int f(int count,int other){int total=count;{int count=other;total+=count;}return total+count;}';
    const renamed = 'int f(int size,int extra){int answer=size;{int inner=extra;answer+=inner;}return answer+size;}';
    assert.deepEqual(await keys(a), await keys(renamed));
    assert.notDeepEqual(await keys(a), await keys(a.replace('return total+count', 'return total+other')));
    assert.notEqual(await score('int f(int a,int b){return a+a;}', 'int f(int x,int y){return x+y;}'), 1);
    const rust = 'fn f(a:i32)->i32{let a=a+1; a}';
    assert.deepEqual(await keys(rust, 'rust'), await keys('fn f(x:i32)->i32{let y=x+1; y}', 'rust'));
    const objects = 'struct S{int value; int f(int input){this->value=input;return this->value;}};';
    assert.deepEqual(await keys(objects), await keys(objects.replace(/\bvalue\b/g, 'data').replace(/\binput\b/g, 'arg')));
    assert.deepEqual(await keys('const fn=(value)=>value+1;', 'javascript'), await keys('const task=(item)=>item+1;', 'javascript'));
    assert.deepEqual(await keys('int f(int x){auto fn=[x](){return x;};return fn();}'), await keys('int f(int y){auto task=[y](){return y;};return task();}'));
    assert.notDeepEqual(await keys('int f(int x,int y){auto fn=[x](){return x;};return fn();}'), await keys('int f(int x,int y){auto fn=[y](){return y;};return fn();}'));
});

test('comments and formatting are ignored while strings, Python blocks and Unicode positions remain meaningful', async () => {
    const code = 'int f(int 数量){int 总和=0;总和+=数量;return 总和;}';
    const renamed = '// + * if else should not count\nint f (int count) { /* 中 */ int total = 0; total += count; return total; }';
    assert.deepEqual(await keys(code), await keys(renamed));
    const tokens = await tokenize(code, 'cpp', parserPath);
    for (const token of tokens) if (token.key.startsWith('exact:')) assert.equal(code.slice(token.start, token.end), token.key.slice(6));
    const python = 'def f(values):\n total=0\n for item in values:\n  total+=item\n return total\n';
    assert.deepEqual(await keys(python, 'python3'), await keys(python.replace(/\n /g, '\n    ').replace('total+=item', 'total += item # hello'), 'python3'));
    assert.notDeepEqual(await keys(python, 'python3'), await keys(python.replace('\n return total', '\n  return total'), 'python3'));
    assert.notDeepEqual(await keys('int f(){puts("a // b");return 0;}'), await keys('int f(){puts("a /* b */");return 0;}'));
    assert.deepEqual(await keys('int f(int n){vector<int> a(n);return a[n-1];}'), await keys('int f(int size){vector<int> values(size);return values[size-1];}'));
});

test('invalid code and code shorter than the chosen minimum are explicitly excluded; comparison locations use original lines', async () => {
    const a = 'int f(int a){int b=a*a;return b;}';
    const b = '\n\nint f(int x) {\nint y=x*x;\nreturn y;\n}';
    const result = await analyzeGroup([submission(a), submission(b, 2), submission('int f( {', 3), submission('int x;', 4)], {
        parserPath, workerPath, heapMb: 512, minTokens: 9, timeoutSeconds: 30,
    });
    assert.deepEqual(new Set(result.failed), new Set([submission('', 3).id, submission('', 4).id]));
    assert.equal(result.comparisons[0].similarities.AVG, 1);
    assert.equal(result.comparisons[0].matches[0].startInFirst.line, 1);
    assert.equal(result.comparisons[0].matches[0].startInSecond.line, 3);
});

test('termination interrupts an engine worker and waits for it to stop; timeout also releases it', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'code-check-worker-test-'));
    const marker = path.join(directory, 'heartbeat');
    const hanging = path.join(directory, 'hang.cjs');
    try {
        await writeFile(hanging, `const fs=require('node:fs');setInterval(()=>fs.writeFileSync(${JSON.stringify(marker)},String(Date.now())),10);`);
        const controller = new AbortController();
        const pending = analyzeGroup([submission('int x;')], { parserPath, workerPath: hanging, heapMb: 256, minTokens: 3, timeoutSeconds: 30, signal: controller.signal });
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) { try { await readFile(marker); break; } catch { await new Promise((r) => setTimeout(r, 10)); } }
        await readFile(marker);
        controller.abort(new Error('test stop'));
        await assert.rejects(pending, /test stop/);
        const stopped = await readFile(marker, 'utf8');
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(await readFile(marker, 'utf8'), stopped);
        await assert.rejects(analyzeGroup([submission('int x;')], { parserPath, workerPath: hanging, heapMb: 256, minTokens: 3, timeoutSeconds: 0.1 }), /超时/);
        assert.equal(percent(0.999999), '99.9');
    } finally { await rm(directory, { recursive: true, force: true }); }
});
