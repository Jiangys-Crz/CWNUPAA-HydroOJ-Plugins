import {
    BlacklistedError, BlackListModel, Context, DomainModel, ForbiddenError, Handler,
    OplogModel, PERM, PRIV, randomstring,
    Schema, Service, superagent, SystemModel, TokenModel,
    UserModel, ValidationError } from 'hydrooj';
import { verifyTFA } from 'hydrooj/src/lib/verifyTFA';

const PROVIDER_ID = 'cwnupaa';
const APP_KEY = 'PLEASE_SET_CWNUPAA_APPKEY_HERE';
const DEFAULT_ENDPOINT = 'https://www.cwnupaa.com/api';
const TRAILING_SLASH = /\/$/;
const EMAIL = /^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/;
const UNSAFE_REDIRECT = /[\\\s]/;
const EMAIL_CODE = /^\d{6}$/;

function checkLoginOrigin(this: Handler) {
    const { origin, referer } = this.request.headers;
    const source = origin || referer;
    if (!source) throw new ForbiddenError('无法验证请求来源，请刷新登录页面后重试。');
    try {
        if (new URL(source).host === this.request.host) return;
    } catch {
        // Invalid and opaque origins cannot authorize a login or email-code request.
    }
    throw new ForbiddenError('登录请求必须来自本站。');
}

function safeRedirect(value: string) {
    return value.startsWith('/') && !value.startsWith('//') && !UNSAFE_REDIRECT.test(value)
        && !Array.from(value).some((char) => char.charCodeAt(0) < 32) ? value : '/';
}

async function checkAccount(this: Handler, udoc: any) {
    if (!udoc.hasPriv(PRIV.PRIV_USER_PROFILE)) throw new BlacklistedError(udoc.uname, udoc.banReason);
    const contestMode = SystemModel.get('system.contestmode');
    if (contestMode && !udoc.hasPriv(PRIV.PRIV_EDIT_SYSTEM)) {
        if (udoc._loginip && udoc._loginip !== this.request.ip) throw new ValidationError('ip');
        if (contestMode === 'strict') {
            const others = await UserModel.getMulti({ loginip: this.request.ip, _id: { $ne: udoc._id } }).toArray();
            if (others.length) throw new ValidationError('ip');
        }
    }
    if (!udoc.tfa && !udoc.authn) return;
    const { tfa, authnChallenge } = this.request.body;
    if (udoc.tfa && typeof tfa === 'string' && verifyTFA(udoc._tfa, tfa)) return;
    if (udoc.authn && typeof authnChallenge === 'string') {
        const challenge = await TokenModel.get(authnChallenge, TokenModel.TYPE_WEBAUTHN);
        if (challenge?.uid === udoc._id && challenge.verified) {
            await TokenModel.del(authnChallenge, TokenModel.TYPE_WEBAUTHN);
            return;
        }
    }
    throw new ValidationError('2FA', 'Authn');
}
let runtimeConfig = {
    appKey: APP_KEY,
    endpoint: DEFAULT_ENDPOINT,
};

interface ExternalUserInfo {
    userId: number | string;
    userAccount: string;
    userName?: string | null;
    realName?: string | null;
    numberId?: string | null;
    email: string;
}

interface ExternalLoginResponse {
    code: number;
    msg: string;
    data: ExternalUserInfo | null;
}

interface ExternalSendCodeResponse {
    code: number;
    msg: string;
    data: string | null;
}

async function successfulAuth(this: Handler, udoc: any, rememberme = false) {
    if (!udoc.hasPriv(PRIV.PRIV_USER_PROFILE)) throw new BlacklistedError(udoc.uname, udoc.banReason);
    await UserModel.setById(udoc._id, { loginat: new Date(), loginip: this.request.ip });
    this.context.HydroContext.user = udoc;
    this.user = udoc;
    this.session.viewLang = '';
    this.session.uid = udoc._id;
    this.session.sudo = null;
    this.session.sudoUid = null;
    this.session.scope = PERM.PERM_ALL.toString();
    this.session.oauthBind = null;
    this.session.recreate = true;
    this.session.save = rememberme;
}

