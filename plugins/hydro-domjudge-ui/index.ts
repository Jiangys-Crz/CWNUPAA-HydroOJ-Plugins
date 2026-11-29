import {
    ContestModel, ContestNotAttendedError, Context, Handler, param, PERM, PRIV, ProblemModel,
    SettingModel, Types, ValidationError,
} from 'hydrooj';
import type { ObjectId } from 'hydrooj';
import type { ContestStatusDoc, RecordDoc, Tdoc } from 'hydrooj/src/interface';
import { acmBoard, badge, clarificationRows, contestActivity, elapsed, languages, pendingStatuses, personalScore, verdict } from './src/presentation';
import { TeamRunsHandler } from './src/runs';
import { contestSamples, SamplesHandler, withSampleHeadings } from './src/samples';
import { publishedBooklet, registerBooklets } from './src/booklets';
import { boardRosters, registerSettings, teamSchools } from './src/settings';
import { boardMedals, contestMedalPolicy } from './src/medals';
import { registerSchools } from './src/schools';
import { filterScoreboard } from './src/board-filters';
import { lastVisibleTime, registerFreeze } from './src/freeze';
import { boardUrl, leagueStandings, registerLeagueView } from './src/league';

export const name = 'DOMjudge UI';

const pages = {
    'contest_detail.html': 'home',
    'contest_problemlist.html': 'problems',
    'contest_scoreboard.html': 'scoreboard',
    'problem_detail.html': 'statement',
    'problem_submit.html': 'submit',
    'record_detail.html': 'record',
    'contest_print.html': 'print',
} as const;

type Page = typeof pages[keyof typeof pages] | 'languages' | 'info';
type ContestPage = Handler & { tdoc?: Tdoc; tsdoc?: ContestStatusDoc; team?: number };

function cookieName(handler: Handler, tid: ObjectId) {
    return `hydro-djui-${handler.user._id}-${tid}`;
}

function modeEnabled(handler: Handler, tdoc: Tdoc) {
    return handler.context.cookies.get(cookieName(handler, tdoc.docId)) === encodeURIComponent(tdoc.domainId);
}

function returnUrl(handler: Handler, tid: ObjectId) {
    const { page, pid, rid } = handler.request.body;
    if ((page === 'statement' || page === 'submit') && /^[1-9]\d*$/.test(pid)) {
        return handler.url(page === 'submit' ? 'problem_submit' : 'problem_detail', { pid, query: { tid } });
    }
    if (page === 'record' && /^[a-f\d]{24}$/i.test(rid)) return handler.url('record_detail', { rid });
    if (page === 'scoreboard') return handler.url('contest_scoreboard', { tid });
    if (page === 'problems') return handler.url('contest_problemlist', { tid });
    if (page === 'print') return handler.url('contest_print', { tid });
    return handler.url('contest_detail', { tid });
}

class DomjudgeModeHandler extends Handler {
    @param('tid', Types.ObjectId)
    @param('mode', Types.Range(['domjudge', 'hydro']))
    async post(domainId: string, tid: ObjectId, mode: string) {
        const tdoc = await ContestModel.get(domainId, tid);
        if (ContestModel.RULES[tdoc.rule]?.hidden) throw new ValidationError('tid');
        const team = tdoc.allowTeam && await ContestModel.getTeamVid(domainId, tid, this.user._id);
        const status = await ContestModel.getStatus(domainId, tid, team || this.user._id);
        if (!status?.attend) throw new ContestNotAttendedError(domainId, tid);
        this.context.cookies.set(cookieName(this, tid), mode === 'domjudge' ? encodeURIComponent(domainId) : null, {
            path: '/', httpOnly: true, sameSite: 'lax', overwrite: true, maxAge: 30 * 86400000,
        });
        this.response.redirect = mode === 'domjudge' && this.request.body.page === 'scoreboard'
            ? boardUrl(this, tdoc) : returnUrl(this, tid);
    }
}

