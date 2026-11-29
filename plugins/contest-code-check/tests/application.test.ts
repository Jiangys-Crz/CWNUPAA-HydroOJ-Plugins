import assert from 'node:assert/strict';
import Module from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { MongoClient, ObjectId } from 'mongodb';

// This test uses a disposable MongoDB, never the site's production database.
test('queue, all historical submissions, permissions, source snapshots and report scoping', {
    skip: !process.env.CODE_CHECK_TEST_MONGO, timeout: 120000,
}, async () => {
    const client = await MongoClient.connect(process.env.CODE_CHECK_TEST_MONGO!);
    const database = client.db(`code_check_test_${Date.now()}`);
    const routes = new Map<string, any>();
    const events = new Map<string, Function>();
    const disposers: Function[] = [];
    let fixtureDirectory: string | undefined;
    let tick: Function;
    const tid = new ObjectId();
    const otherTid = new ObjectId();
    const id = (value: number) => ObjectId.createFromTime(Date.parse('2026-10-06T07:00:00Z') / 1000 + value * 60);
    const cpp = '#include <bits/stdc++.h>\nusing namespace std;\nint main(){int n;cin>>n;vector<int>a(n);for(int i=0;i<n;i++)cin>>a[i];sort(a.begin(),a.end());long long s=0;for(int x:a){s+=x*x;}cout<<s<<endl;return 0;}';
    const renamed = cpp.replace(/\bn\b/g, 'count').replace(/\ba\b/g, 'values').replace(/\bi\b/g, 'index').replace(/\bs\b/g, 'total');
    let done = false;
    const contest = { docId: tid, owner: 2, maintainer: [3], pids: [100], rule: 'acm', title: 'Test contest' };
    class Handler {
        user: any;
        tdoc: any;
        domain = { _id: 'system' };
        args = {};
        response: any = { body: {}, addHeader: () => {} };
        renderTitle(name: string) { return name; }
        async limitRate() {}
        url(name: string, args: any) { return `/${name}/${args.tid}?${new URLSearchParams(args.query || {})}`; }
    }
    class Denied extends Error {}
    const facade = {
        Handler, ObjectId, db: database,
        ContestModel: { get: async () => contest, isDone: () => done },
        RecordModel: { getMulti: (domainId: string, query: any) => database.collection('record').find({ domainId, ...query }) },
        UserModel: { getById: async (_: string, uid: number) => ({ _id: uid, uname: `user${uid}` }),
            getList: async (_: string, uids: number[]) => Object.fromEntries(uids.map((uid) => [uid, { uname: `user${uid}` }])) },
        ProblemModel: { getList: async () => ({}), PROJECTION_CONTEST_LIST: [] },
        StorageModel: { get: async () => Readable.from([Buffer.from(cpp)]) },
        PERM: { PERM_VIEW_CONTEST: 1n, PERM_EDIT_CONTEST: 2n, PERM_READ_RECORD_CODE: 4n },
        PRIV: { PRIV_USER_PROFILE: 1, PRIV_READ_RECORD_CODE: 2 },
        PermissionError: Denied, ContestNotEndedError: Denied, NotFoundError: Denied, BadRequestError: Denied,
        CreateError: () => Denied,
        Types: { ObjectId: [], PositiveInt: [], Int: [], Range: () => [] },
        STATUS: { STATUS_ACCEPTED: 1 },
        param: () => (_target: any, _name: string, descriptor: any) => descriptor,
        Schema: require('schemastery'),
    };
    const originalLoad = (Module as any)._load;
    const pluginPath = path.join(__dirname, '../index.ts');
    delete require.cache[require.resolve(pluginPath)];
    (Module as any)._load = function (name: string, ...args: any[]) {
        return name === 'hydrooj' ? facade : originalLoad.call(this, name, ...args);
    };
    let apply: Function;
    try { apply = require(pluginPath).apply; }
    finally { (Module as any)._load = originalLoad; }
    const user = (uid: number, permissions = 0n) => ({
        _id: uid, own: (doc: any) => doc.owner === uid || doc.maintainer.includes(uid),
        hasPriv: (priv: number) => priv === 1 && uid > 0,
        hasPerm: (perm: bigint) => (permissions & perm) === perm,
    });
    const handler = (name: string, uid = 2, permissions = 0n) => {
        const h = new (routes.get(name))(); h.user = user(uid, permissions); return h;
    };
    const collection = database.collection('record');
    try {
        await apply!({
            Route: (name: string, _url: string, Class: any) => routes.set(name, Class),
            on: (name: string, callback: Function) => events.set(name, callback),
            inject: async (_: any, callback: Function) => callback(),
            effect: (callback: Function) => disposers.push(callback()),
            setInterval: (callback: Function) => { tick = callback; },
            logger: { warn() {}, error() {} },
        }, { heapMb: 512, timeoutSeconds: 30, maxGroupSize: 4 });
        await collection.insertMany([
            { _id: id(1), domainId: 'system', contest: tid, pid: 100, uid: 2, lang: 'cpp.17', code: cpp, status: 2 },
            { _id: id(2), domainId: 'system', contest: tid, pid: 100, uid: 3, lang: 'cpp.14', code: renamed, status: 5 },
            { _id: id(3), domainId: 'system', contest: tid, pid: 100, uid: 2, lang: 'cpp', code: 'int x;', status: 1 },
            { _id: id(4), domainId: 'system', contest: tid, pid: 100, uid: 4, lang: 'ruby', code: 'puts 1' },
            { _id: id(5), domainId: 'system', contest: tid, pid: 100, uid: 5, lang: 'cpp', files: { code: 'file-id#solution.cpp' } },
            { _id: id(6), domainId: 'other', contest: tid, pid: 100, uid: 6, lang: 'cpp', code: cpp },
            { _id: id(7), domainId: 'system', contest: otherTid, pid: 100, uid: 7, lang: 'cpp', code: cpp },
            { _id: id(8), domainId: 'system', contest: tid, pid: 200, uid: 8, lang: 'cpp', code: cpp },
        ]);
        // Contest organizers can manage an ongoing contest; ordinary users and
        // unrelated global/domain admins must not gain access through direct URLs.
        await handler('contest_code_check', 2).prepare('system', tid);
        await handler('contest_code_check', 3).prepare('system', tid);
        await assert.rejects(handler('contest_code_check', 8).prepare('system', tid), Denied);
        await assert.rejects(handler('contest_code_check', 8, 6n).prepare('system', tid), Denied);
        await assert.rejects(handler('contest_code_check', 0, 6n).prepare('system', tid), Denied);
        done = true;
        await handler('contest_code_check', 8, 6n).prepare('system', tid);
        await assert.rejects(handler('contest_code_check', 8, 2n).prepare('system', tid), Denied);
        const h = handler('contest_code_check');
        await h.prepare('system', tid);
        await Promise.all([h.post('system', tid, 9), h.post('system', tid, 9)]);
        assert.equal(await database.collection('code-check.job').countDocuments({ active: true }), 1);
        // A newer record submitted after launch isn't silently included.
        await collection.insertOne({ _id: id(9), domainId: 'system', contest: tid, pid: 100, uid: 9, lang: 'cpp', code: cpp });
        tick!();
        let job: any;
        const deadline = Date.now() + 45000;
        do {
            await new Promise((resolve) => setTimeout(resolve, 100));
            job = await database.collection('code-check.job').findOne({ contestId: tid });
        } while (job.active && Date.now() < deadline);
        assert.equal(job.status, 'partial');
        assert.equal(job.total, 5);
        assert.equal(job.skipped, 1);
        assert.ok(job.warnings.some((warning: string) => warning.includes('ruby')));
        assert.ok(job.warnings.some((warning: string) => warning.includes('解析失败') || warning.includes('语法单元不足')));
        const pair = await database.collection('code-check.pair').findOne({ firstUid: 2, secondUid: 3 });
        assert.ok(pair);
        assert.equal(pair!.similarity, 1);
        assert.equal(pair!.firstId, id(1).toHexString());
        assert.equal(await database.collection('code-check.source').countDocuments({ jobId: job._id }), 4);
        // Record deletion/mutation cannot change a previously generated report.
        await collection.deleteMany({});
        await h.get('system', tid, job._id, 1, 'high');
        assert.ok(h.response.body.rows.length >= 1);
        assert.ok(h.response.body.rows.every((row: any) => row.similarity >= 0.8));
        assert.ok(h.response.body.rows.every((row: any) => ![6, 7, 8, 9].includes(row.firstUid) && ![6, 7, 8, 9].includes(row.secondUid)));
        const detail = handler('contest_code_check_detail');
        await detail.prepare('system', tid);
        await detail.get('system', tid, pair!._id);
        assert.equal(detail.response.body.first.code, cpp);
        assert.ok(detail.response.body.firstLines.some((line: any) => line.blocks.length));
        assert.equal(detail.response.body.first.submittedAt.getTime(), id(1).getTimestamp().getTime());
        assert.equal(detail.response.body.timing.firstDate.getTime(), id(1).getTimestamp().getTime());
        assert.equal(detail.response.body.timing.secondDate.getTime(), id(2).getTimestamp().getTime());
        assert.equal(detail.response.body.timing.earlier, 'first');
        assert.equal(detail.response.body.timing.differenceSeconds, 60);
        // Legacy snapshots without a saved date remain readable after deletion
        // of the original submission; use its id, not the report creation time.
        await database.collection('code-check.source').updateOne({ jobId: job._id, id: pair!.firstId }, { $unset: { submittedAt: 1 } });
        await detail.get('system', tid, pair!._id);
        assert.equal(detail.response.body.timing.firstDate.getTime(), id(1).getTimestamp().getTime());
        assert.equal(detail.response.body.timing.differenceSeconds, 60);
        await assert.rejects(detail.get('other', tid, pair!._id), Denied);
        await assert.rejects(detail.get('system', otherTid, pair!._id), Denied);
        const management: any = { user: user(2), response: { template: 'contest_manage.html', body: { tdoc: contest } }, url: h.url };
        events.get('handler/after')!(management);
        assert.equal(management.response.body.codeCheckAllowed, true);
        management.user = user(8);
        events.get('handler/after')!(management);
        assert.equal(management.response.body.codeCheckAllowed, false);

        // Five submissions exceed the four-record engine batch size. Ensure
        // crossing chunks covers ALL eight cross-user historical version pairs,
        // and preserves each user's strongest pair in an atomic Mongo merge.
        const otherCode = '#include <cstdio>\nint gcd(int a,int b){if(b==0)return a;return gcd(b,a%b);}int main(){int x,y;while(scanf("%d%d",&x,&y)==2){printf("%d\\n",gcd(x,y));}return 0;}';
        await collection.insertMany([
            { _id: id(10), uid: 2, code: otherCode }, { _id: id(11), uid: 3, code: renamed },
            { _id: id(12), uid: 2, code: cpp }, { _id: id(13), uid: 4, code: cpp },
            { _id: id(14), uid: 3, code: otherCode },
        ].map((record) => ({ ...record, domainId: 'system', contest: tid, pid: 100,
            lang: [10, 14].some((value) => record._id.equals(id(value))) ? 'c.gcc' : 'cpp' })));
        await h.post('system', tid, 9);
        tick!();
        let batchedJob: any;
        const batchDeadline = Date.now() + 45000;
        do {
            await new Promise((resolve) => setTimeout(resolve, 100));
            batchedJob = await database.collection('code-check.job').findOne({ contestId: tid }, { sort: { createdAt: -1 } });
        } while (batchedJob.active && Date.now() < batchDeadline);
        assert.equal(batchedJob.status, 'complete');
        assert.equal(batchedJob.total, 5);
        assert.equal(batchedJob.compared, 5);
        assert.equal(batchedJob.resultCount, 3);
        assert.equal(batchedJob.groups, 1);
        const merged = await database.collection('code-check.pair').find({ jobId: batchedJob._id }).toArray();
        assert.ok(merged.every((row) => row.language === 'c-cpp'));
        assert.equal(merged.reduce((sum, item) => sum + item.versions, 0), 8);
        const strongest = merged.find((item) => item.uidLow === 2 && item.uidHigh === 3)!;
        assert.equal(strongest.versions, 4);
        assert.equal(strongest.similarity, 1);
        assert.deepEqual(new Set([strongest.firstId, strongest.secondId]), new Set([id(11).toHexString(), id(12).toHexString()]));
        assert.ok(strongest.matches.length);

        // A GET refresh is read-only, and an explicit task can target one
        // problem and either every status or accepted submissions only.
        const jobs = database.collection('code-check.job');
        const beforeRefresh = await jobs.countDocuments();
        await h.get('system', tid); await h.get('system', tid);
        assert.equal(await jobs.countDocuments(), beforeRefresh);
        contest.pids.push(200);
        const cProgram = 'int sum(int new){int class=0;for(int i=0;i<new;i++){class+=i*i;}return class;}';
        const cppProgram = cProgram.replace(/\bnew\b/g, 'count').replace(/\bclass\b/g, 'total');
        await collection.insertMany([
            { _id: id(15), uid: 2, code: cProgram, lang: 'c.gcc', status: 1 },
            { _id: id(16), uid: 3, code: cppProgram, lang: 'cc.17', status: 1 },
            { _id: id(17), uid: 4, code: otherCode, lang: 'c', status: 2 },
            { _id: id(18), uid: 5, code: cpp, lang: 'cpp' },
        ].map((record) => ({ ...record, domainId: 'system', contest: tid, pid: 200 })));
        await assert.rejects(h.post('system', tid, 9, 999), Denied);
        await assert.rejects(h.get('system', tid, batchedJob._id, 1, 'all', 999), Denied);
        await h.get('system', tid, batchedJob._id, 1, 'all', 200);
        assert.equal(h.response.body.count, 0);
        await h.post('system', tid, 5, 200, 'accepted');
        let selectedJob: any = await jobs.findOne({ active: true });
        assert.deepEqual(selectedJob.pids, [200]);
        assert.equal(selectedJob.submissionScope, 'accepted');
        assert.equal(selectedJob.minTokens, 5);
        const cancel = handler('contest_code_check_cancel');
        await cancel.prepare('system', tid);
        await assert.rejects(cancel.post('other', tid, selectedJob._id), Denied);
        await assert.rejects(cancel.post('system', otherTid, selectedJob._id), Denied);
        await cancel.post('system', tid, selectedJob._id);
        await cancel.post('system', tid, selectedJob._id);
        selectedJob = await jobs.findOne({ _id: selectedJob._id });
        assert.equal(selectedJob.status, 'cancelled');
        assert.equal(selectedJob.active, false);
        tick!();
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(await database.collection('code-check.source').countDocuments({ jobId: selectedJob._id }), 0);

        await h.post('system', tid, 5, 200, 'accepted');
        tick!();
        const acceptedDeadline = Date.now() + 30000;
        let acceptedJob: any;
        do {
            await new Promise((resolve) => setTimeout(resolve, 100));
            acceptedJob = await jobs.findOne({ contestId: tid }, { sort: { createdAt: -1 } });
        } while (acceptedJob.active && Date.now() < acceptedDeadline);
        assert.equal(acceptedJob.status, 'complete');
        assert.equal(acceptedJob.total, 2);
        const acceptedSources = await database.collection('code-check.source').find({ jobId: acceptedJob._id }).toArray();
        assert.deepEqual(new Set(acceptedSources.map((record) => record.id)), new Set([id(15).toHexString(), id(16).toHexString()]));
        await h.get('system', tid, acceptedJob._id, 1, 'all', 200);
        assert.equal(h.response.body.count, 1);
        const acceptedPair = h.response.body.rows[0];
        assert.equal(acceptedPair.language, 'c-cpp');
        assert.equal(acceptedPair.similarity, 1);
        await detail.get('system', tid, acceptedPair._id);
        assert.deepEqual(new Set([detail.response.body.first.lang, detail.response.body.second.lang]), new Set(['c.gcc', 'cc.17']));
        await h.get('system', tid, acceptedJob._id, 1, 'all', 100);
        assert.equal(h.response.body.count, 0);
        await cancel.post('system', tid, acceptedJob._id);
        assert.equal((await jobs.findOne({ _id: acceptedJob._id }))!.status, 'complete');

        // A second PM2 process receives cancellation through MongoDB. A hanging
        // analysis worker must stop before the job becomes idle.
        fixtureDirectory = await mkdtemp(path.join(os.tmpdir(), 'code-check-cancel-test-'));
        const marker = path.join(fixtureDirectory, 'heartbeat');
        // A separate standalone addon root gives the worker its own executable.
        const { cp } = await import('node:fs/promises');
        const fakeAddon = path.join(fixtureDirectory, 'contest-code-check');
        await cp(path.join(__dirname, '../engine/tokens'), path.join(fakeAddon, 'engine/tokens'), { recursive: true });
        for (const file of ['index.js', 'runtime.js', 'package.json']) await cp(path.join(__dirname, '..', file), path.join(fakeAddon, file));
        await writeFile(path.join(fakeAddon, 'token-worker.js'), `const fs=require('node:fs');setInterval(()=>fs.writeFileSync(${JSON.stringify(marker)},String(Date.now())),10);`);
        let applyHanging: Function;
        (Module as any)._load = function (name: string, ...args: any[]) {
            return name === 'hydrooj' ? facade : originalLoad.call(this, name, ...args);
        };
        try { applyHanging = require(path.join(fakeAddon, 'index.js')).apply; }
        finally { (Module as any)._load = originalLoad; }
        let workerTick: Function;
        const workerRoutes = new Map<string, any>();
        const receiverRoutes = new Map<string, any>();
        const workerContext = (map: Map<string, any>, onTick: (fn: Function) => void) => ({
            Route: (name: string, _url: string, Class: any) => map.set(name, Class),
            on() {}, inject: async (_: any, callback: Function) => callback(),
            effect: (callback: Function) => disposers.push(callback()),
            setInterval: onTick, logger: { warn() {}, error() {} },
        });
        await applyHanging!(workerContext(workerRoutes, (fn) => { workerTick = fn; }), { timeoutSeconds: 30 });
        await applyHanging!(workerContext(receiverRoutes, () => {}), { timeoutSeconds: 30 });
        const producer = new (workerRoutes.get('contest_code_check'))(); producer.user = user(2);
        await producer.prepare('system', tid);
        await producer.post('system', tid, 15, 200, 'all');
        let stoppingJob: any = await jobs.findOne({ active: true });
        workerTick!();
        const markerDeadline = Date.now() + 10000;
        while (!existsSync(marker) && Date.now() < markerDeadline) await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(existsSync(marker), true);
        assert.equal((await jobs.findOne({ _id: stoppingJob._id }))!.total, 4);
        const savedPair: any = await database.collection('code-check.pair').findOne({ jobId: acceptedJob._id });
        await database.collection('code-check.pair').insertOne({ ...savedPair, _id: new ObjectId(), jobId: stoppingJob._id });
        const receiver = new (receiverRoutes.get('contest_code_check_cancel'))(); receiver.user = user(2);
        await receiver.prepare('system', tid);
        await receiver.post('system', tid, stoppingJob._id);
        const cancelDeadline = Date.now() + 5000;
        do {
            await new Promise((resolve) => setTimeout(resolve, 50));
            stoppingJob = await jobs.findOne({ _id: stoppingJob._id });
        } while (stoppingJob.active && Date.now() < cancelDeadline);
        assert.equal(stoppingJob.status, 'cancelled');
        assert.equal(stoppingJob.resultCount, 1);
        const stoppedHeartbeat = await readFile(marker, 'utf8');
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(await readFile(marker, 'utf8'), stoppedHeartbeat);
        await producer.get('system', tid, stoppingJob._id);
        assert.equal(producer.response.body.rows.length, 1);
        const jobCount = await jobs.countDocuments();
        workerTick!(); workerTick!();
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(await jobs.countDocuments(), jobCount);
        assert.equal((await jobs.findOne({ _id: stoppingJob._id }))!.status, 'cancelled');
    } finally {
        disposers.forEach((dispose) => dispose());
        if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true });
        await database.dropDatabase();
        await client.close();
    }
});
