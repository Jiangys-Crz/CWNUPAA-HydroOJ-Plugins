import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
    BadRequestError, ContestModel, ContestNotEndedError, Context, CreateError, db, Handler, NotFoundError, ObjectId,
    param, PERM, PermissionError, PRIV, ProblemModel, Schema, StorageModel, Types, UserModel,
    RecordModel, STATUS,
} from 'hydrooj';
import {
    aggregateComparisons, analyzeGroup, checkEngine, codeLines, comparisonBatches, comparisonsForBatch, EngineOptions,
    languageFor, languageLabel, percent, severity, Submission,
} from '../lib/engine';
import { submissionTiming } from '../lib/submission-time';

const pluginRoot = existsSync(path.join(__dirname, 'package.json')) ? __dirname : path.dirname(__dirname);

export const Config = Schema.object({
    parserPath: Schema.string().default(path.join(pluginRoot, 'engine/tokens')).description('语法解析器目录'),
    heapMb: Schema.number().default(1024).min(256).max(8192).description('引擎内存上限（MB）'),
    timeoutSeconds: Schema.number().default(600).min(30).max(7200).description('每组查重超时（秒）'),
    maxSubmissions: Schema.number().default(10000).min(2).max(100000).description('单场比赛最多提交数，超出时明确报错'),
    maxGroupSize: Schema.number().default(400).min(2).max(2000).description('单批最多提交数，较大题目自动分批覆盖全部比较'),
    maxCodeBytes: Schema.number().default(256 * 1024).min(1024).description('单份代码大小上限'),
    maxTotalBytes: Schema.number().default(128 * 1024 * 1024).min(1024).description('单场代码总大小上限'),
});
type ConfigValue = ReturnType<typeof Config>;
const CodeCheckError = CreateError('CodeCheckError', BadRequestError, '{0}');

function canManage(h: Handler, contest: any) {
    if (!h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return false;
    if (h.user.own(contest)) return true;
    // Keep the Rating plugin's pre-contest/ongoing restrictions: only this
    // contest's publisher and maintainers can see everyone else's source then.
    return ContestModel.isDone(contest) && h.user.hasPerm(PERM.PERM_EDIT_CONTEST)
        && (h.user.hasPerm(PERM.PERM_READ_RECORD_CODE) || h.user.hasPriv(PRIV.PRIV_READ_RECORD_CODE));
}

async function readCode(record: any, limit: number): Promise<string> {
    if (typeof record.code === 'string' && record.code.length) {
        if (Buffer.byteLength(record.code) > limit) throw new Error('代码超过大小上限');
        return record.code;
    }
    const fileId = record.files?.code?.split('#')[0];
    if (!fileId || !/^[\w/-]+$/.test(fileId)) throw new Error('未保存可读取的源代码');
    const stream = await StorageModel.get(`submission/${fileId}`);
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of stream) {
        const data = Buffer.from(chunk);
        bytes += data.length;
        if (bytes > limit) { stream.destroy(); throw new Error('代码超过大小上限'); }
        chunks.push(data);
    }
    const code = Buffer.concat(chunks).toString('utf8');
    if (!code.trim()) throw new Error('代码为空');
    return code;
}

