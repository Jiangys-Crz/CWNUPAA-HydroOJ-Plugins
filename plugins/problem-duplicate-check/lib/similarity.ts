import { createHash } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import { Parser } from 'htmlparser2';

export const STATEMENT_THRESHOLD = 0.8;
export const TITLE_THRESHOLD = 0.6;
export const ARCHIVE_FIELD = '_problemDuplicateArchive';
const markdown = new MarkdownIt({ html: true, breaks: true });
const validateLink = markdown.validateLink.bind(markdown);
// Hydro supports attachment URLs that standard Markdown disallows. This
// renderer is only used to extract text; it never displays or fetches links.
markdown.validateLink = (url) => /^file:\/\//i.test(url) || validateLink(url);
const sectionLabel = /^(题目描述|题目背景|输入格式|输出格式|样例输入\s*\d*|样例输出\s*\d*|数据范围|说明\/提示|输入|输出|description|input(?: format)?|output(?: format)?|sample (?:input|output)\s*\d*|constraints)$/i;

export interface InputProblem {
    id: string;
    docId: number;
    pid?: string;
    title: string;
    content: string | Record<string, string>;
    html?: boolean;
}
export interface Variant { language: string; text: string }
export interface PreparedProblem extends InputProblem { variants: Variant[]; fingerprint: string }
export interface Match { firstId: string; secondId: string; similarity: number; titleSimilarity: number; firstLanguage: string; secondLanguage: string }

export function fingerprint(problem: Pick<InputProblem, 'title' | 'content' | 'html'>) {
    // Exact stored values, not normalized text: changed statements require a new review.
    return createHash('sha256').update(JSON.stringify([problem.title, problem.content, !!problem.html])).digest('hex');
}

export function plainStatement(content: string, html = false) {
    const chunks: string[] = [];
    const skipped: string[] = [];
    const parser = new Parser({
        onopentag(name, attrs) {
            if (['script', 'style', 'annotation-xml'].includes(name)) skipped.push(name);
            if (skipped.length) return;
            if (['p', 'div', 'br', 'li', 'pre', 'tr', 'h1', 'h2', 'h3', 'h4'].includes(name)) chunks.push('\n');
            if (name === 'img') chunks.push(` [图片:${attrs.alt || attrs.src?.split('/').pop() || ''}] `);
        },
        ontext(text) { if (!skipped.length) chunks.push(text); },
        onclosetag(name) {
            if (skipped[skipped.length - 1] === name) { skipped.pop(); return; }
            if (!skipped.length && ['p', 'div', 'li', 'pre', 'tr', 'h1', 'h2', 'h3', 'h4'].includes(name)) chunks.push('\n');
        },
    }, { decodeEntities: true });
    // Markdown formatting and HTML tags do not count as differences. Math,
    // sample data, punctuation, numbers and operators remain in the comparison.
    parser.end(html ? content : markdown.render(content));
    return chunks.join('').normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '')
        .split('\n').map((line) => line.trim().replace(/\s+/g, ' '))
        .filter((line) => line && !sectionLabel.test(line)).join('\n');
}

export function variants(problem: Pick<InputProblem, 'content' | 'html'>): Variant[] {
    let content: any = problem.content;
    if (typeof content === 'string') {
        try { const parsed = JSON.parse(content); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) content = parsed; }
        catch { /* A normal Markdown statement. */ }
    }
    const items = typeof content === 'string' ? [['default', content]] : Object.entries(content || {});
    return items.filter(([, text]) => typeof text === 'string').map(([language, text]) => ({
        language: String(language), text: plainStatement(text as string, problem.html),
    }));
}

export function normalizeTitle(title: string, pid?: string) {
    let text = title.normalize('NFKC').trim().toLowerCase();
    // Only remove the actual problem identifier; do not erase meaningful
    // numbers such as "最短路 1" versus "最短路 2".
    if (pid) {
        const prefix = pid.normalize('NFKC').toLowerCase();
        if (text.startsWith(prefix) && /^[\s:：.、\-\]\)]+/.test(text.slice(prefix.length))) text = text.slice(prefix.length).replace(/^[\s:：.、\-\]\)]+/, '');
    }
    return text.replace(/[^\p{L}\p{N}]+/gu, '');
}

