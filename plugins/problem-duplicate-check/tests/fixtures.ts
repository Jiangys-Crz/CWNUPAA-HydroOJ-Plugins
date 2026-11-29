import path from 'node:path';
import nunjucks from 'nunjucks';

export const statement = '给定一个长度为 n 的整数序列，请你求出所有整数之和。第一行输入正整数 n，第二行包含 n 个整数 a_i。输出所有整数的总和。数据保证 n 不超过 100000，且每个整数的绝对值不超过 1000000。';
class FixtureLoader extends nunjucks.Loader {
    getSource(name: string) {
        if (name === 'layout/basic.html') return { src: '<html><head><meta charset="utf-8"><link rel="stylesheet" href="/theme.css"></head><body>{% block content %}{% endblock %}</body></html>', path: name, noCache: true };
        if (['components/record.html', 'components/problem.html'].includes(name)) return { src: '', path: name, noCache: true };
        if (['partials/problem_stat.html', 'partials/problem_list.html', 'partials/category.html', 'partials/problem_lucky.html'].includes(name)) return { src: '', path: name, noCache: true };
        return null;
    }
}
export const previewEnvironment = () => new nunjucks.Environment([
    new FixtureLoader(), new nunjucks.FileSystemLoader(path.join(__dirname, '../templates')),
], { autoescape: true });

export function previewData(): any {
    const job = { _id: 'job1', status: 'complete', phase: '检测完成，可逐对选择保留题目', total: 256, checked: 32640, comparisons: 32640,
        skipped: 2, resultCount: 3, titleThreshold: 0.6, warnings: [], createdAt: new Date('2026-10-06T12:30:00Z') };
    const rows = [
        { _id: 'pair1', firstDocId: 1001, secondDocId: 2086, firstTitle: '数列求和', secondTitle: '整数数列求和', similarity: 1, titleSimilarity: 0.83, fresh: true, decision: 'pending', statusText: '待处理', firstLanguage: 'zh_CN', secondLanguage: 'default' },
        { _id: 'pair2', firstDocId: 1042, secondDocId: 2235, firstTitle: '最短路径', secondTitle: '最短路径', similarity: 0.943, titleSimilarity: 1, fresh: true, decision: 'pending', statusText: '待处理' },
        { _id: 'pair3', firstDocId: 1148, secondDocId: 2413, firstTitle: '区间统计', secondTitle: '区间统计问题', similarity: 0.856, titleSimilarity: 0.79, fresh: true, decision: 'pending', statusText: '待处理' },
    ];
    return { job, rows, pair: rows[0], count: 3, page: 1, pageCount: 1, recycleCount: 5, view: 'pending', history: [], activeJob: null,
        first: { docId: 1001, pid: 'P1001', title: '数列求和', nSubmit: 428, nAccept: 306, owner: 2, hidden: false },
        second: { docId: 2086, pid: 'P2086', title: '整数数列求和', nSubmit: 17, nAccept: 9, owner: 3, hidden: true },
        firstText: `题目描述\n\n${statement}\n\n样例输入\n5\n1 2 3 4 5\n\n样例输出\n15`,
        secondText: `题目描述\n\n${statement}\n\n样例输入\n5\n1 2 3 4 5\n\n样例输出\n15`,
        percent: (v: number) => (100 * v).toFixed(1), UiContext: { cdn_prefix: '/' },
        statuses: { complete: '检测完成', queued: '排队中', running: '检测中', cancelled: '已停止', failed: '检测失败' },
        datetimeSpan: (date: Date) => date.toISOString().slice(0, 16).replace('T', ' '),
        _: (s: string) => s, duplicateAllowed: true,
        handler: { user: { hasPriv: () => true, hasPerm: () => true } }, PRIV: { PRIV_USER_PROFILE: 4 }, perm: { PERM_CREATE_PROBLEM: 1n },
        ui: { getNodes: () => [] },
        url: (name: string, args: any = {}) => {
            const paths: any = { problem_duplicate: '/problem-duplicates', problem_duplicate_detail: '/problem-duplicates/pair',
                problem_duplicate_recycle: '/problem-duplicates/recycle', problem_duplicate_cancel: '/problem-duplicates/cancel',
                problem_duplicate_status: '/problem-duplicates/status', problem_main: '/p' };
            if (name === 'problem_detail') return `/p/${args.pid}`;
            if (name === 'problem_files') return `/p/${args.pid}/files`;
            if (name === 'user_detail') return `/user/${args.uid}`;
            const query = new URLSearchParams(args.query || {}).toString();
            return (paths[name] || `/${name}`) + (args.pairId ? `/${args.pairId}` : args.jobId ? `/${args.jobId}` : '') + (query ? `?${query}` : '');
        },
    };
}
