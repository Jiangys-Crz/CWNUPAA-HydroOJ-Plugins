import { AsyncLocalStorage } from 'node:async_hooks';
import { ContestModel, Context, Handler, NotFoundError, ObjectId, param, PERM, Types, UserModel, ValidationError } from 'hydrooj';
import type { BaseUserDict, ScoreboardRow, Tdoc } from 'hydrooj/src/interface';
import type { ContestEditHandler } from 'hydrooj/src/handler/contest';
import { DomUtils, parseDocument } from 'htmlparser2';
import { contestMedalPolicy, defaultMedalPercentages, medalTiers, MedalMode, MedalQuotas } from './medals';
import { schoolKey } from './school-import';
import { schoolLogoTemplate, sharedSchoolIndex } from './schools';

interface ContestSettings {
    showSchools: boolean;
    league?: boolean;
    /** Fallback for contests saved before the site-wide library was introduced. */
    logoTemplate?: string;
    medals: MedalQuotas;
    medalMode?: MedalMode;
    medalPercentages?: MedalQuotas;
}

declare module 'hydrooj/src/interface' {
    interface Tdoc { domjudgeUi?: ContestSettings }
}

function readQuotas(body: Handler['request']['body'], mode: MedalMode) {
    const medals = {} as MedalQuotas;
    for (const tier of medalTiers) {
        const field = mode === 'percent' ? `dj_${tier}_percent` : `dj_${tier}`;
        const value = String(body[field] ?? '').trim() || '0';
        if (mode === 'percent') {
            if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value) || Number(value) > 100) {
                throw new ValidationError(field, null, '奖牌比例须在 0 至 100 之间，最多保留两位小数。');
            }
        } else if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new ValidationError(field);
        medals[tier] = Number(value);
    }
    if (mode === 'percent' && medalTiers.reduce((sum, tier) => sum + Math.round(medals[tier] * 100), 0) > 10000) {
        throw new ValidationError('dj_medal_mode', null, '金、银、铜牌比例之和不能超过 100%。');
    }
    return medals;
}

function readSettings(body: Handler['request']['body'], previous?: ContestSettings): ContestSettings {
    const mode = body.dj_medal_mode;
    if (mode !== undefined && mode !== 'percent' && mode !== 'count') throw new ValidationError('dj_medal_mode');
    const next: ContestSettings = { ...previous, showSchools: Types.Boolean[0](body.dj_show_schools),
        league: body.dj_league_present ? Types.Boolean[0](body.dj_league) : previous?.league,
        medals: mode === 'percent' && previous?.medals ? previous.medals : readQuotas(body, 'count'),
    };
    if (mode) next.medalMode = mode;
    if (mode === 'percent' || (!previous && mode === 'count' && body.dj_gold_percent !== undefined)) {
        next.medalPercentages = readQuotas(body, 'percent');
    }
    return next;
}

// The stock editor has no template block inside its form. Insert the fields at
// the native action row so Update, Create and Clone all submit the same form.
function insertSettings(native: string, fields: string) {
    const html = String(native);
    const root = parseDocument(html, { withStartIndices: true });
    const button = DomUtils.findOne((el) => el.name === 'button'
        && el.attribs.name === 'operation' && el.attribs.value === 'update', root.children);
    let row = button?.parent;
    while (row && !(DomUtils.isTag(row) && row.attribs.class?.split(/\s+/).includes('row'))) row = row.parent;
    const offset = row?.startIndex ?? button?.startIndex;
    return offset == null ? html : html.slice(0, offset) + fields + html.slice(offset);
}

