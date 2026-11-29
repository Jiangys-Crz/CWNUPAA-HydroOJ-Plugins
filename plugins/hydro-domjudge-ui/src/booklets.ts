import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { getAlphabeticId } from '@hydrooj/utils';
import {
    ContestModel, ContestNotAttendedError, ContestNotLiveError, Context, db, NotFoundError,
    ObjectId, param, PERM, PRIV, ProblemModel, StorageModel, Tdoc, Types,
} from 'hydrooj';
import { ContestDetailBaseHandler, ContestEditHandler } from 'hydrooj/src/handler/contest';
import {
    BookletInputError, BookletProblem, checkRanges, openBooklet, PageRanges, suggestRanges,
} from './booklet-pdf';
import { editableProblems, installStatements, removeUnusedStatementFile } from './native-statements';

interface Booklet {
    id: string;
    filename: string;
    pages: number;
    pids: number[];
    ranges: PageRanges;
    nativeFile?: string;
}
interface BookletState {
    _id: string;
    domainId: string;
    revision: number;
    draft?: Booklet;
    published?: Booklet;
    publishing?: { token: string; until: Date };
}
declare module 'hydrooj/src/service/db' {
    interface Collections { 'domjudge.booklets': BookletState }
}

const collection = () => db.collection('domjudge.booklets');
const contestKey = (tdoc: Tdoc) => tdoc.domainId + '/' + tdoc.docId;
const folder = (key: string, id: string) => 'contest/' + key + '/domjudge-booklets/' + id;
const stale = () => new BookletInputError('题面册或题目列表已更新，请核对当前版本后重新提交。', 409);

async function revisions(tdoc: Tdoc): Promise<BookletState> {
    const key = contestKey(tdoc);
    return await collection().findOne({ _id: key }) || { _id: key, domainId: tdoc.domainId, revision: 0 };
}

async function removeFolder(path: string) {
    const files = await StorageModel.list(path);
    await StorageModel.del(files.map((f) => f.path));
}

const unlocked = () => ({ $or: [{ publishing: { $exists: false } }, { 'publishing.until': { $lte: new Date() } }] });
const leaseEnd = () => new Date(Date.now() + 5 * 60_000);

async function saveDraft(state: BookletState, next: Booklet) {
    try {
        const res = await collection().updateOne({ _id: state._id, revision: state.revision, ...unlocked() }, {
            $set: { draft: next }, $unset: { publishing: '' },
            $setOnInsert: { domainId: state.domainId }, $inc: { revision: 1 },
        }, { upsert: state.revision === 0 });
        return !!(res.matchedCount || res.upsertedCount);
    } catch (e) {
        if ((e as { code?: number }).code === 11000) return false;
        throw e;
    }
}

export async function publishedBooklet(tdoc: Tdoc) {
    const row = await collection().findOne({ _id: contestKey(tdoc), 'published.pids': tdoc.pids }, { projection: { published: 1 } });
    return row?.published;
}

async function contestProblems(tdoc: Tdoc): Promise<BookletProblem[]> {
    const docs = await ProblemModel.getList(tdoc.domainId, tdoc.pids, true, true, ['docId', 'title'], true);
    return tdoc.pids.map((pid, i) => ({ pid, title: docs[pid]?.title || '', letter: getAlphabeticId(i) }));
}

async function editor(h: ContestEditHandler, error?: BookletInputError) {
    const { tdoc } = h;
    const [state, problems] = await Promise.all([revisions(tdoc), contestProblems(tdoc)]);
    const source = state.draft || state.published;
    const fields = h.request.body;
    const keepInput = error?.status === 400 && fields.operation === 'booklet_publish' && fields.revision === String(state.revision);
    h.response.template = 'domjudge/booklet_editor.html';
    h.response.body = {
        page_name: 'domjudge_booklet_editor', tdoc, state, source, error: error?.message,
        maxFileSize: h.ctx.setting.get('limit.contest_files_size'),
        active: state.published?.pids.join(',') === tdoc.pids.join(','),
        problems: problems.map((p) => ({
            ...p, start: keepInput ? fields['start_' + p.pid] : source?.ranges[p.pid]?.start,
            end: keepInput ? fields['end_' + p.pid] : source?.ranges[p.pid]?.end,
        })),
    };
}

