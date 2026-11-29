import type { ScoreboardRow, Tdoc } from 'hydrooj/src/interface';

export const medalTiers = ['gold', 'silver', 'bronze'] as const;
type Medal = typeof medalTiers[number];
export type MedalQuotas = Record<Medal, number>;
export type MedalMode = 'count' | 'percent';
export interface MedalPolicy { mode: MedalMode; values: MedalQuotas }
export const defaultMedalPercentages: MedalQuotas = { gold: 10, silver: 20, bronze: 30 };

interface MedalStanding { id: string | number; rank: number; solved: number }

export function isLeagueContest(tdoc?: Tdoc) {
    return !!(tdoc?.domjudgeUi?.league && tdoc.rule === 'acm' && global.addons['trccpc-cloud']);
}

export function contestMedalPolicy(tdoc?: Tdoc): MedalPolicy {
    const options = tdoc?.domjudgeUi;
    // Before units were stored, league awards followed the 10/20/30 rule and
    // ordinary contests used the three fixed counts.
    const mode = options?.medalMode ?? (isLeagueContest(tdoc) ? 'percent' : 'count');
    const values = mode === 'percent' ? options?.medalPercentages ?? defaultMedalPercentages
        : options?.medals ?? { gold: 0, silver: 0, bronze: 0 };
    return { mode, values };
}

function nativeStandings(rows: ScoreboardRow[], userColumn: number): MedalStanding[] {
    const rank = rows[0].findIndex((c) => c.type === 'rank');
    const score = rows[0].findIndex((c) => c.type === 'solved' || c.type === 'total_score');
    if (rank < 0 || score < 0) return [];
    return rows.slice(1).map((row) => ({
        id: row[userColumn].raw, rank: Number(row[rank].value), solved: parseFloat(row[score].value),
    }));
}

export function boardMedals(rows: ScoreboardRow[], policy: MedalPolicy, leagueRanked?: MedalStanding[]) {
    const medals: Record<number, Medal> = {};
    const team = rows[0]?.findIndex((c) => c.type === 'user') ?? -1;
    if (team < 0 || !medalTiers.some((tier) => policy.values[tier] > 0)) return medals;
    const eligible = (leagueRanked ?? nativeStandings(rows, team)).filter((t) => t.rank > 0 && t.solved > 0);
    const [gold, silver, bronze] = medalTiers.map((tier) => policy.mode === 'percent'
        ? Math.ceil(eligible.length * Math.round(policy.values[tier] * 100) / 10000)
        : policy.values[tier]);
    // Fixed counts reserve individual slots. Percentage cutoffs use the official
    // competition rank, so a tie at a boundary shares the higher medal.
    const places = new Map(eligible.map((t, i) => [Number(t.id), policy.mode === 'percent' ? t.rank : i + 1]));
    for (const row of rows.slice(1)) {
        const uid = row[team].raw;
        const place = places.get(uid);
        if (!place) continue;
        if (place <= gold) medals[uid] = 'gold';
        else if (place <= gold + silver) medals[uid] = 'silver';
        else if (place <= gold + silver + bronze) medals[uid] = 'bronze';
    }
    return medals;
}
