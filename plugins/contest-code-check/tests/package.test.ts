import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('release loads and analyzes outside the workspace without installing dependencies', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'hydro-addon-package-'));
    try {
        for (const file of ['index.ts', 'index.js', 'runtime.js', 'token-worker.js', 'package.json']) {
            copyFileSync(path.join(__dirname, '..', file), path.join(directory, file));
        }
        cpSync(path.join(__dirname, '../engine/tokens'), path.join(directory, 'engine/tokens'), { recursive: true });
        const probe = `
const assert = require('node:assert/strict');
const Module = require('node:module');
const original = Module._load;
const chain = () => new Proxy(function () {}, { get: () => () => chain() });
Module._load = function (name, ...args) {
  if (name === 'hydrooj') return {
    Schema: { string: chain, number: chain, object: chain },
    BadRequestError: Error, CreateError: () => Error,
  };
  if (!Module.isBuiltin(name) && !name.startsWith('.') && !name.startsWith('/')) {
    throw new Error('Unexpected external runtime dependency: ' + name);
  }
  return original.call(this, name, ...args);
};
for (const entry of ['./index.js', './index.ts']) {
  const plugin = require(entry);
  assert.equal(typeof plugin.apply, 'function');
  assert.ok(plugin.Config);
}
const path = require('node:path');
const {Worker} = require('node:worker_threads');
const code = 'int f(int count){int total=count*count;return total;}';
const submissions = [code,code.replace(/\\bcount\\b/g,'size').replace(/\\btotal\\b/g,'sum'),code.replace('count*count','count+count')]
  .map((code,i)=>({id:String(i+1).padStart(24,'0'),uid:i+1,pid:100,lang:i===0?'c.gcc':'cc.17',code}));
const worker = new Worker(path.join(__dirname,'token-worker.js'),{workerData:{submissions,minTokens:3,parserPath:path.join(__dirname,'engine/tokens')}});
let result;
worker.on('message',value=>{result=value;});
worker.on('error',error=>{throw error;});
worker.on('exit',code=>{
  assert.equal(code,0); assert.deepEqual(result.failed,[]);
  assert.equal(result.comparisons[0].similarities.AVG,1);
  assert.ok(result.comparisons[1].similarities.AVG<1);
  console.log('Standalone addon load and parser passed');
});
`;
        writeFileSync(path.join(directory, 'probe.cjs'), probe);
        const output = execFileSync(process.execPath, [path.join(directory, 'probe.cjs')], {
            cwd: directory, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8',
        });
        assert.match(output, /Standalone addon load and parser passed/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
