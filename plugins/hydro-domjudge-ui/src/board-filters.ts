import type { GDoc, ScoreboardRow } from 'hydrooj/src/interface';
import type { Affiliation } from './settings';
import { schoolKey } from './school-import';

const fields = [
    ['affiliations', 'Affiliations'],
    ['categories', 'Categories'],
    ['groups', 'Groups'],
] as const;
type Field = typeof fields[number][0];
export type BoardGroup = Pick<GDoc, 'name' | 'uids'> & { id?: string };
interface Filter {
    key: Field;
    label: string;
    options: { value: string; name: string; selected: boolean }[];
}

function rankSubset(rows: ScoreboardRow[], rankColumn: number) {
    let count = 0;
    let rank = 0;
    let previous: string | undefined;
    return rows.map((row) => {
        const original = row[rankColumn]?.value;
        if (!(Number(original) > 0)) return row;
        count++;
        // Hydro's rank preserves ties even when the displayed score or time is rounded.
        if (original !== previous) rank = count;
        previous = original;
        if (String(rank) === original) return row;
        const copy: ScoreboardRow = row.slice();
        copy.raw = row.raw;
        copy[rankColumn] = { ...row[rankColumn], value: String(rank) };
        return copy;
    });
}

export function filterScoreboard(
    rows: ScoreboardRow[], rosters: Map<number, number[]>, schools: Record<number, Affiliation>,
    groups: BoardGroup[], query: URLSearchParams, knownSchools: string[] = [],
) {
    const header = rows[0] || [];
    const teamColumn = header.findIndex((cell) => cell.type === 'user');
    const rankColumn = header.findIndex((cell) => cell.type === 'rank');
    const filters: Filter[] = [];
    const active: Field[] = [];
    if (teamColumn < 0) return { rows, filters, active, teamColumn, rankColumn };

    // Personal groups and generated stage enrollment groups are only used for access.
    const selectableGroups = groups.filter(({ name }) =>
        !Number.isSafeInteger(+name) && !/^trccpc-(?:warmup|final)-[a-f\d]{24}$/i.test(name));
    const groupsByMember = new Map<number, string[]>();
    const groupNames = new Map<string, string>();
    for (const group of selectableGroups) {
        const value = group.id || group.name;
        if (groupNames.has(value)) continue;
        groupNames.set(value, group.name);
        for (const uid of group.uids) {
            const names = groupsByMember.get(uid) || [];
            names.push(value);
            groupsByMember.set(uid, names);
        }
    }
    const affiliationNames = new Map(knownSchools.map((name) => [schoolKey(name), name]));
    const categoryNames = new Map([['0', 'Official'], ['1', 'Unofficial']]);
    const teams = rows.slice(1).map((row) => {
        const uid = row[teamColumn].raw;
        const rank = row[rankColumn]?.value;
        const affiliations = (schools[uid]?.organizations || []).map((name) => {
            const key = schoolKey(name);
            if (!affiliationNames.has(key)) affiliationNames.set(key, name);
            return key;
        });
        const members = [uid, ...(rosters.get(uid) || [])];
        return {
            row, affiliations, categories: rank === '0' ? ['1'] : Number(rank) > 0 ? ['0'] : [],
            groups: [...new Set(members.flatMap((id) => groupsByMember.get(id) || []))],
        };
    });
    let visible = teams;
    for (const [key, label] of fields) {
        const values = new Set(teams.flatMap((team) => team[key]));
        if (key === 'affiliations') for (const school of affiliationNames.keys()) values.add(school);
        if (key === 'categories' && (values.size || knownSchools.length)) for (const value of categoryNames.keys()) values.add(value);
        if (key === 'groups') for (const group of selectableGroups) if (group.id) values.add(group.id);
        if (!values.size) continue;
        const requested = query.getAll(key);
        const selected = new Set((key === 'affiliations' ? requested.map(schoolKey) : requested).filter((v) => values.has(v)));
        const names = key === 'affiliations' ? affiliationNames : key === 'categories' ? categoryNames : groupNames;
        const options = [...values].map((value) => ({ value, name: names?.get(value) || value, selected: selected.has(value) }));
        filters.push({ key, label, options: options.sort((a, b) => a.name.localeCompare(b.name)) });
        if (selected.size) {
            active.push(key);
            visible = visible.filter((team) => team[key].some((value) => selected.has(value)));
        }
    }
    const result = visible.length === teams.length ? rows : [header, ...rankSubset(visible.map((t) => t.row), rankColumn)];
    return { rows: result, filters, active, teamColumn, rankColumn };
}
