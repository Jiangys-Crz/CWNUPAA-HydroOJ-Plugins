import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';
import { MongoClient, ObjectId } from 'mongodb';
import { ARCHIVE_FIELD, fingerprint } from '../lib/similarity';
import { statement } from './fixtures';

test('Mongo integration: permissions, reversible decisions, cancellation, restart and automatic next-pair navigation', {
    skip: !process.env.PROBLEM_DUPLICATE_TEST_MONGO, timeout: 90000,
}, async () => {
    const client = await MongoClient.connect(process.env.PROBLEM_DUPLICATE_TEST_MONGO!);
    const database = client.db(`problem_duplicate_test_${Date.now()}`);
    const routes = new Map<string, any>(); const events = new Map<string, Function>(); const disposers: Function[] = [];
    let tick: Function;
    class Denied extends Error {}
    class Handler {
        user: any; response: any = { body: {}, addHeader() {} };
        checkPriv(priv: number) { if (!this.user.hasPriv(priv)) throw new Denied(); }
        renderTitle(name: string) { return name; }
        async limitRate() {}
        url(name: string, args: any = {}) { return `/${name}/${args.pairId || args.jobId || ''}?${new URLSearchParams(args.query || {})}`; }
    }
    const facade = { Handler, ObjectId, db: database, DocumentModel: { TYPE_PROBLEM: 10 },
        PRIV: { PRIV_USER_PROFILE: 4, PRIV_EDIT_SYSTEM: 1 }, Schema: require('schemastery'),
        BadRequestError: Denied, NotFoundError: Denied, CreateError: () => Denied,
        param: () => (_: any, _name: string, descriptor: any) => descriptor,
        Types: { ObjectId: [], PositiveInt: [], Int: [], Range: () => [] } };
    const originalLoad = (Module as any)._load;
    (Module as any)._load = function (name: string, ...args: any[]) { return name === 'hydrooj' ? facade : originalLoad.call(this, name, ...args); };
    let plugin: any;
    try { plugin = require('../index.js'); } finally { (Module as any)._load = originalLoad; }
    const handler = (name: string, priv = 5) => {
        const h = new (routes.get(name))(); h.user = { _id: 1, hasPriv: (value: number) => (priv & value) === value }; return h;
    };
    const docs = database.collection('document'); const jobs = database.collection('problem-duplicate.job'); const pairs = database.collection('problem-duplicate.pair');
    const document = (docId: number, title = '数列求和', content: any = statement, extra: any = {}) => ({
        _id: new ObjectId(), domainId: 'system', docType: 10, docId, title, content, hidden: false, html: false,
        owner: 2, data: [{ name: 'test.in' }], additional_file: [{ name: 'image.png' }], nSubmit: 3, ...extra,
    });
    const wait = async (jobId: any) => {
        const deadline = Date.now() + 30000; let job: any;
        do { await new Promise((resolve) => setTimeout(resolve, 30)); job = await jobs.findOne({ _id: jobId }); } while (job.active && Date.now() < deadline);
        assert.equal(job.active, false); return job;
    };
    const launch = async (domainId = 'system') => {
        const h = handler('problem_duplicate'); await h.post(domainId, 60);
        const job = await jobs.findOne({ domainId, active: true }); return job!;
    };
    try {
        await plugin.apply({ Route: (name: string, _url: string, Class: any) => routes.set(name, Class),
            on: (name: string, cb: Function) => events.set(name, cb), inject: async (_: any, cb: Function) => cb(),
            effect: (cb: Function) => disposers.push(cb()), setInterval: (cb: Function) => { tick = cb; }, logger: { error() {} } });
        for (const route of routes.keys()) {
            await assert.rejects(handler(route, 4).prepare(), Denied); // Domain admin/teacher.
            await assert.rejects(handler(route, 0).prepare(), Denied); // Anonymous.
            await assert.rejects(handler(route, 1).prepare(), Denied); // No user profile.
            await handler(route).prepare();
        }
        await docs.insertMany([document(1), document(2, '整数数列求和', statement, { hidden: true }), document(3, '最短路径'),
            document(4, '数列求和', '@[PDF](file://statement.pdf)'), document(5, '数列求和', statement, { domainId: 'other' })]);
        const original = await docs.findOne({ domainId: 'system', docId: 2 });
        await database.collection('record').insertOne({ domainId: 'system', pid: 2, code: 'source' });
        await database.collection('document.status').insertOne({ domainId: 'system', docType: 10, docId: 2, uid: 2, accept: true });
        await docs.insertOne({ domainId: 'system', docType: 30, docId: new ObjectId(), pids: [1, 2] });
        await docs.insertOne({ domainId: 'system', docType: 40, docId: 10, dag: [{ pids: [2] }] });
        const main = handler('problem_duplicate');
        await Promise.all([main.post('system', 60), main.post('system', 60)]);
        assert.equal(await jobs.countDocuments({ active: true }), 1);
        const job = await jobs.findOne({ active: true });
        await main.get('system'); // GET cannot start the task.
        assert.equal((await jobs.findOne({ _id: job!._id }))!.status, 'queued');
        await tick!();
        const finished = await wait(job!._id);
        assert.equal(finished.status, 'complete'); assert.equal(finished.total, 4); assert.equal(finished.skipped, 1); assert.equal(finished.comparisons, 6);
        assert.equal(finished.resultCount, 1);
        const pair = await pairs.findOne({ jobId: job!._id }); assert.ok(pair);
        assert.equal(pair!.similarity, 1); assert.equal(pair!.firstDocId, 1); assert.equal(pair!.secondDocId, 2);
        await assert.rejects(main.get('other', job!._id), Denied);
        await assert.rejects(handler('problem_duplicate_status').get('other', job!._id), Denied);
        const detail = handler('problem_duplicate_detail');
        await detail.get('system', pair!._id); assert.equal(detail.response.body.pair.fresh, true);
        await assert.rejects(detail.get('other', pair!._id), Denied);
        await detail.post('system', pair!._id, 'first');
        assert.equal(detail.response.redirect, detail.url('problem_duplicate', { query: { jobId: job!._id } }));
        await detail.post('system', pair!._id, 'first'); // Repeat POST is idempotent.
        const archived = await docs.findOne({ domainId: 'system', docId: 2 });
        assert.ok(archived![ARCHIVE_FIELD]); assert.equal(archived!.hidden, original!.hidden);
        assert.deepEqual(archived!.data, original!.data); assert.deepEqual(archived!.additional_file, original!.additional_file);
        assert.equal(await database.collection('record').countDocuments({ pid: 2 }), 1);
        assert.equal(await database.collection('document.status').countDocuments({ docId: 2 }), 1);
        assert.equal(await docs.countDocuments({ docType: 30, pids: 2 }), 1);
        assert.equal(await docs.countDocuments({ docType: 40, 'dag.pids': 2 }), 1);
        const query: any = { $and: [{ title: /求和/ }] }; events.get('problem/list')!(query);
        assert.equal(await docs.countDocuments({ domainId: 'system', docType: 10, ...query }), 2);
        const recycle = handler('problem_duplicate_recycle'); await recycle.get('system'); assert.equal(recycle.response.body.count, 1);
        await assert.rejects(recycle.post('other', archived!._id), Denied);
        await recycle.post('system', archived!._id); assert.equal((await docs.findOne({ _id: archived!._id }))![ARCHIVE_FIELD], undefined);
        assert.equal((await pairs.findOne({ _id: pair!._id }))!.restoredBy, 1);

        const secondJob = await launch(); await tick!(); await wait(secondJob._id);
        const secondPair = await pairs.findOne({ jobId: secondJob._id });
        await detail.post('system', secondPair!._id, 'both');
        const thirdJob = await launch(); await tick!(); await wait(thirdJob._id);
        assert.equal((await pairs.findOne({ jobId: thirdJob._id }))!.decision, 'both');
        assert.equal(await docs.countDocuments({ [ARCHIVE_FIELD]: { $exists: true } }), 0);
        // Exact changes to title/body invalidate old choices, even if normalized
        // similarity remains high. Restore does not recycle a changed statement.
        await docs.updateOne({ docId: 2, domainId: 'system', docType: 10 }, { $set: { content: `${statement}\n补充说明：整数范围如上。` } });
        const fourthJob = await launch(); await tick!(); await wait(fourthJob._id);
        const fourthPair = await pairs.findOne({ jobId: fourthJob._id }); assert.equal(fourthPair!.decision, 'pending');
        await docs.updateOne({ docId: 1, domainId: 'system', docType: 10 }, { $set: { title: '数列求和（修订）' } });
        await assert.rejects(detail.post('system', fourthPair!._id, 'second'), /已修改/);
        assert.equal(await docs.countDocuments({ [ARCHIVE_FIELD]: { $exists: true } }), 0);
        const fifthJob = await launch(); await tick!(); await wait(fifthJob._id);
        const fifthPair = await pairs.findOne({ jobId: fifthJob._id });
        const decisions = await Promise.allSettled([detail.post('system', fifthPair!._id, 'second'), detail.post('system', fifthPair!._id, 'first')]);
        assert.equal(decisions.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal(await docs.countDocuments({ [ARCHIVE_FIELD]: { $exists: true } }), 1);
        await recycle.post('system', (await docs.findOne({ [ARCHIVE_FIELD]: { $exists: true } }))!._id);
        const cancelJob = await launch(); await handler('problem_duplicate_cancel').post('system', cancelJob._id);
        assert.equal((await wait(cancelJob._id)).status, 'cancelled');
        const runningJob = await launch(); const running = tick!();
        await new Promise((resolve) => setTimeout(resolve, 10));
        await handler('problem_duplicate_cancel').post('system', runningJob._id); await running;
        assert.equal((await wait(runningJob._id)).status, 'cancelled');
        // Simulate an interrupted PM2 worker and ensure subsequent jobs work.
        const interrupted = await launch();
        await jobs.updateOne({ _id: interrupted._id }, { $set: { status: 'running', owner: 'dead', leaseUntil: new Date(0) } });
        await tick!(); assert.equal((await wait(interrupted._id)).status, 'failed');
        const tooLarge = await launch('other'); await tick!(); assert.equal((await wait(tooLarge._id)).total, 1);
        const bank: any = { user: main.user, response: { template: 'problem_main.html', body: {} } };
        events.get('handler/after')!(bank); assert.equal(bank.response.body.duplicateAllowed, true);
        bank.user = handler('problem_duplicate', 4).user; events.get('handler/after')!(bank); assert.equal(bank.response.body.duplicateAllowed, false);

        // Exercise navigation on an existing complete report, independent of
        // rerunning the similarity engine. IDs/order intentionally differ from
        // insertion order, and >50 stale pairs exercise batched validation.
        const navigationJobId = new ObjectId(); const differentJobId = new ObjectId();
        await jobs.insertOne({ _id: navigationJobId, domainId: 'system', status: 'complete', active: false });
        const navigationDocs = Array.from({ length: 12 }, (_, i) => document(1001 + i));
        await docs.insertMany(navigationDocs);
        const snapshots = navigationDocs.map((doc) => ({ ...doc, _id: new ObjectId(), id: doc._id.toHexString(),
            jobId: navigationJobId, fingerprint: fingerprint(doc) }));
        await database.collection('problem-duplicate.source').insertMany(snapshots);
        const navigationPair = (a: number, b: number, similarity: number, titleSimilarity: number, extra: any = {}) => ({
            _id: new ObjectId(), domainId: 'system', jobId: navigationJobId, similarity, titleSimilarity, decision: 'pending',
            firstId: snapshots[a].id, secondId: snapshots[b].id, firstFingerprint: snapshots[a].fingerprint, secondFingerprint: snapshots[b].fingerprint,
            firstDocId: snapshots[a].docId, secondDocId: snapshots[b].docId, firstTitle: snapshots[a].title, secondTitle: snapshots[b].title,
            firstLanguage: 'default', secondLanguage: 'default', reviewKey: new ObjectId().toHexString(), ...extra,
        });
        const wrap = navigationPair(10, 11, 1, 1);
        const current = navigationPair(0, 1, 1, 0.99);
        const overlapping = navigationPair(1, 2, 1, 0.985);
        const changed = navigationPair(8, 9, 1, 0.982);
        const resolved = navigationPair(2, 3, 1, 0.981, { decision: 'both' });
        const next = navigationPair(0, 2, 1, 0.98);
        const nextAfterBoth = navigationPair(3, 4, 0.97, 1);
        const foreignDomain = navigationPair(5, 6, 1, 0.983, { domainId: 'other' });
        const foreignJob = navigationPair(5, 6, 1, 0.983, { jobId: differentJobId });
        const missing = Array.from({ length: 70 }, () => navigationPair(6, 7, 1, 0.984));
        await pairs.insertMany([nextAfterBoth, next, resolved, current, changed, overlapping, wrap, foreignDomain, foreignJob, ...missing]);
        await docs.deleteOne({ _id: navigationDocs[7]._id });
        await docs.updateOne({ _id: navigationDocs[9]._id }, { $set: { content: `${statement}（已修改）` } });
        const navigation = handler('problem_duplicate_detail');
        await navigation.post('system', current._id, 'first');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate_detail', { pairId: next._id }));
        assert.equal((await pairs.findOne({ _id: next._id }))!.decision, 'pending'); // Navigation performs no decision.
        await navigation.get('system', next._id); assert.equal(navigation.response.body.pair.fresh, true);
        await navigation.post('system', current._id, 'first'); // Repeated old POST cannot apply its choice to the next pair.
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate_detail', { pairId: next._id }));
        assert.equal((await pairs.findOne({ _id: next._id }))!.decision, 'pending');
        const staleAttempt = handler('problem_duplicate_detail');
        await assert.rejects(staleAttempt.post('system', changed._id, 'both'), /已修改/);
        assert.equal(staleAttempt.response.redirect, undefined);
        assert.equal((await pairs.findOne({ _id: changed._id }))!.decision, 'pending');
        await navigation.post('system', next._id, 'both');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate_detail', { pairId: nextAfterBoth._id }));
        await navigation.post('system', nextAfterBoth._id, 'second');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate_detail', { pairId: wrap._id }));
        assert.ok((await docs.findOne({ _id: navigationDocs[3]._id }))![ARCHIVE_FIELD]);
        await navigation.post('system', wrap._id, 'both');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate', { query: { jobId: navigationJobId } }));
        assert.equal((await pairs.findOne({ _id: foreignDomain._id }))!.decision, 'pending');
        assert.equal((await pairs.findOne({ _id: foreignJob._id }))!.decision, 'pending');

        // Exact score ties follow the same ObjectId ascending order as the
        // list. A pair before the current one is visited only after wrapping.
        const tieJobId = new ObjectId();
        await jobs.insertOne({ _id: tieJobId, domainId: 'system', status: 'complete', active: false });
        await database.collection('problem-duplicate.source').insertMany(snapshots.slice(5, 7).map((source) => ({ ...source, _id: new ObjectId(), jobId: tieJobId })));
        const tie1 = navigationPair(5, 6, 1, 1, { jobId: tieJobId, _id: new ObjectId('000000000000000000000001') });
        const tie2 = navigationPair(5, 6, 1, 1, { jobId: tieJobId, _id: new ObjectId('000000000000000000000002') });
        const tie3 = navigationPair(5, 6, 1, 1, { jobId: tieJobId, _id: new ObjectId('000000000000000000000003') });
        await pairs.insertMany([tie3, tie1, tie2]);
        await navigation.post('system', tie2._id, 'both');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate_detail', { pairId: tie3._id }));
        await navigation.post('system', tie3._id, 'both');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate_detail', { pairId: tie1._id }));
        await navigation.post('system', tie1._id, 'both');
        assert.equal(navigation.response.redirect, navigation.url('problem_duplicate', { query: { jobId: tieJobId } }));
    } finally {
        disposers.forEach((dispose) => dispose());
        await database.dropDatabase(); await client.close();
    }
});
