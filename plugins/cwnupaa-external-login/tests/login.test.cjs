const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const esbuild = require('esbuild');

const source = fs.readFileSync(path.join(__dirname, '../index.ts'), 'utf8');
let state;
const user = (id, mail, uname, extra = {}) => ({
    _id: id, mail, uname, hasPriv: () => true,
    checkPassword: async (password) => { if (password !== 'local-secret') throw new Error('bad password'); },
    ...extra,
});
const normalize = (mail) => mail.trim().toLowerCase();
const model = {
    _handleMailLower: normalize,
    getByEmail: async (_, mail) => state.users.find((u) => normalize(u.mail) === normalize(mail)),
    getByUname: async (_, uname) => state.users.find((u) => u.uname.toLowerCase() === uname.toLowerCase()),
    getById: async (_, id) => state.users.find((u) => u._id === id),
    getMulti: (query) => ({
        limit() { return this; },
        toArray: async () => state.users.filter((u) => query.studentId && u.studentId === query.studentId),
    }),
    create: async (mail, uname) => {
        const id = 100 + state.users.length;
        state.users.push(user(id, mail, uname));
        state.creates++;
        return id;
    },
    setById: async (id, update) => { state.writes.push({ id, update }); Object.assign(state.users.find((u) => u._id === id), update); },
    setUname: async (id, uname) => {
        state.renames.push({id, uname});
        if (state.renameFailures-- > 0) throw Object.assign(new Error('duplicate'), {code: 11000});
        const account = state.users.find((u) => u._id === id);
        Object.assign(account, {uname, unameLower: uname.toLowerCase()});
        return account;
    },
    setPassword: async (id, password) => state.passwords.push({ id, password }),
};
const oauth = {
    get: async (platform, id) => state.bindings.find((b) => b.platform === platform && b.id === id)?.uid ?? null,
    list: async (uid) => state.bindings.filter((b) => b.uid === uid),
    coll: {
        createIndex: async (keys, options) => { state.index = { keys, options }; },
        findOneAndUpdate: async (query, update) => {
            if (state.raceOwner) return { ...query, uid: state.raceOwner };
            let binding = state.bindings.find((b) => b.platform === query.platform && b.id === query.id);
            if (!binding) {
                binding = { ...query, ...update.$setOnInsert };
                if (state.bindings.some((b) => b.platform === binding.platform && b.uid === binding.uid)) throw new Error('duplicate binding');
                state.bindings.push(binding);
            }
            return binding;
        },
    },
};
class Failure extends Error {}
const schema = { string: () => schema, boolean: () => schema, description: () => schema, role: () => schema, default: () => schema, object: () => schema };
class Service { constructor(ctx) { this.ctx = ctx; } }
const Context = { init: Symbol('init') };
const hydro = {
    Context, Service, Schema: schema, Handler: class {}, UserModel: model,
    DomainModel: { setUserInDomain: async (_, id, data) => state.domainWrites.push({ id, data }) },
    BlackListModel: { get: async () => state.blacklisted },
    ForbiddenError: Failure, ValidationError: Failure, BlacklistedError: Failure,
    PRIV: { PRIV_USER_PROFILE: 1, PRIV_EDIT_SYSTEM: 2 }, PERM: { PERM_ALL: 1 },
    SystemModel: { get: () => false },
    OplogModel: { log: async () => {} }, randomstring: () => `random${++state.randomCounter}`,
    TokenModel: { TYPE_WEBAUTHN: 'authn', get: async () => state.challenge, del: async () => { state.challenge = null; } },
    superagent: { post: (url) => {
        const request = {
            redirects(value) { assert.equal(value, 0); return this; },
            timeout(value) { assert.equal(value.deadline, 10000); return this; },
            set() { return this; },
            send(body) { state.requests.push({ url, body }); return this; },
            async catch(callback) {
                if (state.externalError) return callback(new Error('external verification failed'));
                return { body: { code: 200, data: state.external } };
            },
        };
        return request;
    } },
};
const sandbox = { module: { exports: {} }, URL, require: (name) => name === 'hydrooj' ? hydro : { verifyTFA: (_, code) => code === '654321' } };
vm.runInNewContext(esbuild.transformSync(source + '\nruntimeConfig.appKey = "test"; export { ensureUser, performPasswordLogin, performCodeLogin, safeRedirect, checkLoginOrigin };', { loader: 'ts', format: 'cjs' }).code, sandbox);
const api = sandbox.module.exports;
const handler = () => ({
    request: { ip: '127.0.0.1', body: {} }, args: { domainId: 'school' }, ctx: { oauth },
    context: { HydroContext: {} }, session: {}, response: {}, limitRate: async () => {},
});
const bind = (id, uid) => ({ platform: 'cwnupaa', id, uid });
beforeEach(() => {
    state = {
        randomCounter: 0, renames: [], renameFailures: 0, users: [user(7, 'old@example.com', 'old')], bindings: [], writes: [], passwords: [], domainWrites: [], requests: [], creates: 0,
        external: { userId: 42, email: 'new@example.com', userAccount: 'official', userName: 'nickname' },
    };
});

