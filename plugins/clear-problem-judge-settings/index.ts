/* eslint-disable no-await-in-loop */
import { randomUUID } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { isDeepStrictEqual } from 'node:util';
import { dump, load } from 'js-yaml';
import {
    Context, DocumentModel, ProblemDoc, ProblemModel, Schema, StorageModel, StorageService,
} from 'hydrooj';

const fields = ['user_extra_files', 'judge_extra_files', 'langs'] as const;
const configNames = new Set(['config.yaml', 'config.yml', 'Config.yaml', 'Config.yml']);
const projection = { domainId: 1, docId: 1, config: 1, data: 1, reference: 1 };

function parse(raw: ProblemDoc['config'] | undefined) {
    const value: unknown = typeof raw === 'string' ? load(raw) : raw;
    if (value == null) return {};
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error('评测配置必须是 YAML 映射');
    return value as Record<string, unknown>;
}

function withoutFields(config: Record<string, unknown>) {
    const remaining = { ...config };
    for (const field of fields) delete remaining[field];
    return remaining;
}

function clean(raw: ProblemDoc['config'] | undefined) {
    const before = parse(raw);
    const removed = fields.filter((field) => Object.hasOwn(before, field));
    const remaining = withoutFields(before);
    if (!removed.length) return { removed, remaining, after: raw };
    const after = typeof raw === 'string'
        ? dump(remaining, { lineWidth: -1 })
        : remaining as ProblemDoc['config'];
    if (!isDeepStrictEqual(parse(after), remaining)) throw new Error('清理后其余配置未通过一致性校验');
    return { removed, remaining, after };
}

function configFiles(problem: ProblemDoc) {
    return (problem.data || []).filter((file) => configNames.has(file.name));
}

async function readConfig(problem: ProblemDoc, name: string) {
    const path = `problem/${problem.domainId}/${problem.docId}/testdata/${name}`;
    // StorageModel.get updates lastUsage. Read the same object directly for a read-only preview.
    const file = await StorageModel.coll.findOne({ path, autoDelete: null });
    return (await buffer(await StorageService.default.get(file?.link || file?._id || path))).toString('utf8');
}

async function prepare(problem: ProblemDoc) {
    const stored = clean(problem.config);
    const files = [];
    for (const file of configFiles(problem)) {
        const raw = await readConfig(problem, file.name);
        files.push({ name: file.name, raw, ...clean(raw) });
    }
    const removed = fields.filter((field) => stored.removed.includes(field)
        || files.some((file) => file.removed.includes(field)));
    if (!removed.length) return null;

    // The native upload path mirrors the uploaded file into the problem document.
    const changedFiles = files.filter((file) => file.removed.length);
    for (const file of changedFiles) {
        if (problem.config != null && problem.config !== ''
            && !isDeepStrictEqual(file.remaining, stored.remaining)) {
            throw new Error(`${file.name} 与题目记录的其他评测设置不一致`);
        }
    }
    return { problem, stored, changedFiles, removed };
}

export function apply(ctx: Context) {
    let running = false;
    ctx.addScript(
        'clearProblemJudgeSettings',
        '全站清理用户额外文件、评测额外文件和语言限制。{} 预览，{"apply":true} 执行。',
        Schema.object({ apply: Schema.boolean().default(false) }),
        async ({ apply: write }, report) => {
            if (running) throw new Error('已有一次清理或预览正在运行');
            running = true;
            try {
                const plans: NonNullable<Awaited<ReturnType<typeof prepare>>>[] = [];
                const counts = { user_extra_files: 0, judge_extra_files: 0, langs: 0 };
                const failures: string[] = [];
                let scanned = 0;
                const problems = DocumentModel.coll.find(
                    { docType: DocumentModel.TYPE_PROBLEM, reference: null },
                    { projection },
                );
                for await (const problem of problems as AsyncIterable<ProblemDoc>) {
                    scanned++;
                    try {
                        const plan = await prepare(problem);
                        if (plan) {
                            plans.push(plan);
                            for (const field of plan.removed) counts[field]++;
                        }
                    } catch (error) {
                        failures.push(`${problem.domainId}/${problem.docId}：${error.message}`);
                    }
                    if (scanned % 500 === 0) report({ message: `已扫描 ${scanned} 道题目` });
                }
                report({ message: `扫描 ${scanned} 道原始题目，${plans.length} 道待清理，各项题数 ${JSON.stringify(counts)}` });
                if (failures.length) {
                    for (const failure of failures.slice(0, 20)) report({ message: failure });
                    throw new Error(`${failures.length} 道题目配置无法安全处理，本次未写入题目配置`);
                }
                if (!write || !plans.length) return true;

                const dir = join(homedir(), '.hydro', 'clear-problem-judge-settings-backups');
                await mkdir(dir, { recursive: true, mode: 0o700 });
                const backupPath = join(dir, `${randomUUID()}.jsonl`);
                const backup = await open(backupPath, 'wx', 0o600);
                let updated = 0;
                try {
                    report({ message: `原配置备份路径 ${backupPath}` });
                    for (const { problem, stored, changedFiles } of plans) {
                        const { _id, domainId, docId, config } = problem;
                        const current = await DocumentModel.coll.findOne({ _id }, { projection }) as ProblemDoc;
                        if (!current || current.reference || !isDeepStrictEqual(current.config, config)
                            || !isDeepStrictEqual(configFiles(current), configFiles(problem))) {
                            throw new Error(`${domainId}/${docId} 的配置已变化，请重新预览`);
                        }
                        for (const file of changedFiles) {
                            if (await readConfig(current, file.name) !== file.raw) {
                                throw new Error(`${domainId}/${docId} 的 ${file.name} 已变化，请重新预览`);
                            }
                        }
                        await backup.writeFile(`${JSON.stringify({
                            domainId, docId, config, files: changedFiles.map(({ name, raw }) => ({ name, raw })),
                        })}\n`);
                        await backup.sync();
                        for (const file of changedFiles) {
                            await ProblemModel.addTestdata(domainId, docId, file.name, Buffer.from(file.after as string));
                        }
                        if (!changedFiles.length) await ProblemModel.edit(domainId, docId, { config: stored.after });
                        updated++;
                        if (updated % 100 === 0) report({ message: `已清理 ${updated}/${plans.length} 道题目` });
                    }
                } catch (error) {
                    throw new Error(`已完成 ${updated} 道题目，后续写入已停止。备份 ${backupPath}。 ${error.message}`);
                } finally {
                    await backup.close();
                }
                report({ message: `已清理 ${updated} 道题目` });
                return true;
            } finally {
                running = false;
            }
        },
    );
}
