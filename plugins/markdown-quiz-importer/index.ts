/* eslint-disable no-await-in-loop */
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import {
    BadRequestError, Context, extractZip, FileTooLargeError, fs, Handler, param, PERM,
    ProblemModel, randomstring, Schema, Types, ValidationError, yaml, Zip,
} from 'hydrooj';
import {
    buildAnswerConfig, fullStem, MultiPolicy, parseQuizMarkdown, QuizAnswerConfig,
    QuizProblem, renderQuestion, resolveScores,
} from './parser';
import type { QuizQuestion } from './parser';

/** 自动附加到所有导入题目的标签 */
const AUTO_TAG = '客观题';

/** 导入方式 */
type ImportMode = 'auto' | 'split' | 'merge';

/** 压缩包内 Markdown 文件的允许命名 */
const ZIP_MD_NAMES = ['problem.md', 'problem.markdown'];

/** 题面中图片引用的匹配规则（Markdown 图片语法与 HTML <img>） */
const MARKDOWN_IMG_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
const HTML_IMG_RE = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;

/**
 * 将解析器抛出的 `key|param1|param2` 错误转换为面向用户的 BadRequestError。
 */
function wrapParseError(e: unknown): never {
    if (e instanceof Error && /^quiz\.import\.error\.[a-z]+\|/.test(e.message)) {
        const [key, ...params] = e.message.split('|');
        throw new BadRequestError(key, params);
    }
    throw e;
}

/** 生成 config.yaml 内容 */
function buildConfig(
    questions: QuizQuestion[], scores: number[],
    multiPolicy: MultiPolicy, ignoreCase: boolean,
): string {
    const answers: Record<string, QuizAnswerConfig> = {};
    for (let i = 0; i < questions.length; i++) {
        answers[i + 1] = buildAnswerConfig(questions[i], scores[i], multiPolicy, ignoreCase);
    }
    return yaml.dump({ type: 'objective', answers });
}

/** 递归收集目录下所有文件：相对路径（正斜杠）→ 绝对路径 */
async function collectAssets(dir: string, base: string, out: Map<string, string>) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await collectAssets(full, base, out);
        else out.set(path.relative(base, full).split(path.sep).join('/'), full);
    }
}

