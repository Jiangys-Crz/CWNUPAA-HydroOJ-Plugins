import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import nunjucks from 'nunjucks';
import { expandPracticeCategories } from '../lib/practice-categories';
import { choosePracticeProblem, installPracticeLucky } from '../lib/practice-lucky';
import { PROBLEM_RATING_VERSION } from '../lib/problem-rating';

const rated = (docId: number, difficulty: number) => ({
    docId, difficulty, problemRating: { version: PROBLEM_RATING_VERSION },
});

test('lucky recommendations draw from the entire inclusive window, then only the nearest tied tier', () => {
    const pool = [rated(1, 999), rated(2, 1000), rated(3, 1200), rated(4, 1400), rated(5, 1401)];
    for (const [random, id] of [[0, 2], [.5, 3], [.9999, 4]]) {
        assert.equal(choosePracticeProblem(pool, 1200, () => random)?.docId, id);
    }
    const fallback = [rated(10, 1400), rated(11, 2000), rated(12, 2100)];
    assert.equal(choosePracticeProblem(fallback, 1700, () => .999)?.docId, 11);
    assert.equal(choosePracticeProblem(fallback, 1700, () => 0)?.docId, 10);
    assert.equal(choosePracticeProblem([{ ...rated(1, 1500), problemRating: { version: 'old' } }, rated(2, 0)], 1000), null);
});

test('the native lucky route respects AC history, visibility, plugin and query filters', async () => {
    const server = await MongoMemoryServer.create();
    const client = new MongoClient(server.getUri());
    try {
        await client.connect();
        const db = client.db('practice');
        const problems = db.collection<any>('document');
        const statuses = db.collection<any>('document.status');
        const records = db.collection<any>('record');
        const pretest = new ObjectId('000000000000000000000000');
        const generate = new ObjectId('000000000000000000000001');
        const options = {
            ProblemModel: {
                count: (domainId: string, filter: any) => problems.countDocuments({ domainId, ...filter }),
                getMulti: (domainId: string, filter: any) => problems.find({ domainId, ...filter }),
                getMultiStatus: (domainId: string, filter: any) => statuses.find({ domainId, ...filter }),
            },
            RecordModel: { coll: records, RECORD_PRETEST: pretest, RECORD_GENERATE: generate },
            PRIV: { PRIV_USER_PROFILE: 1 }, STATUS: { STATUS_ACCEPTED: 1 },
            getRatingState: (source: any) => source,
        };
        let hook!: (handler: any) => void;
        installPracticeLucky({ on: (event: string, listener: typeof hook) => {
            assert.equal(event, 'handler/before/ProblemRandom#get');
            hook = listener;
        } }, options);
        const documents = Array.from({ length: 18 }, (_, j) => ({
            ...rated(j + 1, 1600), domainId: 'system', hidden: false, pid: 'P' + (j + 1),
            title: '路径[1]', tag: ['背包', '编号' + (j + 1)], sort: 'AC.1-' + j,
        }));
        Object.assign(documents[3], { hidden: true });
        Object.assign(documents[4], { _problemDuplicateArchive: { keeperDocId: 1 } });
        Object.assign(documents[5], { pluginRestricted: true });
        Object.assign(documents[6], { problemRating: { version: 'legacy' } });
        Object.assign(documents[7], { difficulty: 0 });
        Object.assign(documents[8], { tag: ['图论', '编号9'] });
        Object.assign(documents[9], { title: '别的题' });
        Object.assign(documents[10], { sort: 'ACX1-0' });
        Object.assign(documents[11], { difficulty: 1700 });
        Object.assign(documents[12], { difficulty: 1000 });
        await problems.insertMany(documents);
        await statuses.insertOne({ domainId: 'system', uid: 7, docId: 1, status: 1 }); // Migrated AC with no record.
        const record = { domainId: 'system', uid: 7, status: 1 };
        await records.insertMany([
            { ...record, pid: 2 }, { ...record, pid: 3, contest: new ObjectId() }, // Includes historical contest AC.
            { ...record, pid: 14, contest: pretest }, { ...record, pid: 14, contest: generate },
            { ...record, pid: 15, input: [] }, { ...record, pid: 16, files: { hack: 'target.in' } },
            { ...record, pid: 15, input: '' }, { ...record, pid: 18, status: 2, contest: new ObjectId() },
            { ...record, pid: 17, disqualified: true }, { ...record, pid: 18, canceled: true },
            { ...record, pid: 14, uid: 8 }, { ...record, pid: 14, domainId: 'other' },
            { ...record, pid: 16, hackTarget: new ObjectId() },
        ]);
        const raw = 'category:动态规划 namespace:竞赛 difficulty:1600 路径[1]';
        let fail = false;
        const make = (q: string, domain = 'system', guest = false, unrated = false): any => ({
            args: { q }, domain: { _id: domain, namespaces: { 竞赛: 'AC.1' } },
            user: { _id: guest ? 0 : 7, hasPriv: () => !guest, _dudoc: { ratedCount: unrated ? 0 : 4, rating: unrated ? 0 : 1600 } },
            get: () => 'native',
            ctx: { parallel: async (event: string, query: any, handler: any) => {
                assert.equal(event, 'problem/list');
                expandPracticeCategories(query);
                (query.$and ||= []).push({ pluginRestricted: { $ne: true } });
                handler.queryContext.fail = fail;
            } },
            response: { addHeader() {} },
            url: (name: string, opts: any) => name==='problem_detail' ? '/p/'+opts.pid : [name, opts],
        });
        const request = async (h: any) => { hook(h); await h.get(); return h.response; };
        const filtered = await request(make(raw));
        assert.ok([14, 15, 16, 17, 18].includes(Number(filtered.body.pid.slice(1))));
        for (const id of [14, 15, 16, 17, 18]) {
            const res = await request(make('namespace:竞赛 category:动态规划 rating:1600 P'+id));
            assert.equal(res.redirect, '/p/P'+id);
        }
        for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
            const res = await request(make(raw+' category:编号'+id));
            assert.equal(res.template, 'practice_lucky_empty.html');
        }
        assert.equal((await request(make('', 'system', false, true))).redirect, '/p/P13');
        const guest = await request(make(raw, 'system', true));
        assert.deepEqual(guest.redirect, ['user_login', { query: { redirect: ['problem_random', { query: { q: raw } }] } }]);
        const other = make(raw, 'other');
        hook(other);
        assert.equal(other.get(), 'native');
        fail = true;
        assert.equal((await request(make(''))).template, 'practice_lucky_empty.html');
    } finally {
        await client.close();
        await server.stop();
    }
});

test('lucky sidebar keeps the current filter across login and other domains', () => {
    const dir = path.resolve(__dirname, '../templates');
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(dir), { autoescape: true });
    function render(domain: string, guest: boolean) {
        return env.render('partials/problem_lucky.html', {
            handler: { domain: { _id: domain }, user: { hasPriv: () => !guest } }, PRIV: { PRIV_USER_PROFILE: 1 },
            qs: 'difficulty:1600', _: (s: string) => s,
            url: (name: string, opts: any) => name + '?' + new URLSearchParams(opts?.query || {}).toString(),
        });
    }
    assert.match(render('system', true), /user_login\?redirect=problem_random%3Fq%3Ddifficulty%253A1600/);
    assert.match(render('system', false), /problem_random\?q=difficulty%3A1600/);
    assert.doesNotMatch(render('other', true), /user_login|未通过/);
});