test('bound external ID keeps OJ ID when email and username change', async () => {
    state.bindings = [bind('42', 7)];
    const result = await api.ensureUser.call(handler(), state.external, 'verified-secret');
    assert.equal(result._id, 7); assert.equal(result.mail, 'new@example.com'); assert.equal(result.uname, 'official');
    assert.equal(result.mailLower, 'new@example.com'); assert.equal(result.unameLower, 'official');
    assert.equal(state.creates, 0); assert.equal(state.passwords[0].password, 'verified-secret');
});
test('without binding, matches email then persists external ID', async () => {
    state.external.email = 'old@example.com';
    const result = await api.ensureUser.call(handler(), state.external);
    assert.equal(result._id, 7); assert.equal(state.bindings[0].id, '42'); assert.equal(state.passwords.length, 0);
});
test('creates only when both ID and email have no match', async () => {
    const result = await api.ensureUser.call(handler(), state.external);
    assert.notEqual(result._id, 7); assert.equal(state.creates, 1); assert.equal(state.bindings[0].uid, result._id);
});
test('stale binding does not transfer to email owner', async () => {
    state.bindings = [bind('42', 999)]; state.external.email = 'old@example.com';
    await assert.rejects(api.ensureUser.call(handler(), state.external), /不存在/);
    assert.equal(state.writes.length, 0); assert.equal(state.creates, 0);
});
test('bound ID cannot take another users email', async () => {
    state.bindings = [bind('42', 7)]; state.users.push(user(8, 'new@example.com', 'other'));
    await assert.rejects(api.ensureUser.call(handler(), state.external), /邮箱已被/);
    assert.equal(state.writes.length, 0);
});
test('email matching cannot rebind an already linked OJ account', async () => {
    state.bindings = [bind('other-id', 7)]; state.external.email = 'old@example.com';
    await assert.rejects(api.ensureUser.call(handler(), state.external), /已绑定其他/);
    assert.equal(state.writes.length, 0);
});
test('username conflict renames previous owner and preserves both OJ IDs', async () => {
    state.bindings = [bind('42', 7)]; state.users.push(user(8, 'other@example.com', 'OFFICIAL'));
    const result = await api.ensureUser.call(handler(), state.external, 'verified-secret');
    assert.equal(result._id, 7); assert.equal(result.uname, 'official');
    assert.equal(state.users[1]._id, 8); assert.match(state.users[1].uname, /^oj_/);
    assert.equal(state.users[1].mail, 'other@example.com'); assert.equal(state.passwords[0].id, 7);
});
test('invalid ID and email cannot bind or write', async () => {
    for (const info of [{ ...state.external, userId: undefined }, { ...state.external, userId: ' ' }, { ...state.external, email: 'invalid' }]) {
        await assert.rejects(api.ensureUser.call(handler(), info));
    }
    assert.equal(state.bindings.length, 0); assert.equal(state.creates, 0);
});
test('banned account cannot be updated', async () => {
    state.bindings = [bind('42', 7)]; state.users[0].hasPriv = () => false;
    await assert.rejects(api.ensureUser.call(handler(), state.external));
    assert.equal(state.writes.length, 0); assert.equal(state.passwords.length, 0);
});
test('blacklisted email domain cannot be synced', async () => {
    state.bindings = [bind('42', 7)]; state.blacklisted = true;
    await assert.rejects(api.ensureUser.call(handler(), state.external)); assert.equal(state.writes.length, 0);
});
test('concurrent binding winner cannot be overwritten', async () => {
    state.external.email = 'old@example.com'; state.raceOwner = 8;
    await assert.rejects(api.ensureUser.call(handler(), state.external), /绑定冲突/); assert.equal(state.writes.length, 0);
});
test('external password verification runs before local password check', async () => {
    state.external.email = 'old@example.com'; state.users[0].checkPassword = async () => { throw new Error('must not check locally'); };
    const h = handler(); await api.performPasswordLogin.call(h, 'old', 'verified-secret', true, '/contest');
    assert.equal(h.session.uid, 7); assert.equal(state.requests.length, 1); assert.equal(state.passwords[0].password, 'verified-secret');
    assert.equal(h.session.recreate, true); assert.equal(h.response.redirect, '/contest');
});
test('external verification failure falls back to local password without sync', async () => {
    state.externalError = true; const h = handler();
    await api.performPasswordLogin.call(h, 'old', 'local-secret', false, '/');
    assert.equal(h.session.uid, 7); assert.equal(state.passwords.length, 0); assert.equal(state.bindings.length, 0);
});
test('wrong local password fails after external failure', async () => {
    state.externalError = true; const h = handler();
    await assert.rejects(api.performPasswordLogin.call(h, 'old', 'wrong', false, '/'), /账号或密码错误/); assert.equal(h.session.uid, undefined);
});
test('sync conflict never falls back to local login', async () => {
    state.external.email = 'old@example.com'; state.bindings = [bind('other-id', 7)]; const h = handler();
    await assert.rejects(api.performPasswordLogin.call(h, 'old', 'local-secret', false, '/'), /已绑定其他/); assert.equal(h.session.uid, undefined);
});
test('code login syncs profile by binding but never changes password', async () => {
    state.bindings = [bind('42', 7)]; const h = handler();
    await api.performCodeLogin.call(h, 'new@example.com', '123456', false, '/');
    assert.equal(h.session.uid, 7); assert.equal(state.users[0].mail, 'new@example.com'); assert.equal(state.passwords.length, 0);
});
test('code verification failure never authenticates locally', async () => {
    state.externalError = true; const h = handler();
    await assert.rejects(api.performCodeLogin.call(h, 'old@example.com', '123456', false, '/')); assert.equal(h.session.uid, undefined);
});
test('2FA cannot be bypassed by external login or local fallback', async () => {
    state.users[0].tfa = true; state.bindings = [bind('42', 7)]; const h = handler();
    await assert.rejects(api.performPasswordLogin.call(h, 'old', 'local-secret', false, '/'), /2FA/);
    assert.equal(state.passwords.length, 0); assert.equal(h.session.uid, undefined);
    state.externalError = true;
    await assert.rejects(api.performPasswordLogin.call(h, 'old', 'local-secret', false, '/'), /2FA/);
});
test('valid OJ TOTP allows syncing and login', async () => {
    state.users[0].tfa = true; state.bindings = [bind('42', 7)]; const h = handler(); h.request.body.tfa = '654321';
    await api.performPasswordLogin.call(h, 'old', 'verified-secret', false, '/'); assert.equal(h.session.uid, 7);
});
test('WebAuthn challenge must belong to target user and is consumed', async () => {
    state.users[0].authn = true; state.bindings = [bind('42', 7)]; const h = handler(); h.request.body.authnChallenge = 'token';
    state.challenge = { uid: 8, verified: true };
    await assert.rejects(api.ensureUser.call(h, state.external), /2FA/);
    state.challenge = { uid: 7, verified: true }; await api.ensureUser.call(h, state.external);
    assert.equal(state.challenge, null);
});
test('redirect blocks external, protocol-relative and backslash URLs', () => {
    for (const value of ['https://evil.example', '//evil.example', '/\\evil.example', '/\u0000evil', '/\nevil']) assert.equal(api.safeRedirect(value), '/');
    assert.equal(api.safeRedirect('/contest?tid=1'), '/contest?tid=1');
});
test('plugin initializes unique per-provider OJ user binding index', async () => {
    const service = Object.create(api.default.prototype); service.ctx = { oauth };
    await service[Context.init](); assert.equal(state.index.options.unique, true);
    assert.equal(state.index.options.partialFilterExpression.platform, 'cwnupaa');
});

