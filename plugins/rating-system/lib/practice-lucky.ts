import parser from '@hydrooj/utils/lib/search';
import { problemRatingValue } from './problem-rating';

const DOMAIN = 'system';
const INTRODUCTORY_RATING = 1000;
const RATING_WINDOW = 200;

interface LuckyModels {
    ProblemModel: any;
    RecordModel: any;
    PRIV: { PRIV_USER_PROFILE: any };
    STATUS: { STATUS_ACCEPTED: number };
    getRatingState: (user: any) => { ratedCount: number, rating: number };
}

interface Candidate {
    docId: number;
    pid?: string;
    difficulty?: number;
    problemRating?: { version?: string };
}

export function choosePracticeProblem(candidates: Candidate[], target: number, random = Math.random) {
    let tier = Infinity;
    const pool: Candidate[] = [];
    for (const candidate of candidates) {
        const rating = problemRatingValue(candidate);
        if (rating === null) continue;
        const distance = Math.abs(rating - target);
        // All problems in the window share a tier. Outside it, retain only the nearest distance.
        const rank = distance <= RATING_WINDOW ? 0 : distance;
        if (rank < tier) {
            tier = rank;
            pool.length = 0;
        }
        if (rank === tier) pool.push(candidate);
    }
    return pool.length ? pool[Math.floor(random() * pool.length)] : null;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function luckyQuery(handler: any, raw: string, problems: any) {
    const parsed = parser.parse(raw, {
        keywords: ['category', 'difficulty', 'rating', 'namespace'], offsets: false, alwaysArray: true, tokenize: true,
    });
    const categories: string[] = parsed.category || [];
    const text = (parsed.text || []).join(' ');
    const query: any = {};
    const clauses: any[] = categories.map((tag) => ({ tag }));
    if (parsed.namespace?.length) {
        const namespace = parsed.namespace[0];
        const prefix = handler.domain.namespaces?.[namespace];
        clauses.push(prefix ? { sort: new RegExp('^' + escapeRegex(prefix) + '-') } : { tag: namespace });
    }
    if (clauses.length) query.$and = clauses;
    const difficulties = [...(parsed.difficulty || []), ...(parsed.rating || [])];
    if (difficulties.length) query.difficulty = { $in: difficulties.filter((v) => /^\d+$/.test(v)).map(Number) };

    const order: string[] = [];
    if (text) {
        const provider = Object.values((global as any).Hydro?.module?.problemSearch || {})[0] as Function | undefined;
        if (provider) {
            const count = await problems.count(DOMAIN, {});
            const result = await provider(DOMAIN, text, { skip: 0, limit: Math.max(1, count) });
            order.push(...result.hits.filter((hit: string) => /^system\/\d+$/.test(hit)));
            query.docId = { $in: order.map((hit) => Number(hit.split('/')[1])) };
        } else {
            const pattern = new RegExp((text.length === 1 ? '^' : '') + escapeRegex(text), 'i');
            const alternatives: any[] = [{ title: pattern }, { pid: pattern }, { tag: text }];
            if (/^(?:P)?\d+$/i.test(text)) alternatives.push({ docId: Number(text.replace(/^P/i, '')) });
            (query.$and ||= []).push({ $or: alternatives });
        }
    }
    handler.queryContext = { query, parsed, text, category: [...categories], sort: order, fail: false, hint: 'basic' };
    await handler.ctx.parallel('problem/list', query, handler, order);
    return query;
}

export function installPracticeLucky(ctx: any, models: LuckyModels) {
    const { ProblemModel, RecordModel, PRIV, STATUS, getRatingState } = models;
    ctx.on('handler/before/ProblemRandom#get', (handler: any) => {
        if (handler.domain?._id !== DOMAIN) return;
        // Replace this request's GET method. All remaining Hydro permission and proctor hooks still run.
        handler.get = async () => {
            const raw = typeof handler.args?.q === 'string' ? handler.args.q : '';
            handler.response.addHeader('Cache-Control', 'private, no-store');
            if (!handler.user.hasPriv(PRIV.PRIV_USER_PROFILE)) {
                const next = handler.url('problem_random', { query: raw ? { q: raw } : {} });
                handler.response.redirect = handler.url('user_login', { query: { redirect: next } });
                return;
            }
            const query = await luckyQuery(handler, raw, ProblemModel);
            const state = getRatingState(handler.user._dudoc || handler.user);
            const target = state.ratedCount > 0 ? state.rating : INTRODUCTORY_RATING;
            let selected: Candidate | null = null;
            if (!handler.queryContext.fail) {
                const uid = handler.user._id;
                const [statuses, records] = await Promise.all([
                    ProblemModel.getMultiStatus(DOMAIN, { uid, status: STATUS.STATUS_ACCEPTED })
                        .project({ docId: 1 }).toArray(),
                    RecordModel.coll.distinct('pid', {
                        domainId: DOMAIN, uid, status: STATUS.STATUS_ACCEPTED,
                        contest: { $nin: [RecordModel.RECORD_PRETEST, RecordModel.RECORD_GENERATE] },
                        input: { $exists: false }, hackTarget: { $exists: false }, 'files.hack': { $exists: false },
                        canceled: { $ne: true }, disqualified: { $ne: true },
                    }),
                ]);
                const solved = [...new Set([...statuses.map((row: any) => row.docId), ...records])];
                const candidates = await ProblemModel.getMulti(DOMAIN, { $and: [query, {
                    hidden: false, _problemDuplicateArchive: { $exists: false }, docId: { $nin: solved },
                }] }, ['docId', 'pid', 'difficulty', 'problemRating']).toArray();
                selected = choosePracticeProblem(candidates, target);
            }
            if (selected) {
                const pid = selected.pid || selected.docId;
                handler.response.body = { pid };
                handler.response.redirect = handler.url('problem_detail', { pid });
                return;
            }
            handler.response.template = 'practice_lucky_empty.html';
            handler.response.body = { qs: raw };
        };
    });
}
