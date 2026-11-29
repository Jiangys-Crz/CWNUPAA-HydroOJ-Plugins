import path from 'node:path';
import nunjucks from 'nunjucks';
import { languageLabel, percent, severity } from '../lib/engine';

const base = `<html><head><meta charset="utf-8"></head><body>{% block content %}{% endblock %}</body></html>`;
class FixtureLoader extends nunjucks.Loader {
    getSource(name: string) {
        const text = name === 'layout/basic.html' ? base
            : name === 'components/user.html' ? '{% macro render_inline(udoc, badge=false) %}{{ udoc.uname }}{% endmacro %}'
                : name === 'components/contest.html' ? '{% macro render_time(time) %}time{% endmacro %}{% macro render_duration(tdoc) %}2{% endmacro %}'
                    : null;
        return text === null ? null : { src: text, path: name, noCache: true };
    }
}
export function previewEnvironment() {
    return new nunjucks.Environment([
        new FixtureLoader(), new nunjucks.FileSystemLoader(path.join(__dirname, '../templates')),
    ], { autoescape: true });
}
export function previewData() {
    const tdoc = { docId: '6ac48eca9b14de610ce5d228', title: '算法竞赛 · 示例比赛', pids: [100, 101, 102], rule: 'acm', attend: 42, owner: 2 };
    return {
        tdoc, codeCheckAllowed: true, codeCheckUrl: '/contest/6ac48eca9b14de610ce5d228/code-check',
        codeCheckCancelUrl: '/contest/6ac48eca9b14de610ce5d228/code-check/cancel',
        UiContext: { cdn_prefix: '/' }, percent, severity, languageLabel, page: 1, pageCount: 1, count: 3, level: 'all', pid: '', activeJob: null,
        job: { _id: 'job1', status: 'complete', phase: '分析结束', total: 128, compared: 128, skipped: 0, resultCount: 3, minTokens: 9, warnings: [], createdAt: new Date(), pids: [100, 101, 102], submissionScope: 'all' },
        history: [], owner_udoc: { uname: '赛事管理员' }, tsdoc: {},
        udict: { 2: { uname: 'jiangys' }, 3: { uname: 'alice' }, 4: { uname: 'bob' }, 5: { uname: 'carol' } },
        pdict: { 100: { title: 'A. 数列计算' }, 101: { title: 'B. 最短路径' }, 102: { title: 'C. 区间统计' } },
        rows: [
            { _id: 'pair1', pid: 100, firstUid: 2, secondUid: 3, language: 'c-cpp', similarity: 1 },
            { _id: 'pair2', pid: 101, firstUid: 2, secondUid: 4, language: 'python3', similarity: 0.674 },
            { _id: 'pair3', pid: 102, firstUid: 3, secondUid: 5, language: 'java', similarity: 0.129 },
        ],
        datetimeSpan: (date: Date, _relative = true, format = '') => date.toISOString().slice(0, format.includes('ss') ? 19 : 16).replace('T', ' '),
        _: (text: string) => text,
        model: { contest: { statusText: () => '已结束', RULES: { acm: { TEXT: 'ACM' } } } },
        url: (name: string, args: any) => {
            const query = new URLSearchParams(args.query || {}).toString();
            if (name === 'problem_detail') return `/p/${args.pid}${query ? `?${query}` : ''}`;
            if (name === 'user_detail') return `/user/${args.uid}`;
            return `/contest/${args.tid}/${name}${args.pairId ? `/${args.pairId}` : ''}${query ? `?${query}` : ''}`;
        },
    };
}