async function findLocalUser(domainId: string, account: string) {
    let udoc = await UserModel.getByEmail(domainId, account);
    udoc ||= await UserModel.getByUname(domainId, account);
    if (!udoc) {
        const raw = await UserModel.getMulti({ studentId: account }).limit(2).toArray();
        if (raw.length > 1) throw new Error('学号对应多个 OJ 账号，请使用用户名或邮箱登录。');
        if (raw[0]) udoc = await UserModel.getById(domainId, raw[0]._id);
    }
    return udoc;
}

async function releaseUsername(uname: string, targetUid: number) {
    const existing = await UserModel.getByUname('system', uname);
    if (!existing || existing._id === targetUid) return;
    for (let attempt = 0; attempt < 5; attempt++) {
        const replacement = `oj_${randomstring(24)}`;
        // eslint-disable-next-line no-await-in-loop
        if (await UserModel.getByUname('system', replacement)) continue;
        try {
            // Hydro updates the normalized username and invalidates both old and new caches.
            // eslint-disable-next-line no-await-in-loop
            const renamed = await UserModel.setUname(existing._id, replacement);
            if (!renamed) throw new ForbiddenError('无法修改冲突账号的用户名，请联系管理员。');
            return;
        } catch (e) {
            if (e?.code !== 11000) throw e;
        }
    }
    throw new ForbiddenError('无法分配无冲突的随机用户名，请重试。');
}

async function ensureUser(this: Handler, external: ExternalUserInfo, password?: string) {
    const validId = (typeof external.userId === 'string' && external.userId.trim())
        || (typeof external.userId === 'number' && Number.isSafeInteger(external.userId) && external.userId > 0);
    if (!validId) throw new ValidationError('userId');
    for (const field of ['userAccount', 'userName', 'realName', 'numberId']) {
        if (external[field] != null && typeof external[field] !== 'string') throw new ValidationError(field);
    }
    const externalId = String(external.userId).trim();
    const mail = typeof external.email === 'string' ? external.email.trim() : '';
    if (!EMAIL.test(mail)) throw new ValidationError('email');
    const uname = external.userAccount?.trim();
    if (!uname) throw new ValidationError('userAccount');
    const boundUid = await this.ctx.oauth.get(PROVIDER_ID, externalId);
    let udoc = boundUid !== null ? await UserModel.getById('system', boundUid) : null;
    // A stale binding must never be silently transferred to the current email owner.
    if (boundUid !== null && !udoc) throw new ForbiddenError('已绑定的 OJ 账号不存在，请联系管理员。');
    const emailUser = await UserModel.getByEmail('system', mail);
    if (udoc && emailUser && emailUser._id !== udoc._id) {
        throw new ForbiddenError('协会官网邮箱已被其他 OJ 账号占用，请联系管理员。');
    }
    udoc ||= emailUser;
    if (udoc) {
        const bindings = await this.ctx.oauth.list(udoc._id);
        if (bindings.some((binding) => binding.platform === PROVIDER_ID && binding.id !== externalId)) {
            throw new ForbiddenError('此 OJ 账号已绑定其他协会账号，请联系管理员。');
        }
        await checkAccount.call(this, udoc);
    }
    const mailDomain = mail.split('@')[1].toLowerCase();
    if (await BlackListModel.get(`mail::${mailDomain}`)) throw new ForbiddenError('Email domain is blacklisted');
    if (!udoc) {
        // Create under a temporary name so binding checks precede renaming any other account.
        const uid = await UserModel.create(mail, `oj_${randomstring(24)}`, randomstring(32), undefined, this.request.ip);
        udoc = await UserModel.getById('system', uid);
        await checkAccount.call(this, udoc);
    }

    // Claim the binding without overwriting an existing owner, even across concurrent logins.
    const binding = await this.ctx.oauth.coll.findOneAndUpdate(
        { platform: PROVIDER_ID, id: externalId },
        { $setOnInsert: { uid: udoc._id } },
        { upsert: true, returnDocument: 'after' },
    );
    if (binding?.uid !== udoc._id) throw new ForbiddenError('协会账号绑定冲突，请重新登录或联系管理员。');

    await releaseUsername(uname, udoc._id);

    const $set: any = {
        mail,
        mailLower: UserModel._handleMailLower(mail),
        uname,
        unameLower: uname.toLowerCase(),
    };
    if (external.numberId !== undefined) $set.studentId = external.numberId ?? '';
    // Update both unique identity fields atomically, including Hydro's normalized lookup keys and caches.
    await UserModel.setById(udoc._id, $set);
    if (password !== undefined) await UserModel.setPassword(udoc._id, password);

    const setInDomain: any = { join: true };
    if (external.realName !== undefined) setInDomain.displayName = external.realName ?? '';
    await DomainModel.setUserInDomain(this.args.domainId || 'system', udoc._id, setInDomain);

    return await UserModel.getById(this.args.domainId || 'system', udoc._id);
}

