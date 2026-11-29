import { ContestModel, ContestNotAttendedError, Context, formatSeconds, Handler, PERM, Types, ValidationError } from 'hydrooj';
import type { ScoreboardRow, Tdoc } from 'hydrooj';
import type { BoardGroup } from './board-filters';
import { boardMedals, contestMedalPolicy, isLeagueContest } from './medals';
import type { ContestDetailHandler } from 'hydrooj/src/handler/contest';

const scopes = ['LEAGUE', 'BESTI', 'CWNU', 'XJU'] as const;
const schools: Record<string, string> = require('../league/schools.json');
type Scope = (typeof scopes)[number];
interface LeagueResult {
    rows: { id: string; solved: number; penalty: number; last: number }[];
    board: {
        contest: { group: Record<string, string> };
        teams: { team_id: string; name: string; group: string[] }[];
        trccpc: {
            ranked: { id: string; rank: number; solved: number }[];
        };
    };
}

export function boardUrl(handler: Handler, tdoc: Tdoc) {
    return global.addons['trccpc-cloud']
        ? handler.url('contest_scoreboard_view', { tid: tdoc.docId, view: 'domjudge' })
        : handler.url('contest_scoreboard', { tid: tdoc.docId });
}

// Use Hydro's own handler so the proctor, rating and contest access checks run
// on the same route as every other scoreboard view.
export function registerLeagueView(ctx: Context) {
    if (!global.addons['trccpc-cloud']) return;
    // The rating addon lets users choose their participation on registration.
    // A rostered observer can withdraw and rejoin, retaining school eligibility.
    function rosterObserver(h: ContestDetailHandler): h is ContestDetailHandler & { tdoc: Tdoc } {
        const profile = h.user._udoc.trccpc;
        return !!(h.tdoc?.domjudgeUi?.league && profile?.leagueEligible === false
            && h.tdoc.assign?.includes('trccpc-' + profile.stage + '-' + h.tdoc.docId));
    }
    ctx.on('handler/before/ContestDetail#post', (h: ContestDetailHandler) => {
        if (h.args.operation !== 'attend' || !rosterObserver(h) || h.args.ratingAction === 'cancel') return;
        if (Types.Boolean[0](h.args.ratingParticipation)) {
            throw new ValidationError('ratingParticipation', null, '联赛名单登记为打星参赛，校内参评资格单独计算。');
        }
    });
    ctx.on('handler/after/ContestDetail#post', async (h: ContestDetailHandler) => {
        if (h.args.operation !== 'attend' || !rosterObserver(h) || h.args.ratingAction === 'cancel') return;
        // Unrated Hydro registration has no participation choice.
        const status = await ContestModel.getStatus(h.domain._id, h.tdoc.docId, h.user._id);
        if (status?.attend && !status.unrank) await ContestModel.setStatus(h.domain._id, h.tdoc.docId, h.user._id, { unrank: 1 });
    });
    ctx.inject(['scoreboard'], (c) => {
        const register = () => {
            if (c.scoreboard.getView('domjudge')) return;
            c.scoreboard.addView('domjudge', 'DOMjudge UI', { tdoc: 'tdoc', groups: 'groups', realtime: Types.Boolean[0] }, {
                supportedRules: ['*'],
                checker() { return !!this.tsdoc?.attend; },
                async display({ tdoc, groups, realtime }) {
                    if (!this.tsdoc?.attend) throw new ContestNotAttendedError(tdoc.domainId, tdoc.docId);
                    if (realtime && !this.user.own(tdoc)) this.checkPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
                    const [, rows, udict, pdict] = await ContestModel.getScoreboard.call(this, tdoc.domainId, tdoc.docId, {
                        isExport: false, showDisplayName: false,
                        lockAt: !realtime && !tdoc.unlocked ? tdoc.lockAt : undefined,
                    });
                    this.response.body = { tdoc, tsdoc: this.tsdocAsPublic(), rows, udict, pdict, groups,
                        availableViews: c.scoreboard.getAvailableViews(tdoc.rule, this), page_name: 'contest_scoreboard' };
                    this.response.template = 'contest_scoreboard.html';
                    this.response.addHeader('Cache-Control', 'private, no-store');
                },
            });
        };
        register();
        // trccpc-cloud replaces the host's view registry on app/started.
        c.on('app/ready', register);
    });
}

export async function leagueStandings(tdoc: Tdoc, rows: ScoreboardRow[], requested: string | undefined, realtime: boolean) {
    if (!isLeagueContest(tdoc)) return;
    const scope = scopes.find((value) => value === (requested || 'LEAGUE'));
    if (!scope) throw new ValidationError('scope');
    const provider: { dataset(tdoc: Tdoc, scope: Scope, realtime: boolean): Promise<LeagueResult> } = require(global.addons['trccpc-cloud']);
    const scoped = provider.dataset(tdoc, scope, realtime);
    const [{ board, rows: scores }, overall] = await Promise.all([
        scoped, scope === 'LEAGUE' ? scoped : provider.dataset(tdoc, 'LEAGUE', realtime),
    ]);
    const rank = new Map(board.trccpc.ranked.map((team) => [team.id, team.rank]));
    const score = new Map(scores.map((team) => [team.id, team]));
    const header = rows[0] || [];
    const teamCol = header.findIndex((cell) => cell.type === 'user');
    const rankCol = header.findIndex((cell) => cell.type === 'rank');
    const scoreCol = header.findIndex((cell) => cell.type === 'solved');
    if (Math.min(teamCol, rankCol, scoreCol) < 0) return;

    // A school view has its own ranks. Its DOMjudge medals still use the full
    // league ranking at the same freeze boundary as the displayed scores.
    const teams = rows.slice(1).flatMap((row) => {
        const result = score.get(String(row[teamCol].raw));
        if (!result) return [];
        const copy: ScoreboardRow = row.slice();
        copy.raw = row.raw;
        copy[rankCol] = { ...row[rankCol], value: String(rank.get(result.id) || 0) };
        copy[scoreCol] = { ...row[scoreCol], value: result.solved + '\n' + formatSeconds(result.penalty * 60, false) };
        return [{ row: copy, result }];
    }).sort((a, b) => b.result.solved - a.result.solved || a.result.penalty - b.result.penalty
        || a.result.last - b.result.last || a.result.id.localeCompare(b.result.id));
    const visible = new Set(teams.map((t) => t.result.id));
    const names = Object.fromEntries(board.teams.filter((t) => visible.has(t.team_id)).map((t) => [t.team_id, t.name]));
    const groups: BoardGroup[] = Object.entries(board.contest.group)
        .filter(([id]) => id !== 'official' && id !== 'unofficial')
        .map(([id, name]) => ({ id, name, uids: board.teams.filter((t) => visible.has(t.team_id) && t.group.includes(id)).map((t) => +t.team_id) }));
    const standings = [header, ...teams.map((t) => t.row)];
    const medals = boardMedals(standings, contestMedalPolicy(tdoc), overall.board.trccpc.ranked);
    return { rows: standings, groups, medals, names, scope, schools: Object.values(schools) };
}