export function grams(text: string, width: number) {
    const chars = Array.from(text.replace(/\s+/gu, ''));
    const result = new Map<string, number>();
    if (!chars.length) return result;
    if (chars.length < width) { result.set(chars.join(''), 1); return result; }
    for (let i = 0; i <= chars.length - width; i++) {
        const gram = chars.slice(i, i + width).join('');
        result.set(gram, (result.get(gram) || 0) + 1);
    }
    return result;
}
export const weight = (items: Map<string, number>) => [...items.values()].reduce((a, b) => a + b, 0);
export const hasBody = (text: string) => text.replace(/\[图片:[^\]]*\]/g, '').replace(/@PDF\b/gi, '').replace(/\s/g, '').length > 0;
export function dice(a: Map<string, number>, b: Map<string, number>, aWeight = weight(a), bWeight = weight(b)) {
    if (!aWeight || !bWeight) return 0;
    let overlap = 0;
    const [small, large] = a.size < b.size ? [a, b] : [b, a];
    for (const [gram, count] of small) overlap += Math.min(count, large.get(gram) || 0);
    return 2 * overlap / (aWeight + bWeight);
}
export function titleScore(a: string, b: string, aPid?: string, bPid?: string) {
    const first = normalizeTitle(a, aPid); const second = normalizeTitle(b, bPid);
    if (!first || !second) return 0;
    if (first === second) return 1;
    if ((first.match(/\d+/g) || []).join(',') !== (second.match(/\d+/g) || []).join(',')) return 0;
    return dice(grams(first, 1), grams(second, 1)) * 0.4 + dice(grams(first, 2), grams(second, 2)) * 0.6;
}

export function scan(problems: PreparedProblem[], options: {
    titleThreshold: number; maxPairs: number;
    onBatch: (pairs: Match[], checked: number, total: number) => void;
}) {
    const prepared = problems.map((problem) => ({
        ...problem,
        titleKey: normalizeTitle(problem.title, problem.pid),
        texts: problem.variants.filter((v) => hasBody(v.text))
            .map((v) => { const items = grams(v.text, 5); return { ...v, items, weight: weight(items) }; }),
    }));
    const titleIndex = new Map<string, number[]>();
    let count = 0; let checked = 0; let batch: Match[] = [];
    const total = prepared.length * (prepared.length - 1) / 2;
    for (let i = 0; i < prepared.length; i++) {
        const first = prepared[i];
        const candidates = new Set<number>();
        // Any title passing the positive Dice threshold must share a character.
        // This exact pruning never loses a qualifying pair.
        for (const char of new Set(Array.from(first.titleKey))) {
            for (const j of titleIndex.get(char) || []) candidates.add(j);
        }
        for (const j of candidates) {
            const second = prepared[j];
            if (options.titleThreshold === 1 && first.titleKey !== second.titleKey) continue;
            const titleSimilarity = titleScore(first.title, second.title, first.pid, second.pid);
            if (titleSimilarity + 1e-12 < options.titleThreshold) continue;
            let best: Match | undefined;
            for (const a of first.texts) for (const b of second.texts) {
                // Languages sharing a prefix (zh/zh_CN) are comparable. A plain
                // statement also compares with each available translation.
                if (a.language !== 'default' && b.language !== 'default'
                    && a.language.split(/[-_]/)[0] !== b.language.split(/[-_]/)[0]) continue;
                if (2 * Math.min(a.weight, b.weight) / (a.weight + b.weight) + 1e-12 < STATEMENT_THRESHOLD) continue;
                const similarity = dice(a.items, b.items, a.weight, b.weight);
                if (similarity + 1e-12 >= STATEMENT_THRESHOLD && (!best || similarity > best.similarity)) {
                    best = { firstId: second.id, secondId: first.id, similarity, titleSimilarity,
                        firstLanguage: b.language, secondLanguage: a.language };
                }
            }
            if (best) {
                if (++count > options.maxPairs) throw new Error(`相似题目配对超过 ${options.maxPairs}，本次未完成。请提高 maxPairs 后重新检测。`);
                batch.push(best);
                if (batch.length >= 100) { options.onBatch(batch, checked, total); batch = []; }
            }
        }
        checked += i;
        for (const char of new Set(Array.from(first.titleKey))) {
            if (!titleIndex.has(char)) titleIndex.set(char, []);
            titleIndex.get(char)!.push(i);
        }
        if (i % 100 === 0) { options.onBatch(batch, checked, total); batch = []; }
    }
    options.onBatch(batch, checked, total);
    return { count, checked, total };
}
