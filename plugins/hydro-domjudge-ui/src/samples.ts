import { getAlphabeticId } from '@hydrooj/utils';
import { DomUtils, parseDocument } from 'htmlparser2';
import type { Element } from 'domhandler';
import {
    ContestModel, ContestNotAttendedError, ContestNotLiveError, Handler, NotFoundError,
    ObjectId, param, ProblemModel, Tdoc, Types, Zip,
} from 'hydrooj';
import { ContestDetailBaseHandler } from 'hydrooj/src/handler/contest';
import { attachmentSamples, collectPairs, Sample, SampleTarget } from './sample-files';

type Label = { side: keyof Sample; id?: number };

function sampleLabel(text: string, inSamples = false): Label | undefined {
    const label = text.toLowerCase().replace(/[\s#：:（）()_.-]/g, '');
    const match = /^(samples?|examples?|样例|示例|样本)?(\d*)(input|output|输入|输出)(samples?|examples?|样例|示例|样本)?(\d*)$/.exec(label);
    if (!match || !(inSamples || match[1] || match[4] || match[2] || match[5])) return;
    const digits = match[2] || match[5];
    const id = digits ? Number(digits) : undefined;
    if (id !== undefined && !Number.isSafeInteger(id)) return;
    return { side: /^(input|输入)$/.test(match[3]) ? 'input' : 'output', id };
}

function polygonLabel(el: Element): Label | undefined {
    let side: keyof Sample | undefined;
    for (let node = el.parent; node && DomUtils.isTag(node); node = node.parent) {
        const classes = node.attribs.class?.split(/\s+/) || [];
        if (classes.includes('input')) side = 'input';
        if (classes.includes('output')) side = 'output';
        if (classes.includes('sample-test')) return side && { side };
    }
}

function sampleText(el: Element, code: Element | null) {
    if (el.attribs['data-content'] !== undefined) return el.attribs['data-content'];
    const lines = el.children.filter((child) => DomUtils.isTag(child)
        && child.attribs.class?.split(/\s+/).includes('test-example-line'));
    return lines.length ? lines.map((line) => DomUtils.getText(line)).join('\n') : DomUtils.getText(code || el);
}

function* sampleBlocks(html: string) {
    const root = parseDocument(html, { withStartIndices: true });
    const elements = DomUtils.findAll((e) => /^h[1-6]$/.test(e.name) || e.name === 'pre'
        || e.name === 'p' || e.attribs.class === 'title', root.children);
    const next = { input: 1, output: 1 };
    let heading: Label | undefined;
    let sampleSection = false;
    for (const el of elements) {
        if (el.name !== 'pre') {
            const text = DomUtils.textContent(el).trim();
            heading = sampleLabel(text, sampleSection);
            if (!heading && el.name.startsWith('h')) sampleSection = /^(?:samples?|examples?|样例|示例)\s*#?\s*\d*$/i.test(text);
            continue;
        }
        const code = DomUtils.findOne((e) => e.name === 'code', el.children);
        const classes = [el.attribs.class, code?.attribs.class].join(' ');
        const tag = /(?:^|\s)(?:language-)?(input|output)(\d*)(?=\s|$)/i.exec(classes);
        const polygon = polygonLabel(el);
        const label = tag ? sampleLabel(tag[1] + tag[2], true) : polygon || heading;
        const needsHeading = !!tag && label?.side !== heading?.side && !polygon;
        heading = undefined;
        if (!label) continue;
        const id = label.id ?? next[label.side];
        next[label.side] = Math.max(next[label.side], id + 1);
        yield { el, code, side: label.side, id, needsHeading };
    }
}

export function withSampleHeadings(html: string, renderHeading: (side: keyof Sample, id: number) => string) {
    if (!/<pre\b/i.test(html)) return html;
    const parts: string[] = [];
    let start = 0;
    for (const { el, side, id, needsHeading } of sampleBlocks(html)) {
        if (!needsHeading || el.startIndex === null) continue;
        // Insert before the fence without reserializing math, code, or other rendered markup.
        parts.push(html.slice(start, el.startIndex), renderHeading(side, id));
        start = el.startIndex;
    }
    return parts.length ? parts.join('') + html.slice(start) : html;
}

export function samplesFromHtml(html: string): Sample[] {
    const pairs = new Map<number, Partial<Sample>>();
    for (const { el, code, side, id } of sampleBlocks(html)) {
        const pair = pairs.get(id) || {};
        pair[side] = sampleText(el, code).replace(/\r\n?/g, '\n');
        pairs.set(id, pair);
    }
    return [...pairs].sort(([a], [b]) => a - b).map(([, pair]) => pair)
        .filter((p): p is Sample => p.input !== undefined && p.output !== undefined);
}

export async function contestSamples(handler: Handler, tdoc: Tdoc, pid?: number, zip?: Zip.ZipWriter<Uint8Array>) {
    const pids = pid ? [pid] : tdoc.pids;
    const language = handler.request.query.lang || handler.user.viewLang || handler.session.viewLang;
    const problems = await ProblemModel.getList(tdoc.domainId, pids, true, true,
        ['domainId', 'docId', 'content', 'html', 'reference', 'additional_file'], true);
    const samples: Record<number, true> = {};
    const collect = async (id: number, index: number) => {
        const pdoc = problems[id];
        const target: SampleTarget | undefined = zip && { zip, prefix: pid ? '' : getAlphabeticId(index) + '/' };
        const files = pdoc.reference
            ? await ProblemModel.get(pdoc.reference.domainId, pdoc.reference.pid, ['domainId', 'docId', 'additional_file']) : pdoc;
        if (files && await attachmentSamples(files, target)) {
            samples[id] = true;
            return;
        }
        const entries = await ProblemModel.getStatements(pdoc);
        const preferred = entries.find((s) => s.lang === language)
            || entries.find((s) => language && s.lang?.startsWith(language)) || entries[0];
        for (const entry of entries) {
            if (entry.lang !== preferred.lang || !entry.content) continue;
            const ext = entry.name.split('.').pop()?.toLowerCase();
            if ((ext !== 'md' && ext !== 'html')
                || /@\[pdf\]\(|<(?:embed|object|iframe)\b[^>]*(?:application\/pdf|\.pdf\b)/i.test(entry.content)) continue;
            const html = ext === 'html' ? entry.content : global.Hydro.module.contentRenderer.md.render(entry, { pdoc });
            if (await collectPairs(samplesFromHtml(html), target, (value) => Buffer.from(value))) {
                samples[id] = true;
                break;
            }
        }
    };
    if (zip) {
        for (const [index, id] of pids.entries()) await collect(id, index);
    } else await Promise.all(pids.map(collect));
    return samples;
}

export class SamplesHandler extends ContestDetailBaseHandler {
    @param('tid', Types.ObjectId)
    @param('pid', Types.PositiveInt, true)
    async get(domainId: string, tid: ObjectId, pid?: number) {
        const { tdoc, tsdoc } = this;
        if (!tdoc || ContestModel.RULES[tdoc.rule]?.hidden || (pid && !tdoc.pids.includes(pid))) throw new NotFoundError();
        if (!tsdoc?.attend) throw new ContestNotAttendedError(domainId, tid);
        if (ContestModel.isNotStarted(tdoc) || (!tsdoc.startAt && !ContestModel.isDone(tdoc, tsdoc))) {
            throw new ContestNotLiveError(domainId, tid);
        }
        const zip = new Zip.ZipWriter(new Zip.Uint8ArrayWriter());
        const samples = await contestSamples(this, tdoc, pid, zip);
        if (!Object.keys(samples).length) throw new NotFoundError();
        this.binary(Buffer.from(await zip.close()), pid ? `samples-${getAlphabeticId(tdoc.pids.indexOf(pid))}.zip` : 'samples.zip');
        this.response.type = 'application/zip';
        this.response.addHeader('Cache-Control', 'private, no-store');
    }
}
