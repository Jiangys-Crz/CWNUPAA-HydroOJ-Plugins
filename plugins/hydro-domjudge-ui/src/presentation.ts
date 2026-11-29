import { ContestModel, ObjectId, RecordModel, SettingModel, STATUS, STATUS_CODES, STATUS_TEXTS } from 'hydrooj';
import { getAlphabeticId } from '@hydrooj/utils';
import type { BaseUserDict, ContestClarificationDoc, ContestJournalEntry, ContestStat, RecordDoc, ScoreboardNode, ScoreboardRow, Tdoc } from 'hydrooj/src/interface';

const labels: Partial<Record<STATUS, string>> = {
    [STATUS.STATUS_ACCEPTED]: 'correct', [STATUS.STATUS_WRONG_ANSWER]: 'wrong-answer',
    [STATUS.STATUS_TIME_LIMIT_EXCEEDED]: 'timelimit', [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED]: 'memory-limit',
    [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED]: 'output-limit', [STATUS.STATUS_RUNTIME_ERROR]: 'run-error',
    [STATUS.STATUS_COMPILE_ERROR]: 'compiler-error', [STATUS.STATUS_SYSTEM_ERROR]: 'judge-error',
};

export function verdict(status?: STATUS) {
    if (status == null) return { text: 'submitted', state: 'neutral' };
    const state = STATUS_CODES[status];
    if (state === 'pending' || state === 'progress') return { text: 'pending', state: 'pending' };
    return { text: labels[status] || STATUS_TEXTS[status] || 'unknown',
        state: state === 'pass' ? 'correct' : state === 'fail' ? 'incorrect' : 'neutral' };
}

export const pendingStatuses = Object.keys(STATUS_CODES).map(Number).filter((status) => verdict(status).state === 'pending');

export function elapsed(start: number, id: ObjectId) {
    return contestTime(start, +id.getTimestamp());
}