test('login requests require same-site origin or referrer', () => {
    const h = handler(); h.request.host = 'oj.example.com';
    h.request.headers = { origin: 'https://oj.example.com' }; api.checkLoginOrigin.call(h);
    h.request.headers = { referer: 'https://oj.example.com/login' }; api.checkLoginOrigin.call(h);
    for (const headers of [{}, { origin: 'null' }, { origin: 'https://evil.example.com', referer: 'https://oj.example.com/login' }]) {
        h.request.headers = headers; assert.throws(() => api.checkLoginOrigin.call(h));
    }
});
test('malformed external profile fields fail before binding or writing', async () => {
    await assert.rejects(api.ensureUser.call(handler(), { ...state.external, realName: { admin: true } }));
    assert.equal(state.bindings.length, 0); assert.equal(state.writes.length, 0);
});
test('ambiguous student IDs cannot select an arbitrary local account', async () => {
    state.externalError = true; state.users[0].studentId = 'student';
    state.users.push(user(8, 'other@example.com', 'other', { studentId: 'student' }));
    await assert.rejects(api.performPasswordLogin.call(handler(), 'student', 'local-secret', false, '/'), /多个 OJ 账号/);
});

test('nullable nickname, real name and student number match Java response fields', async () => {
    state.bindings = [bind('42', 7)];
    await api.ensureUser.call(handler(), { ...state.external, userName: null, realName: null, numberId: null });
    assert.equal(state.users[0].uname, 'official'); assert.equal(state.users[0].studentId, '');
    assert.equal(state.domainWrites[0].data.displayName, '');
});
test('missing login account never substitutes nickname as username', async () => {
    await assert.rejects(api.ensureUser.call(handler(), { ...state.external, userAccount: null }), /userAccount/);
    assert.equal(state.creates, 0); assert.equal(state.bindings.length, 0);
});
test('email codes must be six digits before calling external API', async () => {
    for (const code of ['12345', 'abcdef', '1234567']) {
        await assert.rejects(api.performCodeLogin.call(handler(), 'old@example.com', code, false, '/'), /6 位/);
    }
    assert.equal(state.requests.length, 0);
});
test('unsafe numeric Long ID fails rather than linking rounded identity', async () => {
    await assert.rejects(api.ensureUser.call(handler(), { ...state.external, userId: Number.MAX_SAFE_INTEGER + 1 }), /userId/);
    assert.equal(state.bindings.length, 0);
});
test('string Long ID preserves exact external identity without replacing OJ uid', async () => {
    state.bindings = [bind('9223372036854775807', 7)];
    const result = await api.ensureUser.call(handler(), { ...state.external, userId: '9223372036854775807' });
    assert.equal(result._id, 7); assert.equal(state.bindings[0].id, '9223372036854775807');
});

