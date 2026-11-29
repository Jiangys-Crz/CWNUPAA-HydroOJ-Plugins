import {
    ContestModel, Context, getAlphabeticId, Handler, param,
    PERM, PRIV, ProblemModel, RecordModel, STATUS,
    Types, UserModel } from 'hydrooj';

interface BoardProblem {
    pid: number;
    letter: string;
    title: string;
    accepted: boolean;
}

interface BoardContest {
    tid: string;
    title: string;
    rated: boolean;
    problems: BoardProblem[];
}

const UID_PATTERN = /^\d+$/;

function isLoggedIn(handler: Handler): boolean {
    return handler.user.hasPriv(PRIV.PRIV_USER_PROFILE);
}

function reorderNavigation() {
    const nodes = (globalThis as any).Hydro?.ui?.nodes;
    if (!nodes?.Nav) return;

    // The record list is still available from problem and contest pages, but is
    // intentionally not a top-level navigation item.
    nodes.Nav = nodes.Nav.filter((item) => item.name !== 'record_main');
    const boardItem = nodes.Nav.find((item) => item.name === 'contest_info_board');
    if (boardItem) boardItem.displayName = '比赛信息板';
    const order = [
        'homepage', 'problem_main', 'contest_main', 'contest_info_board',
        'discussion_main', 'training_main', 'homework_main', 'ranking',
    ];
    nodes.Nav.sort((a, b) => {
        const ai = order.indexOf(a.name);
        const bi = order.indexOf(b.name);
        const aOrder = ai === -1 ? order.length : ai;
        const bOrder = bi === -1 ? order.length : bi;
        return aOrder - bOrder;
    });
}

class ContestInfoBoardHandler extends Handler {
    renderTitle(str: string): string {
        if (str === 'contest_info_board') return '比赛信息板';
        return super.renderTitle(str);
    }

    @param('uid', Types.String, true)
    async get(domainId: string, uid = '') {
        const rules = Object.keys(ContestModel.RULES).filter((rule) => !ContestModel.RULES[rule].hidden);
        const groups = (await UserModel.listGroup(
            domainId,
            this.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST) ? undefined : this.user._id,
        )).map((group) => group.name);
        const filter = {
            rule: { $in: rules },
            endAt: { $lte: new Date() },
            ...(this.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST) ? {} : {
                $or: [
                    { maintainer: this.user._id },
                    { owner: this.user._id },
                    { assign: { $in: groups } },
                    { assign: { $size: 0 } },
                ],
            }),
        };
        const tdocs = await ContestModel.getMulti(domainId, filter)
            .sort({ endAt: -1, beginAt: -1, _id: -1 }).toArray();
        const pids = [...new Set(tdocs.flatMap((tdoc) => tdoc.pids || []))];
        const pdict = await ProblemModel.getList(
            domainId,
            pids,
            true,
            false,
            ProblemModel.PROJECTION_CONTEST_LIST,
        );

        // A correction submitted after a contest has no contest field. Looking
        // up accepted records by the problem IDs covers both contest and
        // post-contest submissions.
        let targetUid: number | null = null;
        if (isLoggedIn(this)) {
            if (!uid) targetUid = this.user._id;
            else if (UID_PATTERN.test(uid)) {
                const parsed = Number(uid);
                if (Number.isSafeInteger(parsed) && parsed > 0) {
                    const target = await UserModel.getById(domainId, parsed);
                    targetUid = target?._id || null;
                }
            }
        }
        const accepted = targetUid && pids.length
            ? await RecordModel.getMulti(domainId, {
                uid: targetUid,
                pid: { $in: pids },
                status: STATUS.STATUS_ACCEPTED,
            }).project({ pid: 1 }).toArray()
            : [];
        const acceptedPids = new Set(accepted.map((record) => record.pid));
        const contests: BoardContest[] = tdocs.map((tdoc) => ({
            tid: tdoc.docId.toString(),
            title: tdoc.title,
            rated: !!tdoc.rated,
            problems: (tdoc.pids || []).map((pid, index) => ({
                pid,
                letter: getAlphabeticId(index),
                title: pdict[pid]?.title || String(pid),
                accepted: acceptedPids.has(pid),
            })),
        }));
        const maxProblemCount = contests.reduce((max, contest) => Math.max(max, contest.problems.length), 0);
        const problemColumns = Array.from({ length: maxProblemCount }, (_, index) => getAlphabeticId(index));

        this.response.template = 'contest_info_board.html';
        const overrideNav = ((globalThis as any).Hydro?.ui?.nodes?.Nav || []).map((item) => ({
            ...item,
            args: { ...(item.args || {}) },
        }));
        const contestNav = overrideNav.find((item) => item.name === 'contest_main');
        if (contestNav) contestNav.args.prefix = 'contest_main';
        this.response.body = {
            contests,
            maxProblemCount,
            problemColumns,
            searchUid: uid,
            selectedUid: targetUid,
            loggedIn: isLoggedIn(this),
            pageTitle: '比赛信息板',
            overrideNav,
        };
    }
}

export async function apply(ctx: Context) {
    reorderNavigation();
    ctx.injectUI(
        'Nav',
        'contest_info_board',
        { prefix: 'contest_info_board', displayName: '比赛信息板', before: 'discussion_main' },
        PERM.PERM_VIEW_CONTEST,
    );
    reorderNavigation();
    // A few addons can register navigation entries after this plugin. Keep the
    // requested order when the first handler is created as well.
    ctx.on('handler/create', () => reorderNavigation());
    ctx.Route('contest_info_board', '/contest-board', ContestInfoBoardHandler, PERM.PERM_VIEW_CONTEST);
}
