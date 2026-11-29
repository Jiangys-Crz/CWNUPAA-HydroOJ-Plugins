import {
    ContestModel, ContestNotAttendedError, ContestNotLiveError, NotFoundError, ObjectId,
    param, PERM, PermissionError, ProblemModel, RecordModel, SettingModel, Types,
} from 'hydrooj';
import { ContestDetailBaseHandler } from 'hydrooj/src/handler/contest';
import { badge, elapsed, verdict } from './presentation';
import { lastVisibleTime } from './freeze';
import { boardUrl } from './league';

export class TeamRunsHandler extends ContestDetailBaseHandler {
    @param('tid', Types.ObjectId)
    @param('teamId', Types.Int)
    @param('pid', Types.PositiveInt)
    async get(domainId: string, tid: ObjectId, teamId: number, pid: number) {
        const { tdoc, tsdoc } = this;
        if (!tdoc || ContestModel.RULES[tdoc.rule]?.hidden || !tdoc.pids.includes(pid)) throw new NotFoundError();
        if (!tsdoc?.attend) throw new ContestNotAttendedError(domainId, tid);
        if (ContestModel.isNotStarted(tdoc) || (tdoc.duration && !tsdoc.startAt && !ContestModel.isDone(tdoc, tsdoc))) {
            throw new ContestNotLiveError(domainId, tid);
        }
        const own = teamId === (this.team ?? this.user._id);
        const realtime = Types.Boolean[0](this.request.query.realtime);
        if (realtime && !this.user.own(tdoc)) this.checkPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        if (!own) this.checkPerm(PERM.PERM_VIEW_RECORD);
        const visible = own ? ContestModel.canShowSelfRecord : ContestModel.canShowRecord;
        if (!ContestModel.canShowScoreboard.call(this, tdoc) || !visible.call(this, tdoc)) {
            throw new PermissionError(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        }
        const team = own ? tsdoc : await ContestModel.getStatus(domainId, tid, teamId);
        if (!team?.attend) throw new NotFoundError();
        const [pdoc, records] = await Promise.all([
            ProblemModel.get(domainId, pid, ['title']),
            RecordModel.getMulti(domainId, {
                contest: tid, pid, hackTarget: null, uid: team.members?.length ? { $in: team.members } : teamId,
            }, { projection: { _id: 1, lang: 1, status: 1, pid: 1, uid: 1, contest: 1, domainId: 1 } })
                .sort({ _id: -1 }).toArray(),
        ]);
        const start = tdoc.duration && team.startAt ? team.startAt : tdoc.beginAt;
        const cutoff = lastVisibleTime(tdoc);
        const locked = !realtime && Date.now() > cutoff;
        const runs = records.map((record) => {
            const frozen = locked && +record._id.getTimestamp() > cutoff;
            const projected = this.user.own(tdoc) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST) ? record
                : ContestModel.applyProjection(tdoc, record, this.user);
            return { time: elapsed(+start, record._id), language: SettingModel.langs[record.lang]?.display || record.lang,
                result: frozen ? { text: 'pending', state: 'pending' } : verdict(projected.status),
                href: frozen ? null : this.url('record_detail', { rid: record._id }) };
        });
        this.response.body = { tid, boardUrl: boardUrl(this, tdoc), p: badge(tdoc, pid, tdoc.pids.indexOf(pid), pdoc?.title), runs };
        this.response.template = this.request.query.partial === '1' ? 'domjudge/run_table.html' : 'domjudge/runs.html';
        this.response.addHeader('Cache-Control', 'private, no-store');
    }
}