test('new account gets official username after conflict owner is renamed', async () => {
    state.users[0].uname = 'official';
    const result = await api.ensureUser.call(handler(), state.external);
    assert.notEqual(result._id, 7); assert.equal(result.uname, 'official');
    assert.equal(state.users[0]._id, 7); assert.match(state.users[0].uname, /^oj_/);
});
test('email matched account gets official username after conflict owner is renamed', async () => {
    state.external.email = 'old@example.com'; state.users.push(user(8, 'other@example.com', 'official'));
    const result = await api.ensureUser.call(handler(), state.external);
    assert.equal(result._id, 7); assert.equal(result.uname, 'official'); assert.match(state.users[1].uname, /^oj_/);
});
test('binding conflict never renames username owner', async () => {
    state.external.email = 'old@example.com'; state.raceOwner = 9; state.users.push(user(8, 'other@example.com', 'official'));
    await assert.rejects(api.ensureUser.call(handler(), state.external), /绑定冲突/);
    assert.equal(state.renames.length, 0); assert.equal(state.users[1].uname, 'official');
});
test('unchanged username never renames its own owner', async () => {
    state.bindings = [bind('42', 7)]; state.users[0].uname = 'official';
    await api.ensureUser.call(handler(), state.external); assert.equal(state.renames.length, 0);
});
test('random username collision at write is retried', async () => {
    state.bindings = [bind('42', 7)]; state.users.push(user(8, 'other@example.com', 'official')); state.renameFailures = 1;
    await api.ensureUser.call(handler(), state.external);
    assert.equal(state.renames.length, 2); assert.equal(state.users[0].uname, 'official');
});
test('exhausted random username attempts stop password and profile synchronization', async () => {
    state.bindings = [bind('42', 7)]; state.users.push(user(8, 'other@example.com', 'official')); state.renameFailures = 5;
    await assert.rejects(api.ensureUser.call(handler(), state.external, 'verified-secret'), /随机用户名/);
    assert.equal(state.users[1].uname, 'official'); assert.equal(state.passwords.length, 0); assert.equal(state.writes.length, 0);
});