/** 规范化题面中的图片引用路径：去掉 ./ 与前导 / */
function normalizeSrc(src: string): string {
    return src.trim().replace(/^\.?\//, '');
}

/** 在 assets 中解析图片引用；支持 URL 编码形式 */
function resolveAsset(src: string, assets: Map<string, string>): string | null {
    const candidates = new Set<string>();
    const raw = normalizeSrc(src);
    candidates.add(raw);
    candidates.add(raw.split('?')[0]);
    try {
        const decoded = decodeURIComponent(raw.split('?')[0]);
        candidates.add(decoded);
    } catch { /* 忽略解码失败 */ }
    for (const c of candidates) {
        const abs = assets.get(c);
        if (abs) return abs;
    }
    return null;
}

/** 附加文件名：去路径、去查询串、URL 解码、清洗非法字符 */
function sanitizeName(src: string): string {
    let name: string;
    try {
        name = decodeURIComponent(src.split('?')[0]).split('/').pop() || 'image';
    } catch {
        name = src.split('?')[0].split('/').pop() || 'image';
    }
    return name.replace(/[^\w.-]/g, '_') || 'image';
}

/** 生成不冲突的附加文件名 */
function uniqueName(name: string, used: Set<string>): string {
    if (!used.has(name)) {
        used.add(name);
        return name;
    }
    let n = `${randomstring(6)}_${name}`;
    while (used.has(n)) n = `${randomstring(6)}_${name}`;
    used.add(n);
    return n;
}

/** 待创建的 Hydro 题目 */
interface ImportTask {
    title: string;
    /** 自定义题目编号（拆分模式 + 前缀时使用） */
    pid?: string;
    content: string;
    config: string;
}

/** 根据解析结果按导入方式展开为待创建的题目任务 */
function buildTasks(
    problems: QuizProblem[], mode: ImportMode,
    defaultScore: number, multiPolicy: MultiPolicy, ignoreCase: boolean,
    showScores: boolean, showExplanation: boolean, fileName: string,
): ImportTask[] {
    const tasks: ImportTask[] = [];
    if (mode === 'merge') {
        // 全部小题合并为一个题目
        const all = problems.flatMap((p) => p.questions);
        const scores = resolveScores(all, mode, defaultScore);
        const parts = [
            ...problems.map((p) => p.intro).filter(Boolean),
            // 小题标题中的题目描述合并进题干（否则合并后描述会丢失）
            ...all.map((q, i) => renderQuestion({ ...q, stem: fullStem(q) }, i + 1, {
                showExplanation,
                number: i + 1,
                scoreNote: showScores ? String(scores[i]) : undefined,
            })),
        ];
        tasks.push({
            title: fileName || 'Markdown Quiz',
            content: parts.join('\n\n'),
            config: buildConfig(all, scores, multiPolicy, ignoreCase),
        });
    } else if (mode === 'split') {
        // 所有小题（含 ## 小题）各自独立成题
        for (const p of problems) {
            for (let j = 0; j < p.questions.length; j++) {
                const q = p.questions[j];
                const scores = resolveScores([q], mode, defaultScore);
                // 大题的共享引言附到第一道小题
                const stem = (j === 0 && p.intro) ? `${p.intro}\n\n${q.stem}` : q.stem;
                tasks.push({
                    // 小题标题中的序号（1、2、3…）保留在题目标题中
                    title: q.number !== undefined ? `${q.number}. ${q.title}` : q.title,
                    content: renderQuestion({ ...q, stem }, 1, {
                        showExplanation,
                        scoreNote: showScores && q.score !== undefined ? String(scores[0]) : undefined,
                    }),
                    config: buildConfig([{ ...q, stem }], scores, multiPolicy, ignoreCase),
                });
            }
        }
    } else {
        // auto（默认）：1 道小题 → 独立题目；多道 ## 小题 → 合并为一个多小题题目
        for (const p of problems) {
            const merged = p.questions.length > 1;
            const scores = resolveScores(p.questions, merged ? 'merge' : 'split', defaultScore);
            const parts: string[] = [];
            if (merged && p.intro) parts.push(p.intro);
            p.questions.forEach((q, i) => {
                parts.push(renderQuestion({ ...q, stem: merged ? fullStem(q) : q.stem }, i + 1, {
                    showExplanation,
                    // 多小题题目：小题前标序号（标题中的序号优先，缺省按 1、2、3… 补齐）
                    number: merged ? (q.number ?? i + 1) : undefined,
                    // 多小题题目显示每题分值；独立题仅在显式给分时标注
                    scoreNote: showScores && (merged || q.score !== undefined)
                        ? String(scores[i])
                        : undefined,
                }));
            });
            // 独立题：标题中的序号（1、2、3…）保留在题目标题中
            const solo = p.questions[0];
            tasks.push({
                title: merged
                    ? p.title
                    : (solo.number !== undefined ? `${solo.number}. ${solo.title}` : p.title),
                content: parts.join('\n\n'),
                config: buildConfig(p.questions, scores, multiPolicy, ignoreCase),
            });
        }
    }
    return tasks;
}

class MarkdownQuizImportHandler extends Handler {
    async get() {
        this.response.template = 'problem_import_quiz.html';
    }

    @param('mode', Types.String, true)
    @param('defaultScore', Types.Float, true)
    @param('multiPolicy', Types.String, true)
    @param('fillMatch', Types.String, true)
    @param('showScores', Types.Boolean, true)
    @param('showExplanation', Types.Boolean, true)
    @param('tags', Types.String, true)
    @param('pidPrefix', Types.String, true)
    @param('hidden', Types.Boolean, true)
    async post(
        domainId: string,
        mode: ImportMode = 'auto',
        defaultScore: number = 0,
        multiPolicy: MultiPolicy = 'partial',
        fillMatch: string = 'exact',
        showScores: boolean = true,
        showExplanation: boolean = false,
        tags: string = '',
        pidPrefix: string = '',
        hidden: boolean = false,
    ) {
        const file = this.request.files?.file;
        if (!file) throw new ValidationError('file');
        if (file.size > runtimeConfig.limit) throw new FileTooLargeError('file');
        if (!['auto', 'split', 'merge'].includes(mode)) throw new ValidationError('mode');
        if (multiPolicy !== 'partial' && multiPolicy !== 'strict') throw new ValidationError('multiPolicy');
        if (fillMatch !== 'exact' && fillMatch !== 'ignorecase') throw new ValidationError('fillMatch');
        if (pidPrefix && !/^[a-zA-Z0-9_-]+$/.test(pidPrefix)) throw new ValidationError('pidPrefix');
        if (defaultScore < 0) throw new ValidationError('defaultScore');
        const ignoreCase = fillMatch === 'ignorecase';

        // 读取 Markdown 文本；zip 需解压并收集 assets 图片
        const isZip = /\.zip$/i.test(file.originalFilename || '');
        const fileName = path.basename(file.originalFilename || '', path.extname(file.originalFilename || ''));
        let mdText = '';
        const assets: Map<string, string> = new Map();
        let tmpdir: string | null = null;
        try {
            if (isZip) {
                tmpdir = path.join(os.tmpdir(), 'hydro', 'quiz-importer', randomstring(16));
                const zip = new Zip.ZipReader(Readable.toWeb(fs.createReadStream(file.filepath)));
                await extractZip(zip, tmpdir, {
                    strip: true,
                    parseError: (e) => new ValidationError('zip', null, e.message),
                });
                const mdPath = ZIP_MD_NAMES
                    .map((n) => path.join(tmpdir, n))
                    .find((p) => fs.existsSync(p));
                if (!mdPath) throw new BadRequestError('quiz.import.error.nozipmd');
                mdText = await fs.readFile(mdPath, 'utf-8');
                const assetsDir = path.join(tmpdir, 'assets');
                if (fs.existsSync(assetsDir)) await collectAssets(assetsDir, tmpdir, assets);
            } else {
                mdText = await fs.readFile(file.filepath, 'utf-8');
            }

            let problems: QuizProblem[];
            try {
                problems = parseQuizMarkdown(mdText);
            } catch (e) {
                wrapParseError(e);
            }
            if (!problems.length) throw new BadRequestError('quiz.import.error.noquestion');
            // 自动附加“客观题”标签（与用户标签去重）
            const tagList = [...new Set([
                AUTO_TAG,
                ...tags.split(/[,，]/).map((t) => t.trim()).filter((i) => i),
            ])];
            const meta = { hidden };

            const tasks = buildTasks(
                problems, mode, defaultScore, multiPolicy, ignoreCase,
                showScores, showExplanation, fileName,
            );

            // 拆分模式：按前缀生成题目编号并检查冲突
            if (mode === 'split' && pidPrefix) {
                for (let i = 1; i <= tasks.length; i++) {
                    const target = `${pidPrefix}-${i}`;
                    if (await ProblemModel.get(domainId, target)) {
                        throw new BadRequestError('quiz.import.error.pidexists', [target]);
                    }
                    tasks[i - 1].pid = target;
                }
            }

            for (const task of tasks) {
                const docId = await ProblemModel.add(
                    domainId, task.pid || '', task.title, task.content, this.user._id, tagList, meta,
                );
                await ProblemModel.addTestdata(
                    domainId, docId, 'config.yaml', Buffer.from(task.config),
                );
                // 上传题面中引用的图片为附加文件，并把引用改写为 file://（Hydro 原生渲染）
                if (assets.size) {
                    const used = new Set<string>();
                    const uploads: Promise<any>[] = [];
                    let content = task.content;
                    for (const m of content.matchAll(MARKDOWN_IMG_RE)) {
                        const abs = resolveAsset(m[1], assets);
                        if (!abs) continue;
                        const name = uniqueName(sanitizeName(m[1]), used);
                        uploads.push(ProblemModel.addAdditionalFile(domainId, docId, name, abs));
                        content = content.split(m[0]).join(m[0].replace(m[1], `file://${name}`));
                    }
                    content = content.replace(HTML_IMG_RE, (full, src) => {
                        const abs = resolveAsset(src, assets);
                        if (!abs) return full;
                        const name = uniqueName(sanitizeName(src), used);
                        uploads.push(ProblemModel.addAdditionalFile(domainId, docId, name, abs));
                        return full.replace(src, `file://${name}`);
                    });
                    if (uploads.length) {
                        await Promise.all(uploads);
                        await ProblemModel.edit(domainId, docId, { content });
                    }
                }
            }
        } finally {
            if (tmpdir) await fs.remove(tmpdir);
        }
        this.response.redirect = this.url('problem_main');
    }
}

export const Config = Schema.object({
    limit: Schema.number().role('limit').default(16 * 1024 * 1024).min(1)
        .description('Maximum file size for Markdown quiz import'),
}).description('Markdown Quiz Importer');

let runtimeConfig: { limit: number } = { limit: 16 * 1024 * 1024 };

export async function apply(ctx: Context, config: { limit: number }) {
    runtimeConfig = { ...runtimeConfig, ...config };
    ctx.Route('problem_import_quiz', '/problem/import/quiz', MarkdownQuizImportHandler, PERM.PERM_CREATE_PROBLEM);
    ctx.injectUI('ProblemAdd', 'problem_import_quiz', { icon: 'copy', text: 'From Markdown Quiz File' });
    ctx.i18n.load('zh', {
        'From Markdown Quiz File': '从 Markdown 文件导入',
        'quiz.import.title': '从 Markdown 文件批量导入选择题 / 判断题 / 填空题',
        'quiz.import.mode': '导入方式',
        'quiz.import.mode.auto': '智能分组：# 为题目、## 为小题，独立题与多小题大题可混排（推荐）',
        'quiz.import.mode.split': '每题一个题目（所有小题各自独立成题）',
        'quiz.import.mode.merge': '合并为一个题目（全部小题合入一个题）',
        'quiz.import.mode.help': '以标题层级区分：# 表示一个题目（大题），## 表示该题目下的小题；一个 # 下只有一道小题时作为独立题目导入，含多道 ## 小题时合并为一个题目。',
        'quiz.import.defaultScore': '每题默认分值',
        'quiz.import.defaultScore.help': '留空：每题默认 100 分（合并模式且全部小题均未给分时，均分总分 100）。文件内可用独立“分值：N”行或小题标题中的“（N分）”逐题指定分数；各题分数独立设置、求和即可，总分不强制为 100。',
        'quiz.import.multiPolicy': '多选题得分策略',
        'quiz.import.multiPolicy.partial': '半对半分（默认）：全对满分；漏选得一半分（向下取整）；错选 0 分',
        'quiz.import.multiPolicy.strict': '严格判分：全对满分；漏选、错选均 0 分',
        'quiz.import.multiPolicy.help': '多选题依据答案字母集合判分：与标准答案完全一致得满分；漏选（只选了部分正确选项）按策略给分；只要选了任何错误选项即 0 分。',
        'quiz.import.fillMatch': '填空题匹配方式',
        'quiz.import.fillMatch.exact': '精确匹配（默认）：忽略首尾空格，区分大小写',
        'quiz.import.fillMatch.ignorecase': '忽略大小写（英文答案 ≤7 个字母时任意大小写均可）',
        'quiz.import.fillMatch.help': '填空题按文本精确判分；多个可接受答案用 | 或 / 分隔，任一个匹配即得满分。',
        'quiz.import.showScores': '在题干中显示每题分值',
        'quiz.import.showScores.help': '分值（N 分）单独显示在题干前。独立题有显式分值时显示；多小题题目同时显示小题序号。',
        'quiz.import.showExplanation': '在题目中显示解析',
        'quiz.import.showExplanation.help': '开启后解析将显示在题干中（会泄露答案，仅用于练习场景）。',
        'quiz.import.tags': '标签',
        'quiz.import.tags.help': '以逗号分隔，如：期中考试。导入时会自动附加标签“客观题”。',
        'quiz.import.pidPrefix': '题目编号前缀',
        'quiz.import.pidPrefix.help': '仅拆分模式生效。填写后题目编号为 “前缀-序号”，如 exam-1。',
        'quiz.import.hidden': '导入为隐藏题目',
        'quiz.import.upload': '上传 Markdown 或 ZIP 文件（.md；.zip 内需包含 problem.md 与 assets/ 图片文件夹）',
        'quiz.import.whatis': '这是什么？',
        'quiz.import.whatis.desc': '通过本功能，你可以将按约定格式编写的选择题 / 判断题 / 填空题 Markdown 文件批量导入为 Hydro 题目（客观题类型），并自动附加“客观题”标签。学生可直接在题目页作答并自动判分；合并模式可将多道不同题型的小题放进同一个题目（默认总分 100 分均分，也可逐题指定分数、总分不强制为 100）。',
        'quiz.import.format': '文件格式要求',
        'quiz.import.format.desc': '每道题以 # 标题开始；标题后为题干；选项使用带字母前缀的列表；答案、分值、解析、题型各占一行。同一个题目含多道小题时，小题以 ## 标题书写，并在标题前标上序号（1、2、3…）、用括号（N分）标注每题分数。题型自动识别：有选项为选择题（答案含多个字母为多选），无选项时答案能识别为 正确/错误 等为判断题，否则为填空题；也可用 “题型：单选/多选/判断/填空” 显式指定。',
        'quiz.import.format.example': '格式示例',
        'quiz.import.error.noanswer': '第 {0} 题缺少答案，请在题目中写上 “答案：X”。',
        'quiz.import.error.badanswer': '第 {0} 题的答案 “{1}” 无法识别，请填写字母或答案文本。',
        'quiz.import.error.outofrange': '第 {0} 题的答案字母 {1} 超出选项范围（共 {2} 个选项）。',
        'quiz.import.error.badtf': '第 {0} 题的判断题答案 “{1}” 无法识别，请填写 正确/错误/对/错/T/F/√/×。',
        'quiz.import.error.badtype': '第 {0} 题的题型 “{1}” 无法识别，请填写 单选/多选/判断/填空。',
        'quiz.import.error.singleselect': '第 {0} 题标注为单选，但答案包含多个字母 “{1}”，请改为多选或修正答案。',
        'quiz.import.error.nooptions': '第 {0} 题的题型为选择题，但未找到选项，请使用 “- A. 选项” 的格式书写选项。',
        'quiz.import.error.unexpectedoptions': '第 {0} 题的题型为判断或填空，但该题写有选项，请删除选项或调整题型。',
        'quiz.import.error.optionorder': '第 {0} 题的选项字母顺序错误：期望 {2}，实际为 {1}。选项字母必须按 A、B、C… 顺序书写。',
        'quiz.import.error.noquestion': '未在文件中找到任何有效题目，请检查文件格式。',
        'quiz.import.error.pidexists': '题目编号 {0} 已存在，请更换前缀或删除已有题目。',
        'quiz.import.error.nozipmd': '压缩包中未找到 problem.md，请确保压缩包根目录包含一个名为 problem.md 的 Markdown 文件（图片放在 assets/ 文件夹）。',
    });
    ctx.i18n.load('en', {
        'From Markdown Quiz File': 'Import from Markdown File',
        'quiz.import.title': 'Batch import multiple-choice / true-false / fill-in-blank questions from Markdown',
        'quiz.import.mode': 'Import mode',
        'quiz.import.mode.auto': 'Smart grouping: "#" is a problem, "##" is a sub-question; standalone questions and multi-question problems can mix (recommended)',
        'quiz.import.mode.split': 'One problem per question (every sub-question becomes its own problem)',
        'quiz.import.mode.merge': 'Merge into one problem (all questions in a single problem)',
        'quiz.import.mode.help': 'Heading levels decide grouping: "#" starts a problem, "##" starts a sub-question of the current problem. A problem with a single question is imported as a standalone problem; a problem containing "##" sub-questions is imported as one multi-question problem.',
        'quiz.import.defaultScore': 'Default score per question',
        'quiz.import.defaultScore.help': 'Leave empty: 100 per question by default (in merge mode with no explicit scores at all, the total is 100, divided evenly). Use a "Score: N" line or "（N points）" in the question heading to set scores individually; scores are independent, the total is their sum and does not have to be 100.',
        'quiz.import.multiPolicy': 'Multi-choice scoring policy',
        'quiz.import.multiPolicy.partial': 'Partial credit (default): full score for exact match; half score (floored) for selecting a subset of correct options; 0 for any wrong option',
        'quiz.import.multiPolicy.strict': 'Strict: full score for exact match; 0 for missing or wrong options',
        'quiz.import.multiPolicy.help': 'Multi-choice questions are scored on the letter set: exactly the correct set means full score; a non-empty subset of correct options follows the policy; selecting any wrong option means 0.',
        'quiz.import.fillMatch': 'Fill-in-blank matching',
        'quiz.import.fillMatch.exact': 'Exact match (default): trimmed, case-sensitive',
        'quiz.import.fillMatch.ignorecase': 'Ignore case (any case accepted for English answers up to 7 letters)',
        'quiz.import.fillMatch.help': 'Fill-in answers are matched as text; separate multiple acceptable answers with | or /, any match gets full score.',
        'quiz.import.showScores': 'Show per-question score in the statement',
        'quiz.import.showScores.help': 'The score is shown on its own line before the stem. Standalone questions display an explicit score; grouped questions also display their number.',
        'quiz.import.showExplanation': 'Show explanation in problem',
        'quiz.import.showExplanation.help': 'When enabled, the explanation is displayed in the statement (this reveals the answer; for practice only).',
        'quiz.import.tags': 'Tags',
        'quiz.import.tags.help': 'Comma separated, e.g. midterm. The tag "客观题" is always added automatically.',
        'quiz.import.pidPrefix': 'Problem ID prefix',
        'quiz.import.pidPrefix.help': 'Split mode only. Problems will be numbered "prefix-index", e.g. exam-1.',
        'quiz.import.hidden': 'Import as hidden problems',
        'quiz.import.upload': 'Upload a Markdown or ZIP file (.md; a ZIP must contain problem.md plus an assets/ folder for images)',
        'quiz.import.whatis': 'What is this?',
        'quiz.import.whatis.desc': 'With this feature you can batch import multiple-choice / true-false / fill-in-blank questions written in the agreed Markdown format as objective problems, automatically tagged "客观题". Students can answer directly on the problem page with automatic judging; merge mode packs multiple questions of mixed types into one problem (default total 100 points divided evenly; you can also give each question its own score, the total does not have to be 100).',
        'quiz.import.format': 'File format requirements',
        'quiz.import.format.desc': 'Each question starts with a # heading; the stem follows; options are written as letter-prefixed list items; answer, score, explanation and type each occupy one line. When one problem contains multiple sub-questions, write them as ## headings, prefix each with a number (1, 2, 3…) and put its score in parentheses "（N points）" in the heading. Type is auto-detected: options mean a choice question (multiple letters in the answer mean multiple-choice); without options, an answer recognized as 正确/错误 etc. means a true-false question, otherwise it is a fill-in-blank question. You can also force the type with a "Type: single/multi/truefalse/fill" line.',
        'quiz.import.format.example': 'Format example',
        'quiz.import.error.noanswer': 'Question {0} is missing an answer. Please add an "Answer:" line.',
        'quiz.import.error.badanswer': 'The answer "{1}" of question {0} is invalid, please use letters or answer text.',
        'quiz.import.error.outofrange': 'The answer letter {1} of question {0} is out of range (only {2} options).',
        'quiz.import.error.badtf': 'The true-false answer "{1}" of question {0} is invalid, please use 正确/错误/对/错/T/F/√/×.',
        'quiz.import.error.badtype': 'The type "{1}" of question {0} is invalid, please use single/multi/truefalse/fill.',
        'quiz.import.error.singleselect': 'Question {0} is declared as single-choice but the answer contains multiple letters "{1}". Please use multi-choice or fix the answer.',
        'quiz.import.error.nooptions': 'Question {0} is declared as a choice question but has no options. Please write options as letter-prefixed list items.',
        'quiz.import.error.unexpectedoptions': 'Question {0} is declared as true-false or fill-in-blank but has options. Please remove the options or change the type.',
        'quiz.import.error.optionorder': 'Question {0} has invalid option letters: expected {2}, got {1}. Options must be written in A, B, C… order.',
        'quiz.import.error.noquestion': 'No valid question found in the file. Please check the format.',
        'quiz.import.error.pidexists': 'Problem ID {0} already exists. Please change the prefix or remove the existing problem.',
        'quiz.import.error.nozipmd': 'No problem.md found in the zip archive. Please make sure the archive root contains a Markdown file named problem.md (images go into the assets/ folder).',
    });
}