async function renderContest(handler: ContestPage) {
    const { request, response, tdoc, tsdoc } = handler;
    if (request.method !== 'get' || request.json || request.query.pjax || response.redirect) return;
    const native = response.template;
    if (!native || !Object.hasOwn(pages, native) || !tdoc || ContestModel.RULES[tdoc.rule]?.hidden) return;
    if (!handler.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return;
    // An explicit alternative scoreboard view owns its own presentation.
    if (native === 'contest_scoreboard.html' && handler.args.view && !['default', 'domjudge'].includes(handler.args.view)) return;
    const body = response.body;
    const tid = tdoc.docId;
    let page: Page = pages[native as keyof typeof pages];
    body.page_name ||= native.slice(0, -5);
    const profile = handler.user._udoc.trccpc;
    if (page === 'home' && tdoc.domjudgeUi?.league && profile && tdoc.assign?.includes('trccpc-' + profile.stage + '-' + tid)) {
        body.djEligibility = { league: profile.leagueEligible === true, school: profile.schoolEligible === true };
    }
    if (!tsdoc?.attend && !body.djEligibility) return;
    body.djPage = page;
    if (tsdoc?.attend) body.djSwitchUrl = handler.url('domjudge_mode', { tid });
    if (!tsdoc?.attend || !modeEnabled(handler, tdoc)) {
        body.djNative = native;
        response.template = 'domjudge/native.html';
        return;
    }

    const started = !ContestModel.isNotStarted(tdoc);
    const done = ContestModel.isDone(tdoc, tsdoc);
    const ready = started && (done || !!tsdoc.startAt);
    const needsStart = !!tdoc.duration && !ready;
    if (page === 'home') {
        if (request.query.dj === 'languages') page = 'languages';
        else if (request.query.dj === 'info' || !started || needsStart) page = 'info';
        else {
            // The native problem list starts the participant clock and projects the team's records.
            response.redirect = handler.url('contest_problemlist', { tid, query: { dj: 'home' } });
            return;
        }
    } else if (page === 'problems' && request.query.dj === 'home') page = 'home';

    const start = tdoc.duration && tsdoc.startAt ? tsdoc.startAt : tdoc.beginAt;
    const end = Math.min(+tdoc.endAt, tsdoc.endAt ? +tsdoc.endAt : Infinity,
        tdoc.duration && tsdoc.startAt ? +tsdoc.startAt + tdoc.duration * 3600000 : Infinity);
    const canSubmit = ready && !done && tdoc.pids.length > 0 && handler.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM);
    const now = Date.now();
    const locked = now > lastVisibleTime(tdoc);
    const uid = tsdoc.uid ?? handler.team ?? handler.user._id;
    const titles = page === 'submit' && ready
        ? await ProblemModel.getList(tdoc.domainId, tdoc.pids, true, false, ['docId', 'title'], true)
        : body.pdict;
    body.djPage = page;
    body.dj = {
        started, ready, done, needsStart, canSubmit, locked, start: +start, end, now, boardUrl: boardUrl(handler, tdoc),
        teamName: tsdoc.displayName || handler.user.displayName || handler.user.uname,
        canBoard: started && handler.user.hasPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD)
            && ContestModel.canShowScoreboard.call(handler, tdoc, true),
        problems: started && !needsStart ? tdoc.pids.map((pid, i) => badge(tdoc, pid, i, titles?.[pid]?.title)) : [],
        elapsed: (id: ObjectId) => elapsed(+start, id),
        verdict, pendingStatuses,
        lang: (id: string) => SettingModel.langs[id]?.display || id,
    };
    if (page === 'submit' || page === 'languages') {
        body.dj.languages = languages(tdoc, handler.domain.langs, page === 'submit' ? body.langRange : undefined);
    }
    const medalPolicy = contestMedalPolicy(tdoc);
    const medalsEnabled = Object.values(medalPolicy.values).some((value) => value > 0);
    if (page === 'home') {
        body.dj.unrank = !!tsdoc.unrank;
        body.dj.clarifications = clarificationRows(body.tcdocs);
        const rosters = new Map([[uid, tsdoc.members || []]]);
        body.dj.school = (await teamSchools(handler, tdoc, rosters))[uid];
        if (tdoc.rule === 'acm' && body.canViewRecord) {
            body.dj.score = personalScore(tdoc, body.psdict, tsdoc.journal || [], body.rdocs);
            const latest: Record<number, ObjectId> = {};
            for (const record of body.rdocs as RecordDoc[]) latest[record.pid] ??= record._id;
            body.dj.latest = latest;
        }
        if (body.dj.canBoard && (body.dj.score || medalsEnabled)) {
            const [, rows, users] = await ContestModel.getScoreboard.call(handler, tdoc.domainId, tid,
                { isExport: false, showDisplayName: false, lockAt: tdoc.unlocked ? undefined : tdoc.lockAt });
            const league = await leagueStandings(tdoc, rows, undefined, false);
            const published = league?.rows || rows;
            body.dj.scope = league?.scope;
            body.dj.medal = (league?.medals ?? boardMedals(rows, medalPolicy))[uid];
            const own = published.find((row) => row[1]?.type === 'user' && row[1].raw === uid);
            const standing = own && body.dj.score && acmBoard([published[0], own], users, uid)?.teams[0];
            if (standing) {
                if (league) body.dj.unrank = standing.rank === '*';
                if (!locked) body.dj.rank = standing.rank;
                body.dj.score.cells.forEach((cell: { state: string } | null, i: number) => {
                    if (cell?.state === 'correct' && standing.cells[i]?.state === 'first') cell.state = 'first';
                });
            }
        }
    }
    if (page === 'problems' && ready) {
        const [samples, activity, booklet] = await Promise.all([
            contestSamples(handler, tdoc),
            body.dj.canBoard && contestActivity(tdoc, now, locked && tdoc.lockAt ? +tdoc.lockAt : Infinity),
            publishedBooklet(tdoc),
        ]);
        body.dj.samples = Object.keys(samples).length ? samples : null;
        body.dj.activity = activity;
        body.dj.booklet = booklet && { filename: booklet.filename, native: !!booklet.nativeFile };
    }
    if (page === 'statement') {
        body.dj.inlinePreview = request.query.dj === 'preview';
        body.dj.withSampleHeadings = withSampleHeadings;
        const files = new Set((body.statements || []).map((s: { file?: string }) => s.file));
        body.dj.attachments = (body.pdoc.additional_file || []).filter((f: { name: string }) => !files.has(f.name));
    }
    if (page === 'scoreboard') {
        const realtime = Types.Boolean[0](request.query.realtime);
        const league = await leagueStandings(tdoc, body.rows, request.query.scope, realtime);
        const standings = league?.rows || body.rows;
        const medals = league?.medals ?? boardMedals(standings, medalPolicy);
        const rosters = boardRosters(standings, body.udict);
        const schools = await teamSchools(handler, tdoc, rosters);
        const { rows, filters, active, teamColumn, rankColumn } = filterScoreboard(
            standings, rosters, schools, [...(body.groups || []), ...(league?.groups || [])], new URLSearchParams(request.querystring),
            tdoc.domjudgeUi?.showSchools ? league?.schools : undefined,
        );
        body.rows = rows;
        Object.assign(body.dj, {
            board: tdoc.rule === 'acm' && acmBoard(rows, body.udict, uid, league?.names),
            uid, schools, filters, active, teamColumn, rankColumn, medals,
            scope: league?.scope,
            placeCols: (league ? Object.keys(medals).length : medalsEnabled) ? 2 : 1,
            teamCols: rows.slice(1).some((row) => schools[row[teamColumn]?.raw]?.logo) ? 2 : 1,
            realtime,
            canViewOwnRuns: ContestModel.canShowSelfRecord.call(handler, tdoc),
            canViewRuns: handler.user.hasPerm(PERM.PERM_VIEW_RECORD) && ContestModel.canShowRecord.call(handler, tdoc),
            updatedAt: new Date(now).toISOString(),
        });
    }
    if (page === 'print') {
        body.dj.prints = await ContestModel.getMultiPrintTask(tdoc.domainId, tid, { owner: handler.user._id })
            .project({ _id: 1, title: 1, status: 1 }).sort({ _id: -1 }).limit(30).toArray();
    }
    if (page === 'record') {
        // Respect the rule projection even when a host keeps an unprojected record for its own processing.
        if (body.rdoc.status !== undefined && !handler.user.own(tdoc) && !handler.user.hasPerm(PERM.PERM_EDIT_CONTEST)) {
            body.rdoc = ContestModel.applyProjection(tdoc, { ...body.rdoc }, handler.user);
        }
    }
    response.template = `domjudge/${page}.html`;
}