async function storeDraft(h: ContestEditHandler, path: string, problems: BookletProblem[]) {
    const upload = h.request.files?.file;
    if (!upload?.size) throw new BookletInputError('请选择整场题面 PDF。');
    if (upload.size > h.ctx.setting.get('limit.contest_files_size')) throw new BookletInputError('题面册超过本站比赛文件大小限制。');
    const bytes = await readFile(upload.filepath);
    const pdf = await openBooklet(bytes);
    // Scanned pages and PDFs with unreadable outlines still support manual page ranges.
    const ranges = await suggestRanges(bytes, problems).catch((): PageRanges => ({}));
    const filename = (upload.originalFilename || '').split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f]/g, '');
    await StorageModel.put(path + '/all.pdf', bytes, h.user._id);
    return { filename: /\.pdf$/i.test(filename) ? filename : 'problemset.pdf', pages: pdf.getPageCount(), ranges };
}

async function publishNative(h: ContestEditHandler, state: BookletState, problems: BookletProblem[], input: PageRanges) {
    const source = state.draft || state.published;
    if (!source) throw new BookletInputError('请先上传整场题面 PDF。');
    const ranges = checkRanges(problems, input, source.pages);
    const docs = await editableProblems(h);
    const original = folder(state._id, source.id) + '/all.pdf';
    const token = randomUUID();
    const filename = 'booklet-' + token + '.pdf';
    const published: Booklet = { ...source, pids: h.tdoc.pids, ranges, nativeFile: filename };
    const revision = { _id: state._id, revision: state.revision };
    const lease = { ...revision, 'publishing.token': token };
    const acquired = await collection().updateOne({ ...revision, ...unlocked() }, { $set: { publishing: { token, until: leaseEnd() } } });
    if (!acquired.matchedCount) throw stale();
    const renew = async () => {
        if (!(await collection().updateOne(lease, { $set: { 'publishing.until': leaseEnd() } })).matchedCount) throw stale();
    };
    try {
        const pdf = await openBooklet(await buffer(await StorageModel.get(original)));
        await installStatements(h, docs, pdf, ranges, filename, renew, async () => {
            const current = await ContestModel.get(h.tdoc.domainId, h.tdoc.docId);
            if (current.pids.join(',') !== published.pids.join(',')) throw stale();
            try {
                const res = await collection().updateOne(lease, {
                    $set: { published }, $unset: { draft: '', publishing: '' }, $inc: { revision: 1 },
                });
                if (!res.matchedCount) throw stale();
            } catch (e) {
                // A lost acknowledgment must not roll back a version that is already live.
                if ((await revisions(h.tdoc)).published?.nativeFile !== filename) throw e;
            }
        });
    } finally {
        await collection().updateOne(lease, { $unset: { publishing: '' } });
    }
    const old = state.published;
    if (old?.nativeFile) {
        for (const p of docs.filter((p) => old.pids.includes(p.docId))) {
            await removeUnusedStatementFile(p, old.nativeFile, h.user._id);
        }
    }
    if (old && old.id !== published.id) await removeFolder(folder(state._id, old.id));
    else if (old && !old.nativeFile) {
        // 0.8 stored single-problem copies alongside the original.
        await StorageModel.del(old.pids.map((pid) => folder(state._id, old.id) + '/' + pid + '.pdf'));
    }
}

