import { ContestModel, Context, STATUS, UserModel } from 'hydrooj';
import type { ContestRule, ContestStatusDoc, Tdoc } from 'hydrooj/src/interface';

// Hydro's scorer accepts the last visible millisecond. DOMjudge freezes XCPC
// submissions starting at the configured instant, including that second.
export function lastVisibleTime(tdoc: Tdoc) {
    if (!tdoc.lockAt || tdoc.unlocked) return Infinity;
    return +tdoc.lockAt - (tdoc.rule === 'acm' ? 1 : 0);
}

export function registerFreeze(ctx: Context) {
    const rule = ContestModel.RULES.acm;
    const original = rule.scoreboard;
    const scoreboard: ContestRule['scoreboard'] = async (config, translate, tdoc, pdict, cursor) => {
        if (!tdoc.lockAt || Date.now() < +tdoc.lockAt) return original(config, translate, tdoc, pdict, cursor);

        // The native handler has authorized the view. Its lockAt distinguishes
        // published standings from the jury's realtime standings. Release sets
        // unlocked before Hydro finishes updating every team's cached totals.
        const lockAt = config.lockAt && !tdoc.unlocked ? new Date(+config.lockAt - 1) : undefined;
        const view = { ...config, lockAt };
        // The league's stat() already makes the boundary exclusive.
        const scoringContest = { ...tdoc, lockAt: lockAt && global.addons['trccpc-cloud'] ? tdoc.lockAt : lockAt };
        const teams: ContestStatusDoc[] = await cursor.toArray();
        const first: Record<number, number> = {};
        for (const team of teams) {
            if (team.journal?.length) Object.assign(team, rule.stat(scoringContest, team.journal));
            const cells = (lockAt ? team.display : team.detail) || {};
            for (const [pid, cell] of Object.entries(cells)) {
                if (cell.status !== STATUS.STATUS_ACCEPTED || !cell.rid) continue;
                first[+pid] = Math.min(first[+pid] ?? Infinity, +cell.rid.getTimestamp());
            }
        }
        teams.sort((a, b) => (b.accept || 0) - (a.accept || 0) || (a.time || 0) - (b.time || 0));
        const ranked = await ctx.db.ranked(teams, (a, b) => (a.accept || 0) === (b.accept || 0) && (a.time || 0) === (b.time || 0));
        const uids = teams.flatMap((team) => [team.uid, ...(tdoc.allowTeam ? team.members || [] : [])]);
        const users = await UserModel.getListForRender(tdoc.domainId, uids, config.showDisplayName ? ['displayName'] : []);
        for (const team of teams) {
            if (tdoc.allowTeam && team.members?.length && users[team.uid]) {
                Object.assign(users[team.uid], { teamMembers: team.members.filter((uid) => users[uid]) });
            }
        }
        const header = await rule.scoreboardHeader(view, translate, scoringContest, pdict);
        const rows = await Promise.all(ranked.map(([rank, team]) =>
            rule.scoreboardRow(view, translate, scoringContest, pdict, users[team.uid], rank, team, { first })));
        return [[header, ...rows], users];
    };
    // Both UI modes and Hydro's exports call this scorer. Only the in-memory
    // view is recalculated; manual release still goes through Hydro.
    ctx.effect(() => {
        rule.scoreboard = scoreboard;
        return () => { if (rule.scoreboard === scoreboard) rule.scoreboard = original; };
    });
}
