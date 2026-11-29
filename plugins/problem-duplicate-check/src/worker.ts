import { parentPort, workerData } from 'node:worker_threads';
import { fingerprint, hasBody, scan, variants } from '../lib/similarity';

try {
    const problems = workerData.problems.map((problem: any) => ({ ...problem, fingerprint: fingerprint(problem), variants: variants(problem) }));
    const skipped = problems.filter((p: any) => !p.variants.some((v: any) => hasBody(v.text)))
        .map((p: any) => ({ docId: p.docId, title: p.title }));
    parentPort!.postMessage({ type: 'prepared', skipped });
    const result = scan(problems, {
        titleThreshold: workerData.titleThreshold, maxPairs: workerData.maxPairs,
        onBatch: (pairs, checked, total) => parentPort!.postMessage({ type: 'batch', pairs, checked, total }),
    });
    parentPort!.postMessage({ type: 'complete', ...result });
} catch (error) { parentPort!.postMessage({ type: 'failure', message: (error as Error).message }); }