async function saveBooklet(h: ContestEditHandler, publish: boolean) {
    const { tdoc } = h;
    try {
        let state = await revisions(tdoc);
        if (String(state.revision) !== h.request.body.revision || tdoc.pids.join(',') !== h.request.body.problemOrder) throw stale();
        const problems = await contestProblems(tdoc);
        if (publish) {
            const input = Object.fromEntries(problems.map(({ pid }) => [pid, {
                start: Number(h.request.body['start_' + pid]), end: Number(h.request.body['end_' + pid]),
            }]));
            await publishNative(h, state, problems, input);
        } else {
            const id = randomUUID();
            const path = folder(state._id, id);
            const content = await storeDraft(h, path, problems);
            const draft = { ...content, id, pids: tdoc.pids };
            if (!await saveDraft(state, draft)) {
                await removeFolder(path);
                throw stale();
            }
            if (state.draft) await removeFolder(folder(state._id, state.draft.id));
            state = { ...state, revision: state.revision + 1, draft };
            if (problems.length && problems.every(({ pid }) => draft.ranges[pid]?.end)) {
                await publishNative(h, state, problems, draft.ranges);
            }
        }
        h.response.redirect = h.url('contest_edit', { tid: tdoc.docId, query: { booklet: 1 } });
    } catch (e) {
        if (!(e instanceof BookletInputError)) throw e;
        h.response.status = e.status;
        await editor(h, e);
    }
}

async function openPublishedFile(tdoc: Tdoc, pid?: number) {
    let booklet = await publishedBooklet(tdoc);
    while (booklet) {
        if (pid && booklet.nativeFile) return { native: true as const };
        try {
            const path = folder(contestKey(tdoc), booklet.id) + '/' + (pid || 'all') + '.pdf';
            return { native: false as const, file: await StorageModel.get(path), filename: booklet.filename };
        } catch (e) {
            // A publisher can retire the selected version between reading the manifest and opening its file.
            const current = await publishedBooklet(tdoc);
            if (current?.id === booklet.id) throw e;
            booklet = current;
        }
    }
    throw new NotFoundError();
}

class BookletPreviewHandler extends ContestDetailBaseHandler {
    @param('tid', Types.ObjectId)
    @param('pid', Types.PositiveInt, true)
    async get(domainId: string, tid: ObjectId, pid?: number) {
        const { tdoc, tsdoc } = this;
        if (!tdoc || ContestModel.RULES[tdoc.rule]?.hidden || (pid && !tdoc.pids.includes(pid))) throw new NotFoundError();
        if (!tsdoc?.attend) throw new ContestNotAttendedError(domainId, tid);
        if (ContestModel.isNotStarted(tdoc) || (!tsdoc.startAt && !ContestModel.isDone(tdoc, tsdoc))) {
            throw new ContestNotLiveError(domainId, tid);
        }
        const opened = await openPublishedFile(tdoc, pid);
        if (opened.native) {
            const query = { tid, lang: 'zh', ...(this.request.query.dj === 'preview' ? { dj: 'preview' } : {}) };
            this.response.redirect = this.url('problem_detail', { pid, query });
            return;
        }
        const filename = pid ? 'problem-' + getAlphabeticId(tdoc.pids.indexOf(pid)) + '.pdf' : opened.filename;
        this.binary(opened.file);
        const utf8 = encodeURIComponent(filename).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16));
        this.response.disposition = 'inline; filename="' + (pid ? filename : 'problemset.pdf') + '"; filename*=UTF-8\'\'' + utf8;
        this.response.type = 'application/pdf';
        this.response.addHeader('Cache-Control', 'private, no-store');
    }
}

export function registerBooklets(ctx: Context) {
    ctx.Route('domjudge_booklet', '/contest/:tid/domjudge-ui/booklet.pdf', BookletPreviewHandler, PRIV.PRIV_USER_PROFILE, PERM.PERM_VIEW_CONTEST);
    // Attach operations to the native editor so its permissions and other addons' edit restrictions run normally.
    ctx.on('handler/create/http', (h) => {
        if (h instanceof ContestEditHandler && h.request.method === 'post' && h.args.tid) {
            Object.assign(h, {
                postBookletUpload: () => saveBooklet(h, false),
                postBookletPublish: () => saveBooklet(h, true),
            });
        }
    });
    ctx.on('handler/after/ContestEdit#get', async (h: ContestEditHandler) => {
        if (h.tdoc && h.request.query.booklet === '1' && !h.request.json) await editor(h);
    });
    ctx.on('contest/del', async (domainId, tid) => {
        const key = domainId + '/' + tid;
        await collection().deleteOne({ _id: key });
        await removeFolder('contest/' + key + '/domjudge-booklets');
    });
    ctx.on('domain/delete', (domainId) => collection().deleteMany({ domainId }).then(() => {}));
}
