import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
    BadRequestError, Context, CreateError, db, DocumentModel, Handler, NotFoundError, ObjectId,
    param, PRIV, Schema, Types,
} from 'hydrooj';
import { ARCHIVE_FIELD, fingerprint, TITLE_THRESHOLD, variants } from '../lib/similarity';

export const Config = Schema.object({
    maxProblems: Schema.number().default(20000).min(2).max(100000).description('每次检测题目数量上限，超出会明确报错'),
    maxStatementBytes: Schema.number().default(1024 * 1024).min(1024).description('单题题面大小上限'),
    maxTotalBytes: Schema.number().default(64 * 1024 * 1024).min(1024).description('本次所有题面总大小上限'),
    maxPairs: Schema.number().default(100000).min(1).description('相似题目配对数量上限'),
    timeoutSeconds: Schema.number().default(900).min(30).max(7200).description('检测超时秒数'),
    heapMb: Schema.number().default(1024).min(128).max(8192).description('检测线程内存上限（MB）'),
});
const DuplicateError = CreateError('ProblemDuplicateError', BadRequestError, '{0}');
export const percent = (value: number) => (value * 100).toFixed(1);
const root = __dirname;
const statuses: Record<string, string> = { queued: '排队中', running: '检测中', cancelling: '正在停止', cancelled: '已停止', failed: '检测失败', complete: '检测完成' };
const pairSort = { similarity: -1, titleSimilarity: -1, _id: 1 } as const;
const canManage = (handler: Handler) => handler.user.hasPriv(PRIV.PRIV_USER_PROFILE) && handler.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM);
const reviewKey = (domainId: string, a: any, b: any) => createHash('sha256').update(JSON.stringify([
    domainId, ...[`${a.id}:${a.fingerprint}`, `${b.id}:${b.fingerprint}`].sort(),
])).digest('hex');