export function apply(ctx: Context) {
    registerFreeze(ctx);
    registerLeagueView(ctx);
    ctx.Route('domjudge_mode', '/contest/:tid/domjudge-ui', DomjudgeModeHandler, PRIV.PRIV_USER_PROFILE, PERM.PERM_VIEW_CONTEST);
    ctx.Route('domjudge_runs', '/contest/:tid/domjudge-ui/runs/:teamId/:pid', TeamRunsHandler,
        PRIV.PRIV_USER_PROFILE, PERM.PERM_VIEW_CONTEST, PERM.PERM_VIEW_CONTEST_SCOREBOARD);
    ctx.Route('domjudge_samples', '/contest/:tid/domjudge-ui/samples', SamplesHandler,
        PRIV.PRIV_USER_PROFILE, PERM.PERM_VIEW_CONTEST);
    registerSettings(ctx);
    registerBooklets(ctx);
    registerSchools(ctx);
    ctx.on('handler/finish', renderContest);
    ctx.on('handler/after/ContestDetail#get', async (handler: ContestPage) => {
        if (!handler.request.json || handler.request.query.dj !== 'jury-activity') return;
        const { tdoc, tsdoc } = handler;
        let latest = '';
        if (tdoc && tsdoc?.attend && tsdoc.startAt && modeEnabled(handler, tdoc) && !ContestModel.isNotStarted(tdoc)) {
            const threads = await ContestModel.getMultiClarification(tdoc.domainId, tdoc.docId,
                tsdoc.members?.length ? tsdoc.members : handler.user._id);
            for (const thread of threads) {
                const ids = (thread.reply || []).map((r) => r._id.toHexString());
                if (!thread.owner) ids.push(thread._id.toHexString());
                for (const id of ids) if (id > latest) latest = id;
            }
        }
        handler.response.body = { latest };
    });
    ctx.on('handler/after/ProblemSubmit#post', (handler: ContestPage) => {
        const { tdoc, response } = handler;
        if (handler.request.json || !tdoc || !handler.tsdoc?.attend || Types.Boolean[0](handler.args.pretest)
            || !response.redirect || !modeEnabled(handler, tdoc)) return;
        if (response.body?.rid || response.body?.tid) {
            response.redirect = handler.url('contest_problemlist', { tid: tdoc.docId, query: { dj: 'home', submitted: 1 } });
        }
    });
}
