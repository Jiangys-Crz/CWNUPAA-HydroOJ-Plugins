const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loadNativeStatements({ hydro, bookletPdf }) {
    const filename = path.resolve(__dirname, '../src/native-statements.ts');
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = module.paths;
    const original = mod.require.bind(mod);
    mod.require = request => {
        if (request === 'hydrooj') return hydro;
        if (request === './booklet-pdf') return bookletPdf;
        return original(request);
    };
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    mod._compile(outputText, filename);
    return mod.exports;
}

function makeEnv({ failRollback = false } = {}) {
    // Store problems in a fake DB where setStatements updates DB without mutating caller snapshots.
    const db = new Map([
        [1, { docId: 1, domainId: 'system', statements: [{ lang: 'zh', name: 'problem.zh.md', content: 'old A' }], files: new Set() }],
        [2, { docId: 2, domainId: 'system', statements: [{ lang: 'zh', name: 'problem.zh.md', content: 'old B' }], files: new Set() }],
    ]);
    let setCalls = 0;
    const ProblemModel = {
        async get(domainId, docId) {
            const row = db.get(docId);
            if (!row || row.domainId !== domainId) return null;
            return { docId: row.docId, domainId: row.domainId, content: JSON.stringify(row.statements) };
        },
        async getStatements(pdoc) {
            // Mirrors Hydro fallback when statements live on pdoc.content (stale if pdoc isn't reloaded).
            return JSON.parse(pdoc.content);
        },
        async addAdditionalFile(_domainId, docId, filename) {
            db.get(docId).files.add(filename);
        },
        async setStatements(_domainId, docId, entries) {
            setCalls++;
            if (failRollback && setCalls > 2) throw new Error('rollback write failed');
            db.get(docId).statements = structuredClone(entries);
        },
        async delAdditionalFile(_domainId, docId, filename) {
            db.get(docId).files.delete(filename);
        },
    };
    const hydro = {
        FileLimitExceededError: class extends Error {},
        ProblemIsReferencedError: class extends Error {},
        PERM: { PERM_EDIT_PROBLEM: 1, PERM_EDIT_PROBLEM_SELF: 2 },
        PRIV: { PRIV_EDIT_SYSTEM: 1 },
        ProblemModel,
    };
    const bookletPdf = {
        async extractProblemPdf() { return Buffer.from('%PDF-1.4'); },
    };
    const mod = loadNativeStatements({ hydro, bookletPdf });
    const staleSnapshots = [1, 2].map(id => ({
        docId: id,
        domainId: 'system',
        content: JSON.stringify(db.get(id).statements),
    }));
    const handler = {
        user: { _id: 1, hasPriv: () => true },
        ctx: { setting: { get: () => 1000 } },
    };
    return { db, mod, staleSnapshots, handler };
}

test('installStatements reloads problem docs before rolling back and deleting new PDFs on commit failure', async () => {
    const { db, mod, staleSnapshots, handler } = makeEnv();
    await assert.rejects(
        () => mod.installStatements(
            handler,
            staleSnapshots,
            {},
            { 1: { start: 1, end: 1 }, 2: { start: 2, end: 2 } },
            'booklet-new.pdf',
            async () => {},
            async () => { throw new Error('manifest commit failed'); },
        ),
        /manifest commit failed/,
    );
    for (const id of [1, 2]) {
        const row = db.get(id);
        assert.equal(row.statements.length, 1);
        assert.equal(row.statements[0].name, 'problem.zh.md', 'original statement must be restored');
        assert.equal(row.files.has('booklet-new.pdf'), false, 'orphaned new PDF must be removed after rollback');
    }
});

test('removeUnusedStatementFile reloads DB and keeps PDF if rollback failed to restore statements', async () => {
    const { db, mod, staleSnapshots, handler } = makeEnv({ failRollback: true });
    await assert.rejects(
        () => mod.installStatements(
            handler,
            staleSnapshots,
            {},
            { 1: { start: 1, end: 1 }, 2: { start: 2, end: 2 } },
            'booklet-new.pdf',
            async () => {},
            async () => { throw new Error('manifest commit failed'); },
        ),
        /rollback write failed/,
    );
    for (const id of [1, 2]) {
        const row = db.get(id);
        assert.equal(row.statements[0].file, 'booklet-new.pdf', 'DB still references new PDF when rollback fails');
        assert.equal(row.files.has('booklet-new.pdf'), true, 'referenced PDF must NOT be deleted using stale snapshot');
    }
});

test('removeUnusedStatementFile deletes replaced PDF when given a stale pre-publish problem snapshot', async () => {
    const { db, mod, staleSnapshots } = makeEnv();
    db.get(1).files.add('booklet-old.pdf');
    db.get(1).statements = [{ lang: 'zh', name: 'problem.zh.pdf', file: 'booklet-old.pdf' }];
    const staleBeforeRepublish = { docId: 1, domainId: 'system', content: JSON.stringify(db.get(1).statements) };
    // Simulate successful republish updating DB to booklet-new.pdf
    db.get(1).statements = [{ lang: 'zh', name: 'problem.zh.pdf', file: 'booklet-new.pdf' }];
    await mod.removeUnusedStatementFile(staleBeforeRepublish, 'booklet-old.pdf', 1);
    assert.equal(db.get(1).files.has('booklet-old.pdf'), false, 'unused old PDF must be cleaned up after reload');
});