export async function apply(ctx: Context, suppliedConfig: any = {}) {
    const config = { maxProblems: 20000, maxStatementBytes: 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024,
        maxPairs: 100000, timeoutSeconds: 900, heapMb: 1024, ...suppliedConfig };
    const jobs = (db as any).collection('problem-duplicate.job');
    const pairs = (db as any).collection('problem-duplicate.pair');
    const sources = (db as any).collection('problem-duplicate.source');
    const reviews = (db as any).collection('problem-duplicate.review');
    const locks = (db as any).collection('problem-duplicate.lock');
    const documents = (db as any).collection('document');
    const owner = randomUUID();
    let busy = false; let disposed = false; let controller: AbortController | undefined;
    let currentJob: any;
    const scope = (domainId: string) => ({ domainId, docType: DocumentModel.TYPE_PROBLEM });
    const liveQuery = (domainId: string) => ({ ...scope(domainId), [ARCHIVE_FIELD]: { $exists: false } });

    async function analyze(job: any, signal: AbortSignal) {
        const input: any[] = [];
        let bytes = 0;
        const cursor = documents.find({ ...liveQuery(job.domainId), _id: { $lte: job.snapshotId } })
            .project({ _id: 1, docId: 1, pid: 1, title: 1, content: 1, html: 1, hidden: 1, nSubmit: 1, nAccept: 1, reference: 1, owner: 1 }).sort({ docId: 1 });
        try {
            for await (const doc of cursor) {
                signal.throwIfAborted();
                if (input.length >= config.maxProblems) throw new Error(`题库超过 ${config.maxProblems} 道题，本次未完成。请提高 maxProblems 后重新检测。`);
                const size = Buffer.byteLength(JSON.stringify(doc.content ?? ''));
                if (size > config.maxStatementBytes) throw new Error(`题目 ${doc.docId} 的题面超过大小上限，本次未完成。`);
                bytes += size;
                if (bytes > config.maxTotalBytes) throw new Error('题面总大小超过 maxTotalBytes，本次未完成。');
                const item = { id: doc._id.toHexString(), docId: doc.docId, pid: doc.pid, title: String(doc.title || ''),
                    content: doc.content ?? '', html: !!doc.html, hidden: !!doc.hidden, nSubmit: doc.nSubmit || 0,
                    nAccept: doc.nAccept || 0, reference: doc.reference, owner: doc.owner };
                input.push(item);
            }
        } finally { await cursor.close(); }
        for (let i = 0; i < input.length; i += 100) {
            signal.throwIfAborted();
            await sources.insertMany(input.slice(i, i + 100).map((item) => ({ ...item, domainId: job.domainId, jobId: job._id, fingerprint: fingerprint(item) })));
        }
        await jobs.updateOne({ _id: job._id, status: 'running', owner }, { $set: { total: input.length, phase: '正在比较题面与题名' } });
        const byId = new Map(input.map((item) => [item.id, { ...item, fingerprint: fingerprint(item) }]));
        return new Promise<void>((resolve, reject) => {
            const worker = new Worker(path.join(root, 'scan-worker.js'), { workerData: {
                problems: input, titleThreshold: job.titleThreshold, maxPairs: config.maxPairs,
            }, resourceLimits: { maxOldGenerationSizeMb: config.heapMb } });
            let chain = Promise.resolve(); let failure: Error | undefined; let completed = false;
            const stop = () => { failure ||= signal.reason instanceof Error ? signal.reason : new Error('检测已停止'); void worker.terminate(); };
            const timer = setTimeout(() => { failure = new Error('检测超时，本次未完成。可提高 timeoutSeconds 后重试。'); void worker.terminate(); }, config.timeoutSeconds * 1000);
            signal.addEventListener('abort', stop, { once: true });
            if (signal.aborted) stop();
            worker.on('message', (message) => {
                chain = chain.then(async () => {
                    signal.throwIfAborted();
                    if (failure) return;
                    if (message.type === 'failure') { failure = new Error(message.message); return; }
                    if (message.type === 'prepared') {
                        await jobs.updateOne({ _id: job._id, status: 'running', owner }, { $set: {
                            skipped: message.skipped.length, warnings: message.skipped.slice(0, 100).map((p: any) => `题目 ${p.docId}：没有可提取的正文（为空或只有图片 / PDF / 附件），未进行相似度判定`),
                        } });
                    }
                    if (message.type === 'batch') {
                        const items = message.pairs.map((pair: any) => {
                            const first = byId.get(pair.firstId)!; const second = byId.get(pair.secondId)!;
                            return { ...pair, domainId: job.domainId, jobId: job._id, reviewKey: reviewKey(job.domainId, first, second),
                                firstDocId: first.docId, secondDocId: second.docId, firstTitle: first.title, secondTitle: second.title,
                                firstFingerprint: first.fingerprint, secondFingerprint: second.fingerprint, decision: 'pending' };
                        });
                        if (items.length) {
                            const previous = await reviews.find({ _id: { $in: items.map((item: any) => item.reviewKey) }, decision: 'both' }).toArray();
                            const kept = new Set(previous.map((r: any) => r._id));
                            for (const item of items) if (kept.has(item.reviewKey)) item.decision = 'both';
                            await pairs.insertMany(items);
                        }
                        await jobs.updateOne({ _id: job._id, status: 'running', owner }, { $set: {
                            checked: message.checked, comparisons: message.total, resultCount: await pairs.countDocuments({ jobId: job._id }),
                            phase: `已检查 ${message.checked} / ${message.total} 个题目组合`,
                        } });
                    }
                    if (message.type === 'complete') completed = true;
                }).catch((error) => { failure ||= error; void worker.terminate(); });
            });
            worker.on('error', (error) => { failure ||= error; });
            worker.on('exit', () => {
                clearTimeout(timer); signal.removeEventListener('abort', stop);
                void chain.then(() => {
                    if (failure) reject(failure);
                    else if (!completed) reject(new Error('检测线程异常退出，本次未完成。'));
                    else resolve();
                });
            });
        });
    }

    async function tick() {
        if (busy || disposed) return;
        busy = true;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let renewing = false;
        try {
            // A crashed worker is not allowed to keep a domain locked forever.
            await jobs.updateMany({ status: { $in: ['running', 'cancelling'] }, leaseUntil: { $lt: new Date() } }, [{ $set: {
                status: { $cond: [{ $eq: ['$status', 'cancelling'] }, 'cancelled', 'failed'] },
                active: false, phase: '检测进程已中断，请重新检测', finishedAt: new Date(),
            } }]);
            currentJob = await jobs.findOneAndUpdate({ status: 'queued', active: true }, { $set: {
                status: 'running', owner, phase: '正在读取当前域题库', leaseUntil: new Date(Date.now() + 45000),
            } }, { sort: { createdAt: 1 }, returnDocument: 'after' });
            if (!currentJob) return;
            const job = currentJob;
            const taskController = new AbortController();
            controller = taskController;
            heartbeat = setInterval(() => {
                if (renewing) return;
                renewing = true;
                void jobs.findOneAndUpdate({ _id: job._id, owner, status: 'running' }, { $set: { leaseUntil: new Date(Date.now() + 45000) } }, { returnDocument: 'after' })
                    .then((value: any) => { if (!value) taskController.abort(new Error('已停止检测')); })
                    .catch((error: Error) => taskController.abort(error)).finally(() => { renewing = false; });
            }, 2000);
            await analyze(job, taskController.signal);
            await jobs.updateOne({ _id: job._id, status: 'running', owner }, { $set: {
                status: 'complete', active: false, phase: '检测完成，可逐对选择保留题目', finishedAt: new Date(),
            } });
        } catch (error) {
            ctx.logger.error('[problem-duplicate-check] %s', (error as Error).message);
            if (currentJob) await jobs.updateOne({ _id: currentJob._id, owner, status: 'running' }, { $set: {
                status: 'failed', active: false, phase: (error as Error).message, finishedAt: new Date(),
            } }).catch(() => {});
        } finally {
            if (heartbeat) clearInterval(heartbeat);
            if (currentJob) await jobs.updateOne({ _id: currentJob._id, owner, status: 'cancelling' }, { $set: {
                status: 'cancelled', active: false, phase: '已停止检测', finishedAt: new Date(),
            } }).catch(() => {});
            controller = undefined; currentJob = undefined; busy = false;
        }
    }

    async function withReviewLock(domainId: string, callback: () => Promise<void>) {
        const token = randomUUID();
        try {
            const lock = await locks.findOneAndUpdate({ _id: domainId, expires: { $lt: new Date() } },
                { $set: { token, expires: new Date(Date.now() + 60000) } }, { upsert: true, returnDocument: 'after' });
            if (!lock) throw new DuplicateError('另一位管理员正在处理本域题目，请稍后重试。');
        } catch (error) {
            if ((error as any).code === 11000) throw new DuplicateError('另一位管理员正在处理本域题目，请稍后重试。');
            throw error;
        }
        try { await callback(); } finally { await locks.deleteOne({ _id: domainId, token }); }
    }

    async function decorate(pair: any) {
        const live = await documents.find({ ...scope(pair.domainId), _id: { $in: [new ObjectId(pair.firstId), new ObjectId(pair.secondId)] } }).toArray();
        const first = live.find((doc: any) => doc._id.toHexString() === pair.firstId);
        const second = live.find((doc: any) => doc._id.toHexString() === pair.secondId);
        const fresh = first && second && !first[ARCHIVE_FIELD] && !second[ARCHIVE_FIELD]
            && fingerprint(first) === pair.firstFingerprint && fingerprint(second) === pair.secondFingerprint;
        return { ...pair, fresh: !!fresh, statusText: pair.decision === 'both' ? '两题都保留'
            : pair.decision === 'first' ? '已保留左侧题目' : pair.decision === 'second' ? '已保留右侧题目'
                : fresh ? '待处理' : '题目已变化或已归档，请重新检测', firstLive: first, secondLive: second };
    }

    async function nextPendingPair(domainId: string, current: any) {
        const filter = { domainId, jobId: current.jobId, decision: 'pending', _id: { $ne: current._id } };
        const after = { $or: [
            { similarity: { $lt: current.similarity } },
            { similarity: current.similarity, titleSimilarity: { $lt: current.titleSimilarity } },
            { similarity: current.similarity, titleSimilarity: current.titleSimilarity, _id: { $gt: current._id } },
        ] };
        // Cache only current fingerprints, never full statements. Batch reads
        // avoid one document query for each of many overlapping/stale pairs.
        const fingerprints = new Map<string, string | null>();
        async function pick(batch: any[]) {
            const ids = [...new Set<string>(batch.flatMap((pair) => [pair.firstId, pair.secondId]))]
                .filter((id) => !fingerprints.has(id));
            if (ids.length) {
                const live = await documents.find({ ...liveQuery(domainId), _id: { $in: ids.map((id) => new ObjectId(id)) } })
                    .project({ title: 1, content: 1, html: 1 }).toArray();
                for (const id of ids) fingerprints.set(id, null);
                for (const doc of live) fingerprints.set(doc._id.toHexString(), fingerprint(doc));
            }
            return batch.find((pair) => fingerprints.get(pair.firstId) === pair.firstFingerprint
                && fingerprints.get(pair.secondId) === pair.secondFingerprint);
        }
        // Continue in the same order as the result list. If the administrator
        // started midway through the report, wrap to earlier pending pairs.
        for (const position of [after, { $nor: [after] }]) {
            const cursor = pairs.find({ ...filter, ...position }).sort(pairSort).batchSize(50);
            let batch: any[] = [];
            try {
                for await (const pair of cursor) {
                    batch.push(pair);
                    if (batch.length < 50) continue;
                    const next = await pick(batch);
                    if (next) return next;
                    batch = [];
                }
                const next = await pick(batch);
                if (next) return next;
            } finally { await cursor.close(); }
        }
        return undefined;
    }

    class Base extends Handler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            this.response.addHeader('Cache-Control', 'private, no-store');
        }
        renderTitle(name: string) { return name.startsWith('problem_duplicate') ? '题目重复检测' : super.renderTitle(name); }
    }

    class Main extends Base {
        @param('jobId', Types.ObjectId, true)
        @param('page', Types.PositiveInt, true)
        @param('view', Types.Range(['pending', 'all']), true)
        async get(domainId: string, jobId?: ObjectId, page = 1, view = 'pending') {
            const job = jobId ? await jobs.findOne({ _id: jobId, domainId }) : await jobs.findOne({ domainId }, { sort: { createdAt: -1 } });
            if (jobId && !job) throw new NotFoundError();
            const activeJob = await jobs.findOne({ domainId, active: true });
            const filter = { domainId, jobId: job?._id, ...view === 'pending' ? { decision: 'pending' } : {} };
            const count = job ? await pairs.countDocuments(filter) : 0;
            const rows = job ? await pairs.find(filter).sort(pairSort).skip((page - 1) * 25).limit(25).toArray() : [];
            this.response.template = 'problem_duplicate.html';
            this.response.body = { job, activeJob, rows: await Promise.all(rows.map(decorate)), count, page, view,
                pageCount: Math.max(1, Math.ceil(count / 25)), percent, statuses,
                recycleCount: await documents.countDocuments({ ...scope(domainId), [ARCHIVE_FIELD]: { $exists: true } }),
                history: await jobs.find({ domainId }).sort({ createdAt: -1 }).limit(5).toArray(),
                defaultTitleThreshold: TITLE_THRESHOLD, duplicateAllowed: true };
        }
        @param('titleThreshold', Types.Int)
        async post(domainId: string, titleThreshold: number) {
            if (titleThreshold < 50 || titleThreshold > 100) throw new DuplicateError('题名相似度需在 50% 到 100% 之间。');
            let job = await jobs.findOne({ domainId, active: true });
            if (!job) {
                await this.limitRate('problem_duplicate_start', 60, 3);
                const latest = await documents.find(liveQuery(domainId)).project({ _id: 1 }).sort({ _id: -1 }).limit(1).toArray();
                job = { _id: new ObjectId(), domainId, createdBy: this.user._id, createdAt: new Date(), status: 'queued', active: true,
                    snapshotId: latest[0]?._id || new ObjectId('000000000000000000000000'), titleThreshold: titleThreshold / 100,
                    phase: '排队中', total: 0, checked: 0, comparisons: 0, skipped: 0, resultCount: 0, warnings: [] };
                try { await jobs.insertOne(job); }
                catch (error) {
                    if ((error as any).code !== 11000) throw error;
                    job = await jobs.findOne({ domainId, active: true });
                    if (!job) throw new DuplicateError('任务状态已变化，请重试。');
                }
            }
            this.response.redirect = this.url('problem_duplicate', { query: { jobId: job._id } });
        }
    }
    class Status extends Base {
        @param('jobId', Types.ObjectId)
        async get(domainId: string, jobId: ObjectId) {
            const job = await jobs.findOne({ _id: jobId, domainId });
            if (!job) throw new NotFoundError();
            this.response.body = { status: job.status, label: statuses[job.status], phase: job.phase, total: job.total,
                checked: job.checked, comparisons: job.comparisons, resultCount: job.resultCount, skipped: job.skipped, active: job.active };
        }
    }
    class Cancel extends Base {
        @param('jobId', Types.ObjectId)
        async post(domainId: string, jobId: ObjectId) {
            const filter = { _id: jobId, domainId };
            const queued = await jobs.updateOne({ ...filter, status: 'queued' }, { $set: { status: 'cancelled', active: false, phase: '已停止检测', finishedAt: new Date() } });
            if (!queued.modifiedCount) await jobs.updateOne({ ...filter, status: 'running' }, { $set: { status: 'cancelling', phase: '正在停止检测' } });
            if (!await jobs.findOne(filter)) throw new NotFoundError();
            if (currentJob?._id.equals(jobId)) controller?.abort(new Error('已停止检测'));
            this.response.redirect = this.url('problem_duplicate', { query: { jobId } });
        }
    }
    class Detail extends Base {
        @param('pairId', Types.ObjectId)
        async get(domainId: string, pairId: ObjectId) {
            const pair = await pairs.findOne({ _id: pairId, domainId });
            if (!pair) throw new NotFoundError();
            const [first, second, job] = await Promise.all([
                sources.findOne({ domainId, jobId: pair.jobId, id: pair.firstId }), sources.findOne({ domainId, jobId: pair.jobId, id: pair.secondId }),
                jobs.findOne({ _id: pair.jobId, domainId }),
            ]);
            if (!first || !second || !job) throw new NotFoundError();
            this.response.template = 'problem_duplicate_detail.html';
            this.response.body = { pair: await decorate(pair), first, second, job, percent, duplicateAllowed: true,
                firstText: variants(first).find((v) => v.language === pair.firstLanguage)?.text || '',
                secondText: variants(second).find((v) => v.language === pair.secondLanguage)?.text || '' };
        }
        @param('pairId', Types.ObjectId)
        @param('choice', Types.Range(['first', 'second', 'both']))
        async post(domainId: string, pairId: ObjectId, choice: string) {
            let resolvedPair: any;
            await withReviewLock(domainId, async () => {
                const pair = await pairs.findOne({ _id: pairId, domainId });
                if (!pair) throw new NotFoundError();
                const job = await jobs.findOne({ _id: pair.jobId, domainId, status: 'complete' });
                if (!job) throw new DuplicateError('本次检测未完整完成，不能处理题目。请重新检测。');
                resolvedPair = pair;
                if (pair.decision !== 'pending') {
                    if (pair.decision === choice) return;
                    throw new DuplicateError('这一对题目已经处理过，请先在回收站恢复题目后重新检测。');
                }
                const decorated = await decorate(pair);
                const { firstLive: first, secondLive: second } = decorated;
                const kept = choice === 'second' ? second : first;
                const removed = choice === 'second' ? first : second;
                const recovered = choice !== 'both' && removed?.[ARCHIVE_FIELD]?.pairId?.equals(pairId)
                    && removed[ARCHIVE_FIELD].keeperId === kept?._id.toHexString()
                    && !kept[ARCHIVE_FIELD] && fingerprint(kept) === (choice === 'first' ? pair.firstFingerprint : pair.secondFingerprint);
                if (!decorated.fresh && !recovered) throw new DuplicateError('题目内容已修改、已删除或已归档，请重新检测后处理。');
                if (choice !== 'both' && !recovered) {
                    // One guarded document mutation; no test data, statuses,
                    // records or contest/training references are deleted.
                    const result = await documents.updateOne({ ...scope(domainId), _id: removed._id,
                        title: removed.title, content: removed.content, html: removed.html ?? { $exists: false }, [ARCHIVE_FIELD]: { $exists: false } },
                    { $set: { [ARCHIVE_FIELD]: { pairId, jobId: job._id, keeperId: kept._id.toHexString(), keeperDocId: kept.docId,
                        archivedAt: new Date(), archivedBy: this.user._id } } });
                    if (!result.modifiedCount) throw new DuplicateError('题目状态发生变化，请重新检测。');
                }
                await reviews.updateOne({ _id: pair.reviewKey }, { $set: { domainId, decision: choice, pairId, decidedAt: new Date(), decidedBy: this.user._id } }, { upsert: true });
                await pairs.updateOne({ _id: pairId, domainId, decision: 'pending' }, { $set: { decision: choice, decidedAt: new Date(), decidedBy: this.user._id } });
            });
            const next = await nextPendingPair(domainId, resolvedPair);
            this.response.redirect = next
                ? this.url('problem_duplicate_detail', { pairId: next._id })
                : this.url('problem_duplicate', { query: { jobId: resolvedPair.jobId } });
        }
    }
    class Recycle extends Base {
        @param('page', Types.PositiveInt, true)
        async get(domainId: string, page = 1) {
            const filter = { ...scope(domainId), [ARCHIVE_FIELD]: { $exists: true } };
            const count = await documents.countDocuments(filter);
            const rows = await documents.find(filter).project({ docId: 1, pid: 1, title: 1, [ARCHIVE_FIELD]: 1 })
                .sort({ [`${ARCHIVE_FIELD}.archivedAt`]: -1 }).skip((page - 1) * 50).limit(50).toArray();
            this.response.template = 'problem_duplicate_recycle.html';
            this.response.body = { rows: rows.map((r: any) => ({ ...r, archive: r[ARCHIVE_FIELD] })), count, page,
                pageCount: Math.max(1, Math.ceil(count / 50)), duplicateAllowed: true };
        }
        @param('problemId', Types.ObjectId)
        async post(domainId: string, problemId: ObjectId) {
            await withReviewLock(domainId, async () => {
                const doc = await documents.findOne({ ...scope(domainId), _id: problemId });
                if (!doc) throw new NotFoundError();
                if (!doc[ARCHIVE_FIELD]) return;
                await documents.updateOne({ ...scope(domainId), _id: problemId, [`${ARCHIVE_FIELD}.pairId`]: doc[ARCHIVE_FIELD].pairId }, { $unset: { [ARCHIVE_FIELD]: '' } });
                await pairs.updateOne({ _id: doc[ARCHIVE_FIELD].pairId, domainId }, { $set: { restoredAt: new Date(), restoredBy: this.user._id } });
                await reviews.updateOne({ pairId: doc[ARCHIVE_FIELD].pairId, domainId }, { $set: { restoredAt: new Date(), restoredBy: this.user._id } });
            });
            this.response.redirect = this.url('problem_duplicate_recycle');
        }
    }

    ctx.Route('problem_duplicate', '/problem-duplicates', Main);
    ctx.Route('problem_duplicate_status', '/problem-duplicates/status/:jobId', Status);
    ctx.Route('problem_duplicate_cancel', '/problem-duplicates/cancel', Cancel);
    ctx.Route('problem_duplicate_detail', '/problem-duplicates/pair/:pairId', Detail);
    ctx.Route('problem_duplicate_recycle', '/problem-duplicates/recycle', Recycle);
    ctx.on('problem/list', (query: any) => { query.$and ||= []; query.$and.push({ [ARCHIVE_FIELD]: { $exists: false } }); });
    ctx.on('handler/after', (h: Handler) => {
        if (h.response.template === 'problem_main.html') {
            (h.response.body as any).duplicateAllowed = canManage(h);
        }
    });
    await ctx.inject(['db'], async () => {
        await jobs.createIndex({ domainId: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_domain_job' });
        await jobs.createIndex({ domainId: 1, createdAt: -1 });
        await jobs.createIndex({ status: 1, createdAt: 1 });
        await pairs.createIndex({ domainId: 1, jobId: 1, decision: 1, similarity: -1 });
        await sources.createIndex({ jobId: 1, id: 1 }, { unique: true });
        await documents.createIndex({ domainId: 1, docType: 1, [`${ARCHIVE_FIELD}.archivedAt`]: -1 });
        ctx.setInterval(() => { void tick().catch((error) => ctx.logger.error('[problem-duplicate-check] %s', error.message)); }, 3000);
    });
    ctx.effect(() => () => { disposed = true; controller?.abort(new Error('插件已停止')); });
}
