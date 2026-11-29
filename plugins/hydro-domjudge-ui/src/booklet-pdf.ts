import { PDFDocument } from 'pdf-lib';
import { getDocumentProxy } from 'unpdf';

export interface BookletProblem { pid: number; letter: string; title: string }
export interface PageRange { start: number; end: number }
export type PageRanges = Record<number, Partial<PageRange>>;
export class BookletInputError extends Error {
    constructor(message: string, readonly status = 400) { super(message); }
}

export async function openBooklet(bytes: Buffer) {
    try {
        const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
        if (pdf.getPageCount()) return pdf;
    } catch { /* Includes encrypted PDFs. */ }
    throw new BookletInputError('无法读取题面册，请上传可打开、未加密且含有页面的 PDF。');
}

function matchProblem(text: string, problems: BookletProblem[], bookmark = false) {
    const line = text.normalize('NFKC').trim();
    const titleKey = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    const title = problems.find((p) => titleKey(p.title) === titleKey(line));
    if (title) return title.pid;
    const match = /^(?:problem\s+|题目\s*|试题\s*)([a-z]+)(?=$|[\s.:、)–—-])/i.exec(line)
        || /^([a-z]+)\s*题(?:目)?(?=$|[\s.:、)–—-])/i.exec(line)
        || /^([a-z]+)[.:、)–—-]\s*\S/i.exec(line)
        || (bookmark && /^([a-z]+)(?:\s|$)/i.exec(line));
    return match ? problems.find((p) => p.letter === match[1].toUpperCase())?.pid : undefined;
}

type Reader = Awaited<ReturnType<typeof getDocumentProxy>>;
type Candidates = Map<number, Set<number>>;

function remember(found: Candidates, pid: number, page: number) {
    if (!found.has(pid)) found.set(pid, new Set());
    found.get(pid)!.add(page);
}

async function bookmarkStarts(reader: Reader, problems: BookletProblem[]) {
    const found: Candidates = new Map();
    const stack = [...(await reader.getOutline() || [])];
    while (stack.length) {
        const node = stack.pop()!;
        stack.push(...node.items);
        const pid = matchProblem(node.title, problems, true);
        if (pid === undefined || !node.dest) continue;
        const dest = typeof node.dest === 'string' ? await reader.getDestination(node.dest) : node.dest;
        if (dest?.[0] == null) continue;
        const index = typeof dest[0] === 'number' ? dest[0] : await reader.getPageIndex(dest[0]);
        if (index >= 0 && index < reader.numPages) remember(found, pid, index + 1);
    }
    return found;
}

async function headingStarts(reader: Reader, problems: BookletProblem[]) {
    const found: Candidates = new Map();
    for (let n = 1; n <= reader.numPages; n++) {
        const page = await reader.getPage(n);
        const { items } = await page.getTextContent();
        const lines: string[] = [];
        let line = '';
        for (const item of items) {
            if (!('str' in item)) continue;
            line += item.str;
            if (item.hasEOL) {
                if (line.trim()) lines.push(line);
                line = '';
            }
            if (lines.length >= 12) break;
        }
        if (line.trim()) lines.push(line);
        const ids = new Set(lines.map((s) => matchProblem(s, problems)).filter((pid) => pid !== undefined));
        // A contents page can name several problems together.
        if (ids.size === 1) remember(found, [...ids][0], n);
        page.cleanup();
    }
    return found;
}

export async function suggestRanges(bytes: Buffer, problems: BookletProblem[]): Promise<PageRanges> {
    if (!problems.length) return {};
    const reader = await getDocumentProxy(Uint8Array.from(bytes), { verbosity: 0 });
    try {
        const bookmarks = await bookmarkStarts(reader, problems).catch((): Candidates => new Map());
        const headings = problems.every((p) => bookmarks.get(p.pid)?.size === 1)
            ? new Map<number, Set<number>>() : await headingStarts(reader, problems);
        const starts = problems.map(({ pid }) => {
            const marked = bookmarks.get(pid);
            const pages = marked?.size === 1 ? marked : headings.get(pid);
            return pages?.size === 1 ? [...pages][0] : undefined;
        });
        const unique = starts.filter((n): n is number => n !== undefined);
        if (unique.some((n, i) => i > 0 && n <= unique[i - 1])) return {};
        const ranges: PageRanges = {};
        problems.forEach(({ pid }, i) => {
            const start = starts[i];
            if (!start) return;
            const next = i === starts.length - 1 ? reader.numPages + 1 : starts[i + 1];
            ranges[pid] = next ? { start, end: next - 1 } : { start };
        });
        return ranges;
    } finally {
        await reader.loadingTask.destroy();
    }
}

export function checkRanges(problems: BookletProblem[], input: PageRanges, pages: number) {
    if (!problems.length) throw new BookletInputError('请先在比赛中添加题目，再发布题面册。');
    const ranges: Record<number, PageRange> = {};
    for (const { pid, letter } of problems) {
        const start = Number(input[pid]?.start);
        const end = Number(input[pid]?.end);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > pages) {
            throw new BookletInputError(letter + ' 题的页码有误。请填写 1 至 ' + pages + ' 之间的起止页，结束页须大于或等于起始页。');
        }
        ranges[pid] = { start, end };
    }
    const ordered = [...problems].sort((a, b) => ranges[a.pid].start - ranges[b.pid].start);
    for (let i = 1; i < ordered.length; i++) {
        const prev = ordered[i - 1];
        const curr = ordered[i];
        if (ranges[curr.pid].start <= ranges[prev.pid].end) {
            throw new BookletInputError(prev.letter + ' 题与 ' + curr.letter + ' 题的页码重叠，请核对。');
        }
    }
    return ranges;
}

export async function extractProblemPdf(source: PDFDocument, { start, end }: PageRange) {
    const result = await PDFDocument.create();
    const indices = Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i);
    for (const page of await result.copyPages(source, indices)) result.addPage(page);
    return Buffer.from(await result.save({ addDefaultPage: false }));
}
