import type { PDFDocument } from 'pdf-lib';
import {
    FileLimitExceededError, PERM, PRIV, ProblemIsReferencedError, ProblemModel,
    type ProblemDoc, type StatementEntry,
} from 'hydrooj';
import type { ContestEditHandler } from 'hydrooj/src/handler/contest';
import { extractProblemPdf, PageRange } from './booklet-pdf';

const language = 'zh';
const defaultName = 'problem.zh.pdf';

export async function editableProblems(h: ContestEditHandler) {
    const { domainId, pids } = h.tdoc;
    const docs = await ProblemModel.getList(domainId, pids, true, true,
        ['docId', 'domainId', 'owner', 'maintainer', 'reference', 'data', 'additional_file', 'content', 'html'], true);
    return pids.map((pid) => {
        const p = docs[pid];
        if (!h.user.own(p, PERM.PERM_EDIT_PROBLEM_SELF)) h.checkPerm(PERM.PERM_EDIT_PROBLEM);
        if (p.reference) throw new ProblemIsReferencedError('edit files');
        return p;
    });
}

async function reloadProblem(p: ProblemDoc) {
    return await ProblemModel.get(
        p.domainId,
        p.docId,
        ['docId', 'domainId', 'reference', 'additional_file', 'content', 'html'],
        true,
    );
}

export async function removeUnusedStatementFile(p: ProblemDoc, filename: string, operator: number) {
    const current = await reloadProblem(p);
    if (!current) return;
    const entries = await ProblemModel.getStatements(current);
    if (!entries.some((s) => s.file === filename || s.content?.includes(filename))) {
        await ProblemModel.delAdditionalFile(current.domainId, current.docId, filename, operator);
    }
}

// Keep the old native statements and files available until every new PDF has been attached.
// A failed edit restores the replaced language without overwriting unrelated language edits.
export async function installStatements(
    h: ContestEditHandler, problems: ProblemDoc[], pdf: PDFDocument, ranges: Record<number, PageRange>,
    filename: string, renew: () => Promise<void>, commit: () => Promise<void>,
) {
    const attachments: ProblemDoc[] = [];
    const changed: { p: ProblemDoc; previous: StatementEntry[] }[] = [];
    try {
        for (const p of problems) {
            const part = await extractProblemPdf(pdf, ranges[p.docId]);
            if (!h.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM)) {
                const files = [...(p.data || []), ...(p.additional_file || [])];
                if (files.length + 1 >= h.ctx.setting.get('limit.problem_files_max')) throw new FileLimitExceededError('count');
                const size = files.reduce((sum, f) => sum + f.size, part.length);
                if (size >= h.ctx.setting.get('limit.problem_files_max_size')) throw new FileLimitExceededError('size');
            }
            await renew();
            attachments.push(p);
            await ProblemModel.addAdditionalFile(p.domainId, p.docId, filename, part, h.user._id);
        }
        for (const p of problems) {
            await renew();
            const entries = await ProblemModel.getStatements(p);
            const other = entries.filter((s) => s.lang !== language);
            const name = other.some((s) => s.name === defaultName) ? filename : defaultName;
            changed.push({ p, previous: entries.filter((s) => s.lang === language) });
            await ProblemModel.setStatements(p.domainId, p.docId, [{ lang: language, name, file: filename }, ...other]);
        }
        await commit();
    } catch (error) {
        try {
            for (const { p, previous } of changed.reverse()) {
                const fresh = await reloadProblem(p);
                if (!fresh) continue;
                const current = await ProblemModel.getStatements(fresh);
                if (!current.some((s) => s.file === filename)) continue;
                const keep = current.filter((s) => s.file !== filename);
                await ProblemModel.setStatements(fresh.domainId, fresh.docId, [
                    ...keep, ...previous.filter((s) => !keep.some((kept) => kept.name === s.name)),
                ]);
            }
        } finally {
            for (const p of attachments) await removeUnusedStatementFile(p, filename, h.user._id);
        }
        throw error;
    }
}