function assertAppKey(appKey: string) {
    if (!appKey || appKey === 'PLEASE_SET_CWNUPAA_APPKEY_HERE') {
        throw new Error('请先在 cwnupaa-external-login 插件的 APP_KEY 中设置 appKey');
    }
}

async function externalLogin(endpoint: string, appKey: string, loginType: 'password' | 'code', account: string, credential: string) {
    assertAppKey(appKey);
    if (new URL(endpoint).protocol !== 'https:') throw new Error('协会接口必须使用 HTTPS');
    const res = await superagent.post(`${endpoint.replace(TRAILING_SLASH, '')}/user/external/login`)
        .redirects(0)
        .timeout({ response: 5000, deadline: 10000 })
        .set('Content-Type', 'application/json')
        .send({
            appKey,
            loginType,
            account,
            credential,
        })
        .catch((e) => {
            const body = (e as any)?.response?.body as ExternalLoginResponse;
            if (body?.msg) throw new Error(body.msg);
            throw e;
        });
    const body = res.body as ExternalLoginResponse;
    if (Number(body?.code) !== 200 || !body.data) throw new Error(body?.msg || '外部登录失败');
    return body.data;
}

async function externalSendCode(endpoint: string, appKey: string, email: string) {
    assertAppKey(appKey);
    if (new URL(endpoint).protocol !== 'https:') throw new Error('协会接口必须使用 HTTPS');
    const res = await superagent.post(`${endpoint.replace(TRAILING_SLASH, '')}/user/external/send-code`)
        .redirects(0)
        .timeout({ response: 5000, deadline: 10000 })
        .set('Content-Type', 'application/json')
        .send({
            appKey,
            email,
        })
        .catch((e) => {
            const body = (e as any)?.response?.body as ExternalSendCodeResponse;
            if (body?.msg) throw new Error(body.msg);
            throw e;
        });
    const body = res.body as ExternalSendCodeResponse;
    if (Number(body?.code) !== 200) throw new Error(body?.msg || '验证码发送失败');
    return body?.msg || body?.data || '验证码已发送';
}

async function performPasswordLogin(this: Handler, account: string, password: string, rememberme: boolean, redirect: string) {
    if (!account) throw new Error('请输入学号、用户名或邮箱');
    if (!password) throw new Error('请输入密码');
    await Promise.all([
        this.limitRate('user_login', 60, 30),
        this.limitRate('user_login_id', 60, 5, account),
        OplogModel.log(this, 'user.login.external', { provider: PROVIDER_ID, redirect }),
    ]);
    let info: ExternalUserInfo;
    try {
        info = await externalLogin(runtimeConfig.endpoint, runtimeConfig.appKey, 'password', account, password);
    } catch {
        // Only failed external verification falls back; binding/sync errors must fail closed.
        const localUser = await findLocalUser(this.args.domainId || 'system', account);
        if (!localUser) throw new Error('账号或密码错误');
        try {
            await localUser.checkPassword(password);
        } catch {
            throw new Error('账号或密码错误');
        }
        await checkAccount.call(this, localUser);
        await successfulAuth.call(this, localUser, rememberme);
        this.response.redirect = safeRedirect(redirect);
        return;
    }
    const udoc = await ensureUser.call(this, info, password);
    await successfulAuth.call(this, udoc, rememberme);
    this.response.redirect = safeRedirect(redirect);
}

async function performCodeLogin(this: Handler, email: string, code: string, rememberme: boolean, redirect: string) {
    if (!EMAIL.test(email)) throw new Error('请输入有效的邮箱地址');
    if (!EMAIL_CODE.test(code)) throw new Error('请输入 6 位数字邮箱验证码');
    await Promise.all([
        this.limitRate('user_login', 60, 30),
        this.limitRate('user_login_id', 60, 5, email),
        OplogModel.log(this, 'user.login.external_code', { provider: PROVIDER_ID, redirect }),
    ]);
    const info = await externalLogin(runtimeConfig.endpoint, runtimeConfig.appKey, 'code', email, code);
    const udoc = await ensureUser.call(this, info);
    await successfulAuth.call(this, udoc, rememberme);
    this.response.redirect = safeRedirect(redirect);
}