function contestTime(start: number, at: number) {
    const minutes = Math.floor((at - start) / 60000);
    if (minutes < 0) return 'Before contest';
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

export function badge(tdoc: Tdoc, pid: number, i: number, title?: string) {
    const balloon = tdoc.balloon?.[pid];
    const value = typeof balloon === 'string' ? balloon : balloon?.color;
    const color = value && /^(#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,20})$/i.test(value) ? value : '#ffffff';
    let foreground = `contrast-color(${color})`;
    let border = 'rgba(0, 0, 0, .25)';
    if (color.startsWith('#')) {
        const hex = color.length <= 5 ? [...color.slice(1)].map((d) => d + d).join('') : color.slice(1);
        const alpha = hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1;
        const channels = [0, 2, 4].map((j) => Math.round(parseInt(hex.slice(j, j + 2), 16) * alpha + 255 * (1 - alpha)));
        const [r, g, b] = channels.map((n) => (n / 255) ** 2.4);
        const luminance = .2126 * r + .7152 * g + .0722 * b;
        foreground = luminance ** .56 > 1 - luminance ** .65 ? '#000' : '#fff';
        border = `rgb(${channels.map((n) => Math.max(0, n - 64)).join(' ')})`;
    }
    return { pid, letter: getAlphabeticId(i), title, color, foreground, border };
}

export function languages(tdoc: Tdoc, domainLangs?: string, range?: Record<string, string>) {
    const domain = domainLangs?.split(',').map((id) => id.trim()).filter(Boolean);
    const ids = range ? Object.keys(range) : Object.keys(SettingModel.langs).filter((id) => {
        const lang = SettingModel.langs[id];
        return (!domain?.length || domain.includes(id)) && (!tdoc.langs?.length || tdoc.langs.includes(id))
            && (!lang.hidden || !!domain?.length || !!tdoc.langs?.length) && !lang.remote;
    });
    return ids.filter((id) => !SettingModel.langs[id]?.disabled).map((id) => {
        const lang = SettingModel.langs[id];
        const ext = lang?.code_file?.split('.').pop() || id;
        const extensions = [ext];
        if (['cc', 'cpp', 'cxx'].includes(ext)) extensions.push('cc', 'cpp', 'cxx', 'c++');
        return { id, label: id === '_' ? 'Answer file' : lang?.display || range?.[id] || id, extensions: [...new Set(extensions)].join(' ') };
    });
}

export function personalScore(tdoc: Tdoc, cached: ContestStat['detail'], journal: ContestJournalEntry[], records: RecordDoc[]) {
    // A record/change can reach Home before Hydro updates the contest journal.
    // Use the same projected verdicts as the submissions table, keeping older journal entries.
    const runs = new Map(journal.map((run) => [run.rid.toHexString(), run]));
    for (let i = records.length - 1; i >= 0; i--) {
        const { _id, pid, status, score, hackTarget } = records[i];
        if (hackTarget) continue;
        const id = _id.toHexString();
        const logged = runs.get(id);
        if (status == null) runs.delete(id);
        else if (logged?.status !== status) runs.set(id, { ...logged, rid: _id, pid, status, score: score ?? logged?.score ?? 0 });
    }
    const detail = { ...cached };
    const pending = new Map<number, number>();
    const settled: ContestJournalEntry[] = [];
    for (const run of runs.values()) {
        if (pendingStatuses.includes(run.status)) {
            pending.set(run.pid, (pending.get(run.pid) || 0) + 1);
            if (detail[run.pid]?.rid?.equals(run.rid)) delete detail[run.pid];
        } else settled.push(run);
    }
    // Score finished runs with the installed ACM rule. A team's private Home includes its post-freeze verdicts.
    settled.sort((a, b) => +a.rid.getTimestamp() - +b.rid.getTimestamp());
    Object.assign(detail, ContestModel.RULES.acm.stat({ ...tdoc, lockAt: undefined }, settled).detail);
    let solved = 0;
    let seconds = 0;
    const cells = tdoc.pids.map((pid) => {
        const entry = detail[pid];
        const waiting = pending.get(pid) || 0;
        if (waiting && entry?.status !== STATUS.STATUS_ACCEPTED) {
            const rejected = entry?.naccept || 0;
            return { state: 'pending', minute: null, rejected, pending: waiting, attempts: rejected + waiting };
        }
        if (!entry || entry.status == null) return null;
        const accepted = entry.status === STATUS.STATUS_ACCEPTED;
        if (accepted) {
            solved++;
            seconds += entry.time ?? ((entry.real || 0) + (entry.penalty || 0));
        }
        return {
            state: accepted ? 'correct' : verdict(entry.status).state === 'pending' ? 'pending' : 'incorrect',
            minute: accepted ? Math.floor((entry.real || 0) / 60) : null,
            attempts: (entry.naccept || 0) + Number(accepted),
        };
    });
    return { solved, penalty: Math.floor(seconds / 60), cells };
}

function minutes(clock = '') {
    const [hours, mins] = clock.split(':').map(Number);
    return Number.isFinite(hours + mins) ? hours * 60 + mins : 0;
}

// Hydro's default ACM board supplies presentation cells, already ranked and masked at lockAt.
// Read only its public check mark, penalty count, pending count and H:MM time.
function boardCell(cell: ScoreboardNode) {
    if (!cell.value) return null;
    const [mark, at] = cell.value.split('\n');
    if (cell.score === 100) {
        const rejected = Number(/^\+(\d+)/.exec(mark)?.[1] || 0);
        return { state: cell.style ? 'first' : 'correct', minute: minutes(at), rejected, pending: 0, attempts: rejected + 1 };
    }
    const rejected = Number(/^-(\d+)/.exec(mark)?.[1] || 0);
    const pending = Number(/>\+(\d+)</.exec(mark)?.[1] || 0);
    return { state: pending ? 'pending' : 'incorrect', minute: null, rejected, pending, attempts: rejected + pending };
}

export function acmBoard(rows: ScoreboardRow[], users: BaseUserDict, uid: number, names?: Record<string, string>) {
    const header = rows[0];
    if (header?.[0]?.type !== 'rank' || header[1]?.type !== 'user' || header[2]?.type !== 'solved'
        || header.slice(3).some((c) => c.type !== 'problem')) return null;
    const totals = header.slice(3).map(() => ({ accepted: 0, rejected: 0, pending: 0, first: null as number | null }));
    let totalSolved = 0;
    const teams = rows.slice(1).map((row) => {
        const [rank, team, score, ...cells] = row;
        const [solved, clock] = score.value.split('\n');
        const user = users[team.raw] as (typeof users[number] & { teamMembers?: number[] }) | undefined;
        const scores = cells.map(boardCell);
        totalSolved += Number(solved);
        scores.forEach((cell, i) => {
            if (!cell) return;
            const total = totals[i];
            if (cell.minute !== null) {
                total.accepted++;
                total.first = Math.min(total.first ?? cell.minute, cell.minute);
            }
            total.rejected += cell.rejected;
            total.pending += cell.pending;
        });
        return {
            uid: team.raw as number, rank: rank.value === '0' ? '*' : rank.value, own: team.raw === uid,
            name: names?.[team.raw] || user?.displayName || user?.uname || team.value,
            members: user?.teamMembers?.map((id) => users[id]?.uname).filter(Boolean),
            solved, penalty: minutes(clock), cells: scores,
        };
    });
    return { teams, totals, totalSolved };
}

export function clarificationRows(threads: ContestClarificationDoc[]) {
    const incoming = [];
    const requests = [];
    for (const thread of threads) {
        const lastReply = thread.reply?.at(-1);
        if (lastReply || !thread.owner) {
            incoming.push({ thread, message: lastReply || thread, to: thread.owner ? 'you' : 'all' });
        }
        if (thread.owner) requests.push({ thread, message: thread, to: 'jury' });
    }
    incoming.sort((a, b) => b.message._id.toHexString().localeCompare(a.message._id.toHexString()));
    return { incoming, requests };
}

const shades = {
    correct: ['#eee', '#dcffe4', '#bef5cb', '#85e89d', '#34d058', '#28a745', '#22863a', '#176f2c', '#165c26', '#144620'],
    incorrect: ['#eee', '#ffdce0', '#fdaeb7', '#f97583', '#ea4a5a', '#d73a49', '#cb2431', '#b31d28', '#9e1c23', '#86181d'],
    frozen: ['#eee', '#dbedff', '#c8e1ff', '#79b8ff', '#2188ff', '#0366d6', '#005cc5', '#044289', '#032f62', '#05264c'],
};

const failedStatuses = Object.entries(STATUS_CODES).filter(([, state]) => state === 'fail').map(([id]) => Number(id));

interface ActivityCount {
    _id: { pid: number; index: number };
    total: number;
    correct: number;
    incorrect: number;
}

export async function contestActivity(tdoc: Tdoc, now: number, freeze: number) {
    const start = +tdoc.beginAt;
    const end = +tdoc.endAt;
    const binCount = 20;
    const width = Math.max(1, (end - start) / binCount);
    const bins = new Map(tdoc.pids.map((pid) => [pid, Array.from({ length: binCount }, (_, i) => {
        const until = Math.min(end, start + (i + 1) * width);
        return { correct: 0, incorrect: 0, frozen: until > freeze,
            range: `${contestTime(start, start + i * width)}–${contestTime(start, until)}` };
    })]));
    // Contest records use second-precision ObjectIds. Include the opening second
    // and place submissions at either clock boundary in the nearest chart bin.
    const elapsedMs = { $subtract: [{ $toDate: '$_id' }, tdoc.beginAt] };
    const index = { $floor: { $divide: [elapsedMs, width] } };
    const counts = await RecordModel.coll.aggregate<ActivityCount>([
        { $match: {
            domainId: tdoc.domainId, contest: tdoc.docId, pid: { $in: tdoc.pids }, hackTarget: null,
            _id: {
                $gte: ObjectId.createFromTime(Math.floor(start / 1000)),
                $lt: ObjectId.createFromTime(Math.floor(Math.min(now, end) / 1000) + 1),
            },
        } },
        { $group: {
            _id: { pid: '$pid', index: { $min: [binCount - 1, { $max: [0, index] }] } },
            total: { $sum: 1 },
            correct: { $sum: { $cond: [{ $eq: ['$status', STATUS.STATUS_ACCEPTED] }, 1, 0] } },
            incorrect: { $sum: { $cond: [{ $in: ['$status', failedStatuses] }, 1, 0] } },
        } },
    ]).toArray();
    const max = { correct: 0, incorrect: 0 };
    for (const { _id, total, correct, incorrect } of counts) {
        const bin = bins.get(_id.pid)![_id.index];
        // Both rows of a frozen interval show the same contest-wide total.
        bin.correct = bin.frozen ? total : correct;
        bin.incorrect = bin.frozen ? total : incorrect;
        max.correct = Math.max(max.correct, bin.correct);
        max.incorrect = Math.max(max.incorrect, bin.incorrect);
    }
    return Object.fromEntries([...bins].map(([pid, series]) => [pid, (['correct', 'incorrect'] as const).map((result) =>
        series.map((bin) => {
            const kind = bin.frozen ? 'frozen' : result;
            const count = bin[result];
            const scale = bin.frozen ? Math.max(max.correct, max.incorrect) : max[result];
            return {
                color: shades[kind][Math.ceil(count * 9 / (scale || 1))],
                label: `${bin.range} · all teams · ${count} ${kind} submission${count === 1 ? '' : 's'}`,
            };
        }))]));
}