export async function apply(ctx: Context, suppliedConfig: Partial<ConfigValue> = {}) {
    const config: ConfigValue = {
        parserPath: path.join(pluginRoot, 'engine/tokens'), heapMb: 1024,
        timeoutSeconds: 600, maxSubmissions: 10000, maxGroupSize: 400,
        maxCodeBytes: 256 * 1024, maxTotalBytes: 128 * 1024 * 1024, ...suppliedConfig,
    };
    const jobs = (db as any).collection('code-check.job');
    const pairs = (db as any).collection('code-check.pair');
    const sources = (db as any).collection('code-check.source');
    const locks = (db as any).collection('code-check.lock');
    const owner = randomUUID();
    let running = false;
    let disposed = false;
    let controller: AbortController | null = null;
    let currentJobId: ObjectId | null = null;
    const engineOptions = (minTokens = 9): EngineOptions => ({
        parserPath: path.resolve(config.parserPath), workerPath: path.join(pluginRoot, 'token-worker.js'), heapMb: config.heapMb,
        timeoutSeconds: config.timeoutSeconds, minTokens, signal: controller?.signal,
    });

    async function run(job: any) {
        await checkEngine(engineOptions(job.minTokens));
        // Only records present at launch are included. No accepted-only/latest-only
        // filtering, and no submissions from another domain or contest.
        const cursor = RecordModel.getMulti(job.domainId, {
            contest: job.contestId, pid: { $in: job.pids }, _id: { $lte: job.snapshotId },
            ...job.submissionScope === 'accepted' ? { status: STATUS.STATUS_ACCEPTED } : {},
        }).project({ uid: 1, pid: 1, lang: 1, code: 1, files: 1, status: 1 }).sort({ _id: 1 });
        const groups = new Map<string, { pid: number, lang: string, ids: string[], uids: Set<number> }>();
        const warnings: string[] = [];
        let total = 0;
        let read = 0;
        let skipped = 0;
        let bytes = 0;
        // Count warnings by category; don't let long contests exceed Mongo's
        // document limit by appending one warning per record indefinitely.
        const failures = new Map<string, number>();
        const fail = (reason: string) => failures.set(reason, (failures.get(reason) || 0) + 1);
        try {
            for await (const record of cursor) {
                controller?.signal.throwIfAborted();
                total++;
                if (total > config.maxSubmissions) throw new Error(`提交数超过 ${config.maxSubmissions}，任务未完成；请调整 maxSubmissions 后重查。`);
                const language = languageFor(record.lang || '');
                if (!language) { skipped++; fail(`不支持的语言 ${String(record.lang).slice(0, 80)}`); continue; }
                try {
                    const code = await readCode(record, config.maxCodeBytes);
                    bytes += Buffer.byteLength(code);
                    if (bytes > config.maxTotalBytes) throw new Error('TOTAL_BYTES');
                    const id = record._id.toHexString();
                    const submission: Submission = { id, uid: record.uid, pid: record.pid, lang: record.lang, code };
                    await sources.insertOne({ jobId: job._id, domainId: job.domainId, contestId: job.contestId,
                        ...submission, submittedAt: record._id.getTimestamp() });
                    const key = `${record.pid}:${language.family}`;
                    if (!groups.has(key)) groups.set(key, { pid: record.pid, lang: language.family, ids: [], uids: new Set() });
                    groups.get(key)!.ids.push(id);
                    groups.get(key)!.uids.add(record.uid);
                    read++;
                } catch (error) {
                    if ((error as Error).message === 'TOTAL_BYTES') throw new Error('代码总大小超过 maxTotalBytes，任务未完成；请调整上限后重查。');
                    skipped++; fail((error as Error).message);
                }
                if (total % 50 === 0) await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: { total, read, skipped, phase: `读取提交 ${total}` } });
            }
        } finally { await cursor.close(); }
        await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: { total, read, skipped, groups: groups.size } });
        let completedGroups = 0;
        let resultCount = 0;
        let compared = 0;
        for (const group of groups.values()) {
            const displayLanguage = languageLabel(group.lang);
            controller?.signal.throwIfAborted();
            await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: { phase: `分析题目 ${group.pid} · ${displayLanguage}（${completedGroups + 1}/${groups.size}）` } });
            if (group.uids.size < 2) { completedGroups++; continue; }
            const analyzed = new Set<string>();
            const parseFailures = new Set<string>();
            let failedBatches = 0;
            let batchNumber = 0;
            for (const batch of comparisonBatches(group.ids, config.maxGroupSize)) {
                controller?.signal.throwIfAborted();
                batchNumber++;
                const submissions: Submission[] = await sources.find({ jobId: job._id, id: { $in: batch.ids } }).toArray();
                if (new Set(submissions.map((item) => item.uid)).size < 2) continue;
                await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: { phase: `分析题目 ${group.pid} · ${displayLanguage} · 第 ${batchNumber} 批（题目组 ${completedGroups + 1}/${groups.size}）` } });
                try {
                    const result = await analyzeGroup(submissions, engineOptions(job.minTokens));
                    controller?.signal.throwIfAborted();
                    const failedIds = new Set(result.failed.flatMap((item) => item.match(/[a-f\d]{24}/gi) || []));
                    for (const item of result.failed) parseFailures.add(item);
                    for (const item of submissions) if (!failedIds.has(item.id)) analyzed.add(item.id);
                    const aggregated = aggregateComparisons(comparisonsForBatch(result.comparisons, batch), submissions);
                    // Merge highest similarity across batches and sum only distinct
                    // historical version pairs. A Mongo update pipeline keeps the
                    // selected source IDs and matches aligned with the maximum.
                    for (let offset = 0; offset < aggregated.length; offset += 100) {
                        controller?.signal.throwIfAborted();
                        const operations = aggregated.slice(offset, offset + 100).map(({ first, second, comparison, versions }) => {
                            const [uidLow, uidHigh] = [first.uid, second.uid].sort((a, b) => a - b);
                            const filter = { domainId: job.domainId, contestId: job.contestId, jobId: job._id, pid: group.pid, language: group.lang, uidLow, uidHigh };
                            const takeNew = { $gt: [comparison.similarities.AVG, { $ifNull: ['$similarity', -1] }] };
                            const selected: any = {
                                firstId: first.id, secondId: second.id, firstUid: first.uid, secondUid: second.uid,
                                firstSimilarity: comparison.firstSimilarity, secondSimilarity: comparison.secondSimilarity,
                                matches: comparison.matches,
                            };
                            const set: any = {
                                versions: { $add: [{ $ifNull: ['$versions', 0] }, versions] },
                                similarity: { $max: [{ $ifNull: ['$similarity', -1] }, comparison.similarities.AVG] },
                            };
                            for (const [key, value] of Object.entries(selected)) set[key] = { $cond: [takeNew, { $literal: value }, `$${key}`] };
                            return { updateOne: { filter, update: [{ $set: set }], upsert: true } };
                        });
                        if (operations.length) await pairs.bulkWrite(operations);
                    }
                    await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: {
                        compared: compared + analyzed.size, resultCount: await pairs.countDocuments({ jobId: job._id }),
                    } });
                } catch (error) {
                    controller?.signal.throwIfAborted();
                    ctx.logger.warn('[contest-code-check] job %s, problem %s: %s', job._id, group.pid, (error as Error).message);
                    failedBatches++;
                    if (failedBatches <= 3) warnings.push(`题目 ${group.pid} · ${displayLanguage} · 第 ${batchNumber} 批：${(error as Error).message}`);
                }
            }
            if (parseFailures.size) warnings.push(`题目 ${group.pid} · ${displayLanguage}：${parseFailures.size} 份代码解析失败或有效语法单元不足。${[...parseFailures].slice(0, 5).join('、')}`);
            if (failedBatches > 3) warnings.push(`题目 ${group.pid} · ${displayLanguage} 另有 ${failedBatches - 3} 批未完成，请查看服务器日志。`);
            compared += analyzed.size;
            resultCount = await pairs.countDocuments({ jobId: job._id });
            completedGroups++;
            await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: { completedGroups, resultCount, compared } });
        }
        for (const [reason, count] of failures) warnings.push(`${reason}：${count} 份提交未分析。`);
        await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: {
            status: warnings.length ? 'partial' : 'complete', active: false,
            total, read, skipped, compared, completedGroups, resultCount, warnings,
            finishedAt: new Date(), phase: '分析结束', updatedAt: new Date(),
        } });
    }

    async function tick() {
        if (running || disposed) return;
        running = true;
        let job: any = null;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let cancellationWatch: ReturnType<typeof setInterval> | undefined;
        try {
            const now = new Date();
            // Atomic database lease allows PM2 cluster/multiple hosts to share one
            // queue and prevents concurrent analysis workers exhausting the server.
            try {
                const lock = await locks.findOneAndUpdate(
                    { _id: 'engine', expiresAt: { $lt: now } },
                    { $set: { owner, expiresAt: new Date(Date.now() + 90000) } },
                    { upsert: true, returnDocument: 'after' },
                );
                if (lock?.owner !== owner) return;
            } catch (error) { if ((error as any).code === 11000) return; throw error; }
            await jobs.updateMany({ status: { $in: ['running', 'cancelling'] }, updatedAt: { $lt: new Date(Date.now() - 120000) } }, [{
                $set: {
                    status: { $cond: [{ $eq: ['$status', 'cancelling'] }, 'cancelled', 'failed'] },
                    phase: { $cond: [{ $eq: ['$status', 'cancelling'] }, '已停止查重', '服务重启或任务中断，请重新查重'] },
                    active: false, finishedAt: now,
                },
            }]);
            job = await jobs.findOneAndUpdate({ status: 'queued' }, {
                $set: { status: 'running', startedAt: now, updatedAt: now, phase: '准备分析' },
            }, { sort: { createdAt: 1 }, returnDocument: 'after' });
            if (!job) return;
            controller = new AbortController();
            currentJobId = job._id;
            const activeController = controller;
            let checkingCancellation = false;
            cancellationWatch = setInterval(async () => {
                if (checkingCancellation || activeController.signal.aborted) return;
                checkingCancellation = true;
                try {
                    const latest = await jobs.findOne({ _id: job._id }, { projection: { status: 1 } });
                    if (latest?.status === 'cancelling') activeController.abort(new Error('已停止查重'));
                } catch { activeController.abort(new Error('无法确认任务状态，已中断分析')); }
                finally { checkingCancellation = false; }
            }, 1000);
            let renewing = false;
            heartbeat = setInterval(async () => {
                if (renewing) return;
                renewing = true;
                try {
                    const result = await locks.updateOne({ _id: 'engine', owner }, { $set: { expiresAt: new Date(Date.now() + 90000) } });
                    if (!result.matchedCount) activeController.abort();
                    await jobs.updateOne({ _id: job._id, status: { $in: ['running', 'cancelling'] } }, { $set: { updatedAt: new Date() } });
                } catch { activeController.abort(); }
                finally { renewing = false; }
            }, 15000);
            await run(job);
        } catch (error) {
            ctx.logger.error('[contest-code-check] %s', (error as Error).message);
            if (job) await jobs.updateOne({ _id: job._id, status: 'running' }, { $set: {
                status: 'failed', active: false, phase: (error as Error).message, finishedAt: new Date(),
            } }).catch(() => {});
        } finally {
            if (heartbeat) clearInterval(heartbeat);
            if (cancellationWatch) clearInterval(cancellationWatch);
            try {
                if (job) {
                    const [resultCount, read] = await Promise.all([
                        pairs.countDocuments({ jobId: job._id }), sources.countDocuments({ jobId: job._id }),
                    ]);
                    await jobs.updateOne({ _id: job._id, status: 'cancelling' }, [{ $set: {
                        status: 'cancelled', active: false, phase: '已停止查重', finishedAt: new Date(), resultCount, read,
                        total: { $max: [{ $ifNull: ['$total', 0] }, { $add: [read, { $ifNull: ['$skipped', 0] }] }] },
                    } }]);
                }
            } catch (error) { ctx.logger.warn('[contest-code-check] 无法保存停止状态：%s', (error as Error).message); }
            finally {
                controller = null;
                currentJobId = null;
                await locks.deleteOne({ _id: 'engine', owner }).catch(() => {});
                running = false;
            }
        }
    }

    class ContestCodeCheckBaseHandler extends Handler {
        tdoc: any;

        renderTitle(name: string) {
            if (name.startsWith('contest_code_check')) return '比赛代码查重';
            return super.renderTitle(name);
        }

        @param('tid', Types.ObjectId)
        async prepare(domainId: string, tid: ObjectId) {
            this.tdoc = await ContestModel.get(domainId, tid);
            if (!canManage(this, this.tdoc)) {
                if (!ContestModel.isDone(this.tdoc)) throw new ContestNotEndedError(domainId, tid);
                throw new PermissionError(PERM.PERM_READ_RECORD_CODE);
            }
            // Reports and source snapshots must never be cached by proxies.
            this.response.addHeader('Cache-Control', 'private, no-store');
        }
    }

    class ContestCodeCheckHandler extends ContestCodeCheckBaseHandler {
        @param('tid', Types.ObjectId)
        @param('jobId', Types.ObjectId, true)
        @param('page', Types.PositiveInt, true)
        @param('level', Types.Range(['all', 'high', 'medium', 'low']), true)
        @param('pid', Types.PositiveInt, true)
        async get(domainId: string, tid: ObjectId, jobId?: ObjectId, page = 1, level = 'all', pid?: number) {
            if (pid && !this.tdoc.pids.includes(pid)) throw new CodeCheckError('所选题目不属于本场比赛');
            const job = jobId ? await jobs.findOne({ _id: jobId, domainId, contestId: tid })
                : await jobs.findOne({ domainId, contestId: tid }, { sort: { createdAt: -1 } });
            if (jobId && !job) throw new NotFoundError();
            const activeJob = await jobs.findOne({ domainId, contestId: tid, active: true });
            const filter: any = { domainId, contestId: tid, jobId: job?._id };
            if (pid) filter.pid = pid;
            if (level === 'high') filter.similarity = { $gte: 0.8 };
            if (level === 'medium') filter.similarity = { $gte: 0.5, $lt: 0.8 };
            if (level === 'low') filter.similarity = { $lt: 0.5 };
            const count = job ? await pairs.countDocuments(filter) : 0;
            const rows = job ? await pairs.find(filter).sort({ similarity: -1, _id: 1 }).skip((page - 1) * 50).limit(50).toArray() : [];
            const uids = [...new Set<number>(rows.flatMap((item: any) => [item.firstUid, item.secondUid]))];
            this.response.template = 'contest_code_check.html';
            this.response.body = {
                tdoc: this.tdoc, owner_udoc: await UserModel.getById(domainId, this.tdoc.owner),
                job, activeJob, rows, page, pageCount: Math.max(1, Math.ceil(count / 50)), count, level, pid: pid || '',
                history: await jobs.find({ domainId, contestId: tid }).sort({ createdAt: -1 }).limit(5).toArray(),
                udict: await UserModel.getList(domainId, uids),
                pdict: await ProblemModel.getList(domainId, this.tdoc.pids, true, true, ProblemModel.PROJECTION_CONTEST_LIST),
                percent, severity, languageLabel, codeCheckAllowed: true,
                codeCheckUrl: this.url('contest_code_check', { tid }),
                codeCheckCancelUrl: this.url('contest_code_check_cancel', { tid }),
                polling: !!activeJob,
            };
        }

        @param('tid', Types.ObjectId)
        @param('minTokens', Types.Int)
        @param('pid', Types.PositiveInt, true)
        @param('submissionScope', Types.Range(['all', 'accepted']), true)
        async post(domainId: string, tid: ObjectId, minTokens: number, pid?: number, submissionScope = 'all') {
            if (minTokens < 3 || minTokens > 100) throw new CodeCheckError('最小匹配语法单元数必须在 3 到 100 之间');
            if (pid && !this.tdoc.pids.includes(pid)) throw new CodeCheckError('所选题目不属于本场比赛');
            let job = await jobs.findOne({ domainId, contestId: tid, active: true });
            if (job) {
                this.response.redirect = this.url('contest_code_check', { tid, query: { jobId: job._id } });
                return;
            }
            await this.limitRate('contest_code_check', 60, 3);
            try { await checkEngine(engineOptions(minTokens)); }
            catch (error) { throw new CodeCheckError((error as Error).message); }
            const latest = await RecordModel.getMulti(domainId, { contest: tid, pid: { $in: this.tdoc.pids } })
                .project({ _id: 1 }).sort({ _id: -1 }).limit(1).toArray();
            try {
                job = {
                    _id: new ObjectId(), domainId, contestId: tid, pids: pid ? [pid] : this.tdoc.pids, createdBy: this.user._id,
                    snapshotId: latest[0]?._id || new ObjectId('000000000000000000000000'),
                    createdAt: new Date(), updatedAt: new Date(), status: 'queued', active: true,
                    minTokens, submissionScope, engine: 'Syntax tokens 1.1.1 (variables only; C/C++ family)', total: 0, read: 0, skipped: 0,
                    compared: 0, resultCount: 0, completedGroups: 0, phase: '排队中', warnings: [],
                };
                await jobs.insertOne(job);
            } catch (error) {
                if ((error as any).code !== 11000) throw error;
                job = await jobs.findOne({ domainId, contestId: tid, active: true });
                if (!job) throw new CodeCheckError('当前任务状态已变化，请重新点击查重');
            }
            this.response.redirect = this.url('contest_code_check', { tid, query: { jobId: job._id } });
        }
    }

    class ContestCodeCheckCancelHandler extends ContestCodeCheckBaseHandler {
        @param('tid', Types.ObjectId)
        @param('jobId', Types.ObjectId)
        async post(domainId: string, tid: ObjectId, jobId: ObjectId) {
            const scope = { _id: jobId, domainId, contestId: tid };
            const queued = await jobs.findOneAndUpdate({ ...scope, status: 'queued' }, { $set: {
                status: 'cancelled', active: false, phase: '已停止查重', finishedAt: new Date(),
                updatedAt: new Date(), cancelledBy: this.user._id,
            } }, { returnDocument: 'after' });
            if (!queued) {
                const stopping = await jobs.findOneAndUpdate({ ...scope, status: { $in: ['running', 'cancelling'] } }, { $set: {
                    status: 'cancelling', phase: '正在停止查重…', cancelledBy: this.user._id,
                } }, { returnDocument: 'after' });
                if (!stopping && !await jobs.findOne(scope)) throw new NotFoundError();
                if (stopping && currentJobId?.equals(jobId)) controller?.abort(new Error('已停止查重'));
            }
            this.response.redirect = this.url('contest_code_check', { tid, query: { jobId } });
        }
    }

    class ContestCodeCheckDetailHandler extends ContestCodeCheckBaseHandler {
        @param('tid', Types.ObjectId)
        @param('pairId', Types.ObjectId)
        async get(domainId: string, tid: ObjectId, pairId: ObjectId) {
            const pair = await pairs.findOne({ _id: pairId, domainId, contestId: tid });
            if (!pair) throw new NotFoundError();
            const filter = { jobId: pair.jobId, domainId, contestId: tid };
            const [first, second, job] = await Promise.all([
                sources.findOne({ ...filter, id: pair.firstId }), sources.findOne({ ...filter, id: pair.secondId }),
                jobs.findOne({ _id: pair.jobId, domainId, contestId: tid }),
            ]);
            if (!first || !second) throw new NotFoundError();
            this.response.template = 'contest_code_check_detail.html';
            this.response.body = {
                tdoc: this.tdoc, owner_udoc: await UserModel.getById(domainId, this.tdoc.owner),
                pair, first, second, job, percent, severity, languageLabel, codeCheckAllowed: true,
                timing: submissionTiming(first, second),
                udict: await UserModel.getList(domainId, [first.uid, second.uid]),
                pdict: await ProblemModel.getList(domainId, [pair.pid], true, true, ProblemModel.PROJECTION_CONTEST_LIST),
                firstLines: codeLines(first.code, pair.matches, 'First'),
                secondLines: codeLines(second.code, pair.matches, 'Second'),
                codeCheckUrl: this.url('contest_code_check', { tid }),
            };
        }
    }

    ctx.Route('contest_code_check', '/contest/:tid/code-check', ContestCodeCheckHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('contest_code_check_cancel', '/contest/:tid/code-check/cancel', ContestCodeCheckCancelHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('contest_code_check_detail', '/contest/:tid/code-check/pair/:pairId', ContestCodeCheckDetailHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('handler/after', (h: Handler) => {
        const body: any = h.response.body;
        if (!body?.tdoc || !h.response.template) return;
        if (!['contest_manage.html', 'contest_user.html', 'contest_balloon.html', 'contest_clarification.html'].includes(h.response.template)) return;
        body.codeCheckAllowed = canManage(h, body.tdoc);
        body.codeCheckUrl = h.url('contest_code_check', { tid: body.tdoc.docId });
    });
    await ctx.inject(['db'], async () => {
        await jobs.createIndex({ domainId: 1, contestId: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_job' });
        await jobs.createIndex({ status: 1, createdAt: 1 });
        await jobs.createIndex({ domainId: 1, contestId: 1, createdAt: -1 });
        await pairs.createIndex({ domainId: 1, contestId: 1, jobId: 1, similarity: -1 });
        await pairs.createIndex({ jobId: 1, pid: 1, language: 1, uidLow: 1, uidHigh: 1 }, { unique: true });
        await sources.createIndex({ jobId: 1, id: 1 }, { unique: true });
        ctx.setInterval(() => { void tick(); }, 5000);
    });
    ctx.effect(() => () => { disposed = true; controller?.abort(); });
}