class ExternalSendCodeHandler extends Handler {
    noCheckPermView = true;

    async post({ domainId }) {
        const email = `${this.request.body.email || ''}`.trim();
        try {
            checkLoginOrigin.call(this);
            if (!EMAIL.test(email)) throw new Error('请输入有效的邮箱地址');
            await this.limitRate('cwnupaa_send_code', 60, 5);
            await this.limitRate('send_mail', 60, 1, UserModel._handleMailLower(email));
            const msg = await externalSendCode(runtimeConfig.endpoint, runtimeConfig.appKey, email);
            this.response.body = { ok: true, msg };
        } catch (e) {
            this.response.status = 400;
            this.response.body = {
                ok: false,
                msg: e instanceof Error ? e.message : '验证码发送失败',
            };
        }
        void domainId;
    }
}

export default class CwnupaaExternalLoginService extends Service {
    static inject = ['oauth', 'server'];

    async [Context.init]() {
        await this.ctx.oauth.coll.createIndex(
            { platform: 1, uid: 1 },
            { name: 'cwnupaa_unique_user', unique: true, partialFilterExpression: { platform: PROVIDER_ID } },
        );
    }

    static Config = Schema.object({
        appKey: Schema.string().description('CWNU PAA external appKey').role('secret').default(APP_KEY),
        endpoint: Schema.string().description('CWNU PAA external login API endpoint').default(DEFAULT_ENDPOINT),
        disableBuiltinRegister: Schema.boolean().description('Disable Hydro builtin registration and password reset pages').default(true),
    });

    config: ReturnType<typeof CwnupaaExternalLoginService.Config>;

    constructor(ctx: Context, config: ReturnType<typeof CwnupaaExternalLoginService.Config>) {
        super(ctx, 'oauth.cwnupaa');
        this.config = config;
        runtimeConfig = {
            appKey: config.appKey,
            endpoint: config.endpoint,
        };

        ctx.Route('cwnupaa_send_code', '/cwnupaa/send-code', ExternalSendCodeHandler);
        ctx.on('handler/before/UserLogin#post', async (handler) => {
            const loginType = handler.request.body.loginType === 'code' ? 'code' : 'password';
            const rememberme = !!handler.request.body.rememberme;
            const redirect = `${handler.request.body.redirect || ''}`;
            try {
                checkLoginOrigin.call(handler);
                if (loginType === 'code') {
                    const email = `${handler.request.body.email || ''}`.trim();
                    const code = `${handler.request.body.code || ''}`.trim();
                    await performCodeLogin.call(handler, email, code, rememberme, redirect);
                } else {
                    const account = `${handler.request.body.uname || ''}`.trim();
                    const password = `${handler.request.body.password || ''}`;
                    await performPasswordLogin.call(handler, account, password, rememberme, redirect);
                }
            } catch (e) {
                const message = e?.code === 11000 ? '账号信息或绑定关系发生冲突，请联系管理员。'
                    : e instanceof Error ? e.message : '外部登录失败';
                handler.response.template = 'user_login.html';
                handler.response.status = 403;
                handler.response.body = {
                    loginError: message,
                    loginType,
                    account: handler.request.body.uname || '',
                    email: handler.request.body.email || '',
                    redirect,
                };
            }
            return 'cleanup';
        });

        if (config.disableBuiltinRegister) {
            const disabled = () => {
                throw new ForbiddenError('Builtin registration is disabled. Please use external login.');
            };
            ctx.on('handler/before-prepare/UserRegister', disabled);
            ctx.on('handler/before-prepare/UserRegisterWithCode', disabled);
            ctx.on('handler/before-prepare/UserLostPass', disabled);
            ctx.on('handler/create/http', (handler) => {
                if (!handler.user?.hasPriv?.(PRIV.PRIV_USER_PROFILE)) {
                    const user = Object.create(Object.getPrototypeOf(handler.user));
                    Object.assign(user, handler.user, { priv: handler.user.priv & ~PRIV.PRIV_REGISTER_USER });
                    handler.user = user;
                    handler.context.HydroContext.user = user;
                }
            });
            ctx.i18n.load('zh', {
                'Builtin registration is disabled. Please use external login.': '原有注册方式已禁用，请使用外部账号登录。',
            });
        }
    }
}
