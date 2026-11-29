import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('standalone addon entry and worker load without npm installation', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'problem-duplicate-package-'));
    try {
        for (const file of ['index.ts', 'index.js', 'runtime.js', 'scan-worker.js', 'package.json']) copyFileSync(path.join(__dirname, '..', file), path.join(directory, file));
        writeFileSync(path.join(directory, 'probe.cjs'), `
const assert = require('node:assert/strict'); const Module = require('node:module');
const original = Module._load;
const chain = () => new Proxy(function(){}, {get: () => () => chain()});
Module._load = function(name,...args) {
  if(name === 'hydrooj') return {Schema:{object:chain,number:chain},BadRequestError:Error,CreateError:()=>Error};
  if(!Module.isBuiltin(name) && !name.startsWith('.') && !name.startsWith('/')) throw new Error('Unexpected external dependency: '+name);
  return original.call(this,name,...args);
};
for(const entry of ['./index.js','./index.ts']) assert.equal(typeof require(entry).apply,'function');
const {Worker} = require('node:worker_threads');
const content = 'Find the total sum of a given sequence of n integers. The first line contains n and the second line contains n integers. Print the sum of these integers.';
const worker = new Worker(require('node:path').join(__dirname,'scan-worker.js'),{workerData:{problems:[{id:'1',docId:1,title:'Sequence sum',content},{id:'2',docId:2,title:'Sequence sum',content}],titleThreshold:.6,maxPairs:100}});
let count=0; let completed=false;
worker.on('message',value=>{if(value.type==='failure') throw new Error(value.message); if(value.type==='batch') count+=value.pairs.length; if(value.type==='complete') completed=true;});
worker.on('error',error=>{throw error;});
worker.on('exit',code=>{assert.equal(code,0);assert.equal(count,1);assert.equal(completed,true);console.log('Standalone addon and scanner passed');});
`);
        const output = execFileSync(process.execPath, [path.join(directory, 'probe.cjs')], { cwd: directory, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8' });
        assert.match(output, /Standalone addon and scanner passed/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