export function registerSettings(ctx: Context) {
    class SaveSettingsHandler extends Handler {
        @param('tid', Types.ObjectId)
        async post(domainId: string, tid: ObjectId) {
            const doc = await ContestModel.get(domainId, tid);
            if (ContestModel.RULES[doc.rule]?.hidden) throw new NotFoundError();
            this.checkPerm(this.user.own(doc) ? PERM.PERM_EDIT_CONTEST_SELF : PERM.PERM_EDIT_CONTEST);
            await ContestModel.edit(domainId, tid, { domjudgeUi: readSettings(this.request.body, doc.domjudgeUi) });
            this.response.redirect = this.url('contest_edit', { tid, query: { djSaved: 1 }, anchor: 'domjudge-options' });
        }
    }
    ctx.Route('domjudge_settings', '/contest/:tid/domjudge-ui/settings', SaveSettingsHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('handler/finish/ContestEdit#get', (handler: ContestEditHandler) => {
        if (handler.response.template !== 'contest_edit.html' || handler.request.json) return;
        handler.response.body.djInsertSettings = insertSettings;
        handler.response.body.djMedalMode = contestMedalPolicy(handler.tdoc).mode;
        handler.response.body.djMedalPercentages = handler.tdoc?.domjudgeUi?.medalPercentages ?? defaultMedalPercentages;
        handler.response.template = 'domjudge/settings.html';
    });
    // Carry the validated form through this request's native model write.
    // Concurrent edits and programmatic contest updates have independent scopes.
    const edits = new AsyncLocalStorage<{ settings: ContestSettings; tid?: string; domainId: string }>();
    ctx.on('handler/before/ContestEdit#post', (handler: ContestEditHandler) => {
        const body = handler.request.body;
        if (body.operation !== 'update' || body.dj_settings !== '1') return;
        const scope = { settings: readSettings(body, handler.tdoc?.domjudgeUi), tid: handler.tdoc?.docId.toString(), domainId: handler.domain._id };
        const update = handler.postUpdate.bind(handler);
        handler.postUpdate = (...args) => edits.run(scope, () => update(...args));
    });
    ctx.on('contest/before-add', (doc) => {
        const edit = edits.getStore();
        if (edit && !edit.tid) doc.domjudgeUi = edit.settings;
    });
    ctx.on('contest/before-edit', (doc, changes) => {
        const edit = edits.getStore();
        if (changes.rule && edit?.domainId === doc.domainId && edit.tid === doc.docId.toString()) {
            changes.domjudgeUi = edit.settings;
        }
    });
}

export interface Affiliation { school: string; organizations: string[]; logo?: string }

export async function teamSchools(handler: Handler, tdoc: Tdoc, rosters: Map<number, number[]>) {
    const result: Record<number, Affiliation> = {};
    if (!tdoc.domjudgeUi?.showSchools || !rosters.size) return result;
    const ids = [...new Set([...rosters].flatMap(([team, members]) => [team, ...members]))];
    const [users, shared] = await Promise.all([UserModel.getListForRender(tdoc.domainId, ids, ['school']), sharedSchoolIndex()]);
    const fallback = schoolLogoTemplate() || tdoc.domjudgeUi.logoTemplate;
    const schoolOf = (id: number) => users[id]?.school?.trim();
    const files = new Map<string, string>();
    for (const file of tdoc.files || []) {
        const match = /^(.+)\.(?:png|jpe?g|webp|gif|svg|avif|ico)$/i.exec(file.name);
        if (match) files.set(schoolKey(match[1]), file.name);
    }
    for (const [team, members] of rosters) {
        const memberSchools = members.map(schoolOf).filter((name): name is string => !!name);
        const schools = [...new Set(memberSchools.map((name) => shared.get(schoolKey(name))?.name || name))];
        const school = schoolOf(team) || (schools.length === 1 ? schools[0] : undefined);
        if (!school && !schools.length) continue;
        const entry = school ? shared.get(schoolKey(school)) : undefined;
        const filename = school && files.get(schoolKey(school));
        let logo: string | undefined;
        if (entry) logo = global.addons['cwnupaa-proctor-auth']
            ? handler.url('domjudge_contest_school_logo', { tid: tdoc.docId, asset: entry.asset })
            : handler.url('domjudge_school_logo', { asset: entry.asset, domainId: 'system' });
        else if (filename) logo = handler.url('contest_file_download', {
            tid: tdoc.docId, type: 'public', filename, query: { noDisposition: 1 },
        });
        else if (school && fallback) logo = fallback.replaceAll('{school}', encodeURIComponent(school));
        const organizations = school ? [entry?.name || school] : schools;
        result[team] = { school: organizations.join(' / '), organizations, logo };
    }
    return result;
}

export function boardRosters(rows: ScoreboardRow[], users: BaseUserDict) {
    const rosters = new Map<number, number[]>();
    const column = rows[0]?.findIndex((cell) => cell.type === 'user') ?? -1;
    if (column < 0) return rosters;
    for (const row of rows.slice(1)) {
        const uid = row[column].raw;
        const user = users[uid] as (typeof users[number] & { teamMembers?: number[] }) | undefined;
        rosters.set(uid, user?.teamMembers || []);
    }
    return rosters;
}
