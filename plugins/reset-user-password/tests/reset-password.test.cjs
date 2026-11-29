const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { Script } = require('node:vm');
const { buildSync } = require('esbuild');
const Schema = require('schemastery');

const bundled = buildSync({
    entryPoints: [path.join(__dirname, '..', 'index.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['hydrooj'],
}).outputFiles[0].text;
const loadPlugin = new Script(`(function(require, module, exports) { ${bundled}\n})`).runInThisContext();

class UserNotFoundError extends Error {
    constructor(uid) {
        super(`User ${uid} not found`);
    }
}

function harness(setPassword) {
    const pluginModule = { exports: {} };
    loadPlugin((name) => {
        assert.equal(name, 'hydrooj');
        return { Schema, UserModel: { setPassword }, UserNotFoundError };
    }, pluginModule, pluginModule.exports);
    let script;
    pluginModule.exports.apply({
        addScript: (name, description, validate, run) => {
            assert.equal(name, 'resetPassword');
            assert.match(description, /123456/);
            script = { validate, run };
        },
    });
    const reports = [];
    return {
        reports,
        run: async (args) => script.run(script.validate(args), (data) => reports.push(data)),
    };
}

test('resets only the supplied UID through the native password API and reports success', async () => {
    const calls = [];
    const h = harness(async (...args) => {
        calls.push(args);
        return { _id: 42, uname: 'student' };
    });
    assert.equal(await h.run({ uid: 42 }), true);
    assert.deepEqual(calls, [[42, '123456']]);
    assert.equal(h.reports.length, 1);
    assert.match(h.reports[0].message, /student.*42.*123456/);
});

test('rejects missing, nonnumeric, fractional, guest and unsafe UIDs before any write', async () => {
    const h = harness(async () => assert.fail('invalid UID must not change a password'));
    const invalid = [
        {}, null, 42,
        ...[null, '42', true, 0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
            .map((uid) => ({ uid })),
    ];
    await Promise.all(invalid.map((args) => assert.rejects(h.run(args))));
    assert.deepEqual(h.reports, []);
});

test('reports a nonexistent user as a failure without reporting success', async () => {
    const h = harness(async () => null);
    await assert.rejects(h.run({ uid: 42 }), UserNotFoundError);
    assert.deepEqual(h.reports, []);
});

test('propagates password storage failures without reporting success', async () => {
    const failure = new Error('password storage failed');
    const h = harness(async () => { throw failure; });
    await assert.rejects(h.run({ uid: 42 }), (error) => error === failure);
    assert.deepEqual(h.reports, []);
});
