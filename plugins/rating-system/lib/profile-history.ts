import { ContestModel, type DocType, type Handler, ObjectId, PERM, UserModel } from 'hydrooj';
import type { Collection } from 'mongodb';
import { ratedUserFilter } from './rating';

interface HistoryPoint {
    title: string;
    time: number;
    before: number;
    after: number;
    rank: number | null;
    participants: number | null;
    count: number;
    contestId: string;
}

export async function getProfileRatingHistory(h: Handler, uid: number, settlements: Collection): Promise<HistoryPoint[]> {
    if (!h.user.hasPerm(PERM.PERM_VIEW_CONTEST) || !h.user.hasPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD)) return [];
    const domainId = h.domain._id;
    const rows = await settlements.find(ratedUserFilter(domainId, uid), {
        projection: { contestId: 1, batchId: 1, endTime: 1, 'before.rating': 1, 'after.rating': 1, 'after.ratedCount': 1,
            actualRank: 1, participantCount: 1, ratingDelta: 1 },
    }).sort({ settledAt: 1, _id: 1 }).toArray();
    if (!rows.length) return [];

    const ids = [...new Map(rows.map((r) => [String(r.contestId), r.contestId])).values()];
    const [summaries, contests] = await Promise.all([
        settlements.find({ domainId, contestId: { $in: ids }, recordType: 'contest', reason: 'settled',
            active: true, pendingCommit: { $ne: true } }, { projection: { contestId: 1, batchId: 1 } })
            .sort({ settledAt: 1, _id: 1 }).toArray(),
        ContestModel.getMulti(domainId, { docId: { $in: ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id)) } })
            .project<DocType[30]>({ docId: 1, title: 1, rule: 1, owner: 1, maintainer: 1, assign: 1,
                beginAt: 1, endAt: 1, lockAt: 1, unlocked: 1, keepScoreboardHidden: 1 }).toArray(),
    ]);
    const needsGroup = (c: DocType[30]) => !!c.assign?.length && !h.user.own(c) && !h.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST);
    const groups = contests.some(needsGroup) ? (await UserModel.listGroup(domainId, h.user._id)).map((g) => g.name) : [];
    const visible = new Map(contests.filter((c) => ContestModel.RULES[c.rule] && !ContestModel.RULES[c.rule].hidden
        && ContestModel.isDone(c) && (!needsGroup(c) || c.assign?.some((g) => groups.includes(g)))
        && ContestModel.canShowScoreboard.call(h, c)
        && (!ContestModel.isLocked(c) || ContestModel.canViewHiddenScoreboard.call(h, c)))
        .map((c) => [String(c.docId), c]));
    const batches = new Map(summaries.map((s) => [String(s.contestId), String(s.batchId ?? '')]));
    const points = new Map<string, HistoryPoint>();
    for (const row of rows) {
        const id = String(row.contestId);
        const contest = visible.get(id);
        if (!contest || batches.get(id) !== String(row.batchId ?? '')) continue;
        const after = row.after?.rating;
        const before = row.before?.rating ?? (Number.isSafeInteger(row.ratingDelta) ? after - row.ratingDelta : NaN);
        const time = new Date(row.endTime ?? contest.endAt).getTime();
        if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(after) || after < 0 || !Number.isFinite(time)) continue;
        points.set(id, {
            contestId: id, title: contest.title, time, before, after, count: row.after.ratedCount,
            rank: Number.isFinite(row.actualRank) && row.actualRank > 0 ? row.actualRank : null,
            participants: Number.isSafeInteger(row.participantCount) && row.participantCount > 0 ? row.participantCount : null,
        });
    }
    return [...points.values()].sort((a, b) => a.time - b.time || a.count - b.count || a.contestId.localeCompare(b.contestId));
}
