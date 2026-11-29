/**
 * Markdown 选择题 / 判断题 / 填空题解析器（纯函数模块，无任何外部依赖）。
 *
 * 本模块不依赖 hydrooj，可独立运行与单元测试（Node.js >= 23.6 可直接运行 .ts）。
 */

/** 题型：单选 / 多选 / 判断 / 填空 */
export type QuizType = 'select' | 'multiselect' | 'truefalse' | 'fill';

export interface QuizQuestion {
    /** 题型 */
    type: QuizType;
    /** 题目标题（Markdown 标题文本，可能为空） */
    title: string;
    /** 题干（已剔除答案/解析/分值行与选项） */
    stem: string;
    /** 选项文本（已去除字母前缀），仅选择题有 */
    choices: string[];
    /**
     * 标准答案（归一化后）：
     * 单选为 'A'..'Z'；多选为排序后的字母串如 'AB'；
     * 判断题为选项位置字母 'A'(正确) 或 'B'(错误)；
     * 填空为首个可接受答案文本。
     */
    answer: string;
    /** 填空题的其它可接受答案（不含首个），未指定则为 undefined */
    accepts?: string[];
    /** 解析（多行，用于生成题解） */
    explanation: string[];
    /** 分值（未在文件中指定则为 undefined） */
    score?: number;
    /** 小题序号（标题前缀中的 1、2、3…，未指定则为 undefined） */
    number?: number;
    /** 题号（从 1 开始，用于错误提示） */
    index: number;
}

/** 判断题答案归一化表（键已小写并去除尾部标点） */
const TRUEFALSE_MAP: Record<string, 'A' | 'B'> = {
    正确: 'A', 对: 'A', 是: 'A', '√': 'A', '✓': 'A',
    t: 'A', y: 'A', true: 'A', yes: 'A',
    错误: 'B', 错: 'B', 否: 'B', '×': 'B', '✗': 'B',
    f: 'B', n: 'B', false: 'B', no: 'B',
};

/** 显式题型归一化表（键已小写） */
const TYPE_MAP: Record<string, QuizType> = {
    单选: 'select', single: 'select',
    多选: 'multiselect', multiple: 'multiselect', multi: 'multiselect',
    判断: 'truefalse', 判断题: 'truefalse', truefalse: 'truefalse', 'true-false': 'truefalse',
    填空: 'fill', 填空题: 'fill', fill: 'fill', 'fill-in': 'fill',
};

const HEADING_RE = /^#{1,6}\s+(.*)$/;
/** 围栏行：行首（可含前导空白）3 个以上连续 ` 或 ~（可带语言标识，如 ```cpp） */
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
/**
 * “疑似真实题目”的标题行（用于围栏错配修复）：
 * - `##` 及以上标题（小题/题目）；
 * - `#` 一级标题但含全角括号或问号（更像题目而非章节名，如 `# 第 6 题：…（ ）`）。
 * 代码块中的 `#include`、`#define` 等行（# 后无空格）不属于标题，不会误判。
 */
const Q_HEADING_RE = /^#{2,6}\s+/;
const H1_QUESTION_RE = /^#\s+.*[（？?]/;
/** 选项行：`- A. xxx` / `- A、xxx` / `- A) xxx` / `- （A）xxx` */
const CHOICE_RE = /^\s*[-*+]\s*(?:[（(]\s*)?([A-Za-z])\s*[.、)）．]\s*(.*)$/;
const ANSWER_RE = /^\s*(?:>\s*)?(?:[-*+]\s+)?[*_]*\s*(?:答案|Answer)\s*[*_]*\s*[:：]\s*(.+?)\s*$/i;
const EXPLANATION_RE = /^\s*(?:>\s*)?(?:[-*+]\s+)?[*_]*\s*(?:解析|Explanation)\s*[*_]*\s*[:：]\s*(.+?)\s*$/i;
const SCORE_RE = /^\s*(?:>\s*)?(?:[-*+]\s+)?[*_]*\s*(?:分值|分数|Score)\s*[*_]*\s*[:：]\s*(\d+(?:\.\d+)?)\s*$/i;
const TYPE_RE = /^\s*(?:>\s*)?(?:[-*+]\s+)?[*_]*\s*(?:题型|Type)\s*[*_]*\s*[:：]\s*(.+?)\s*$/i;
/** 标题前缀：序号（1. / 1、 / （1） / 1））+ 可选分数（（N分）），如 “1.（2分）”、“（1）（3分）” */
const SUB_PREFIX_RE = /^\s*(?:[（(]\s*)?(\d+)\s*[）)、.．](?!\d)\s*(?:[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)])?\s*/;
/** 标题开头的分数（无序号时），如 “（2分）” */
const LEADING_SCORE_RE = /^\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]\s*/;
/** 标题末尾的分数，如 “…（2分）” */
const TRAILING_SCORE_RE = /\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]\s*$/;

/**
 * 解析标题中的序号与分数（用于小题标题如 “1.（2分）内容”、“（1）内容（2分）”）：
 * - 序号：标题开头的 “1.” / “1、” / “（1）” / “1）” 等（仅识别带分隔符的数字前缀，避免误伤 “1.5” 等）。
 * - 分数：序号后的 “（N分）”、标题开头的 “（N分）” 或标题末尾的 “…（N分）”。
 * 返回去除序号与分数后的标题文本；序号、分数不存在时为 undefined。
 */
function parseTitleMeta(raw: string): { number?: number; score?: number; text: string } {
    let text = raw.trim();
    let number: number | undefined;
    let score: number | undefined;
    const m = text.match(SUB_PREFIX_RE);
    if (m) {
        number = parseInt(m[1], 10);
        if (m[2] !== undefined) score = parseFloat(m[2]);
        text = text.slice(m[0].length);
    }
    if (score === undefined) {
        const lm = text.match(LEADING_SCORE_RE);
        if (lm) {
            score = parseFloat(lm[1]);
            text = text.slice(lm[0].length);
        }
    }
    if (score === undefined) {
        const tm = text.match(TRAILING_SCORE_RE);
        if (tm) {
            score = parseFloat(tm[1]);
            text = text.slice(0, tm.index);
        }
    }
    return { number, score, text: text.trim() };
}

/**
 * 题目（Hydro 题目）结构。
 * - 无小题标题（##）时：题目本身是一道题（questions.length === 1，intro 为空）。
 * - 有小题标题（##）时：题目是"大题"，questions 为其下的小题，intro 为共享引言（不判分）。
 */
export interface QuizProblem {
    /** 题目标题（一级标题文本；无一级标题时为小题标题或“第 N 题”） */
    title: string;
    /** 一级标题下的引言（有小题标题时作为共享材料，不判分） */
    intro: string;
    /** 小题列表（至少 1 个） */
    questions: QuizQuestion[];
    /** 在文件中的序号（从 1 开始） */
    index: number;
}

interface RawBlock {
    title: string;
    lines: string[];
    children: RawBlock[];
}

/**
 * 逐行标记代码块围栏（CommonMark 语义 + 面向导入的容错修复）：
 * - 起始围栏：行首 3 个以上连续 ` 或 ~（可带语言标识，如 ```cpp）。
 * - 结束围栏：与起始**同字符**且**长度 ≥ 起始**的连续符号。
 *   → ```` ``` ````（4 个反引号）包裹含 ``` 的代码不会被误关闭；代码内部的围栏样式行也不会误开关。
 * - 容错 1（未闭合）：围栏未闭合到末尾时，把其后的内容恢复为普通文本。
 * - 容错 2（错配修复）：若某个“代码块”内部出现了**疑似题目**的标题行（`## ` 及以上，
 *   或 `# ` 且含括号/问号），说明围栏配对已错位（例如漏写一个闭合 ``` 使后面所有围栏整体错位），
 *   把该段恢复为普通文本，避免从该处往后所有题目（标题、答案）被吞进代码块。
 *   正常代码块不受影响：C++ 的 `#include`、`#define` 等行不含空格，不是标题；普通的 `# 注释` 行（如
 *   `# 这不是标题`）也不是 `##` 级标题、不含括号问号，不会被误判。
 * 返回与 lines 等长的布尔数组：true 表示该行位于代码块内部（围栏标记行本身为 false）。
 */
function markFenced(lines: string[]): boolean[] {
    const fenced = new Array<boolean>(lines.length).fill(false);
    let fenceChar = '';
    let fenceLen = 0;
    let openAt = -1;
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(FENCE_RE);
        if (!fenceChar) {
            // 未在代码块内：遇到围栏行即开启（可带语言标识）
            if (m) {
                fenceChar = m[1][0];
                fenceLen = m[1].length;
                openAt = i;
            }
            fenced[i] = false;
        } else if (m && m[1][0] === fenceChar && m[1].length >= fenceLen) {
            // 在代码块内：同字符且长度 ≥ 起始围栏的行才关闭
            fenceChar = '';
            fenceLen = 0;
            openAt = -1;
            fenced[i] = false;
        } else {
            fenced[i] = true;
        }
    }
    // 容错 1：围栏未闭合到文件末尾 → 从开启处之后恢复为普通文本
    if (fenceChar && openAt >= 0) {
        for (let i = openAt + 1; i < lines.length; i++) fenced[i] = false;
    }
    // 容错 2：围栏错配修复——代码块内出现“疑似题目”的标题行说明配对已错位，恢复为普通文本
    for (let i = 0; i < lines.length;) {
        if (!fenced[i]) {
            i++;
            continue;
        }
        let j = i;
        while (j < lines.length && fenced[j]) j++;
        if (lines.slice(i, j).some((l) => Q_HEADING_RE.test(l) || H1_QUESTION_RE.test(l))) {
            for (let k = i; k < j; k++) fenced[k] = false;
        }
        i = j;
    }
    return fenced;
}

/**
 * 将原始 Markdown 文本解析为题目列表（含分组）。
 *
 * 标题层级决定分组：
 * - 文件中存在一级标题（#）时：`#` 表示一个题目（大题），`##` 及以上表示该题目下的小题；
 *   一个 `#` 下只有一道小题 → 独立题目；含多道 `##` 小题 → 合并为一个多小题题目。
 * - 文件中没有一级标题时：每个标题（任意级别）都是一道独立题目（旧行为）。
 * - 完全没有标题时：整个文件视为一道题。
 * 代码块（``` / ~~~ 围栏）内的内容不会被当作标题、选项或答案。
 * 解析失败时抛出带 i18n key 的错误（由 index.ts 包装后展示）。
 */
export function parseQuizMarkdown(raw: string): QuizProblem[] {
    const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = text.split('\n');

    // 标记每一行是否位于代码块围栏内
    const fenced = markFenced(lines);

    // 是否存在一级标题（决定是否启用 # 分组语义）
    const hasH1 = lines.some((l, i) => !fenced[i] && /^#\s+/.test(l));

    // 按标题层级构建树：# 为题目，## 及以上为该题目下的小题
    const roots: RawBlock[] = [];
    let current: RawBlock | null = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!fenced[i]) {
            const m = line.match(HEADING_RE);
            if (m) {
                const level = line.match(/^#+/)?.[0].length || 1;
                if (hasH1 && level >= 2 && current) {
                    // 小题：挂到当前题目（大题）下
                    current.children.push({ title: m[1].trim(), lines: [], children: [] });
                } else {
                    current = { title: m[1].trim(), lines: [], children: [] };
                    roots.push(current);
                }
                continue;
            }
        }
        if (current) {
            // 非标题行归属：当前小题（若存在）或当前题目（引言）
            const leaf = current.children.length
                ? current.children[current.children.length - 1]
                : current;
            leaf.lines.push(line);
        }
    }
    // 没有标题：整个文件视为一道题
    if (!roots.length) roots.push({ title: '', lines, children: [] });

    const problems: QuizProblem[] = [];
    for (let i = 0; i < roots.length; i++) {
        const p = buildProblem(roots[i], i + 1);
        if (p) problems.push(p);
    }
    return problems;
}

function buildProblem(block: RawBlock, index: number): QuizProblem | null {
    if (!block.children.length) {
        // 无小题：题目本身是一道题
        const q = parseQuizBlock({ title: block.title, lines: block.lines }, index);
        if (!q) return null;
        return { title: q.title, intro: '', questions: [q], index };
    }
    // 有小题：逐题解析，标题下的正文作为共享引言
    const questions: QuizQuestion[] = [];
    for (let i = 0; i < block.children.length; i++) {
        const q = parseQuizBlock({ title: block.children[i].title, lines: block.children[i].lines }, i + 1);
        if (q) questions.push(q);
    }
    if (!questions.length) return null;
    return {
        title: block.title || `第${index}题`,
        intro: block.lines.join('\n').trim(),
        questions,
        index,
    };
}

function parseQuizBlock(block: { title: string; lines: string[] }, index: number): QuizQuestion | null {
    // 解析标题中的序号与分数（如 “1.（2分）内容”）
    const meta = parseTitleMeta(block.title);
    let answerRaw: string | null = null;
    let typeRaw: string | null = null;
    let score: number | undefined;
    let explanation: string[] = [];
    let inExplanation = false;
    const body: string[] = [];

    // 代码块围栏（CommonMark 语义，含未闭合容错）：围栏内内容原样保留，不参与答案/分值/题型识别
    const fenced = markFenced(block.lines);
    for (let i = 0; i < block.lines.length; i++) {
        const line = block.lines[i];
        if (fenced[i]) {
            body.push(line);
            continue;
        }
        if (ANSWER_RE.test(line)) {
            answerRaw = line.replace(ANSWER_RE, '$1').trim();
            inExplanation = false;
            continue;
        }
        const tm = line.match(TYPE_RE);
        if (tm) {
            typeRaw = tm[1].trim();
            inExplanation = false;
            continue;
        }
        const sm = line.match(SCORE_RE);
        if (sm) {
            score = parseFloat(sm[1]);
            inExplanation = false;
            continue;
        }
        if (EXPLANATION_RE.test(line)) {
            explanation.push(line.replace(EXPLANATION_RE, '$1').trim());
            inExplanation = true;
            continue;
        }
        // 解析的续行（引用块内多行）
        if (inExplanation && /^\s*>\s*/.test(line) && !ANSWER_RE.test(line)) {
            explanation.push(line.replace(/^\s*>\s*/, '').trim());
            continue;
        }
        inExplanation = false;
        body.push(line);
    }

    // 提取选项（带字母前缀的列表项）
    const choices: string[] = [];
    for (const line of body) {
        const cm = line.match(CHOICE_RE);
        if (cm) {
            const letter = cm[1].toUpperCase();
            const expected = String.fromCharCode(65 + choices.length);
            if (letter !== expected) {
                throw new Error(`quiz.import.error.optionorder|${index}|${letter}|${expected}`);
            }
            choices.push(cm[2].trim());
        }
    }

    // 题干 = 去除选项行后的正文；若题干写在标题中（常见于判断题），则以标题作为题干
    const bodyStem = body.filter((l) => !CHOICE_RE.test(l)).join('\n').trim();
    // 标题去掉序号与分数后的正文；小题的序号在渲染时自动补 1、2、3…（见 renderQuestion），
    // 独立题的序号由 index.ts 保留在题目标题中（如 “1. 内容”）
    const title = meta.text || `第${index}题`;
    const stem = bodyStem || title;
    // 分值优先级：独立“分值/分数：N”行 > 标题中的“（N分）”
    const finalScore = score ?? meta.score;

    // 空块（如“一、选择题”之类的分节标题）直接跳过
    if (!bodyStem && !choices.length && answerRaw === null) return null;

    if (!answerRaw) throw new Error(`quiz.import.error.noanswer|${index}`);

    // 显式题型（题型：单选/多选/判断/填空），用于覆盖自动识别
    let explicitType: QuizType | null = null;
    if (typeRaw) {
        explicitType = normalizeType(typeRaw);
        if (!explicitType) throw new Error(`quiz.import.error.badtype|${index}|${typeRaw}`);
    }

    if (choices.length) {
        if (explicitType === 'truefalse' || explicitType === 'fill') {
            throw new Error(`quiz.import.error.unexpectedoptions|${index}`);
        }
        // 选择题：根据答案字母数量判断单选/多选
        const letters = normalizeChoiceLetters(answerRaw);
        if (!letters.length) throw new Error(`quiz.import.error.badanswer|${index}|${answerRaw}`);
        if (explicitType === 'select' && letters.length > 1) {
            throw new Error(`quiz.import.error.singleselect|${index}|${letters.join('')}`);
        }
        const maxLetter = String.fromCharCode(64 + choices.length);
        for (const l of letters) {
            if (l > maxLetter) throw new Error(`quiz.import.error.outofrange|${index}|${l}|${choices.length}`);
        }
        return {
            type: explicitType ?? (letters.length > 1 ? 'multiselect' : 'select'),
            title,
            stem,
            choices,
            answer: letters.join(''),
            explanation,
            score: finalScore,
            number: meta.number,
            index,
        };
    }

    // 无选项：判断或填空
    if (explicitType === 'select' || explicitType === 'multiselect') {
        throw new Error(`quiz.import.error.nooptions|${index}`);
    }
    if (explicitType === 'truefalse') {
        const tf = normalizeTrueFalse(answerRaw);
        if (!tf) throw new Error(`quiz.import.error.badtf|${index}|${answerRaw}`);
        return {
            type: 'truefalse',
            title,
            stem,
            choices: [],
            answer: tf,
            explanation,
            score: finalScore,
            number: meta.number,
            index,
        };
    }
    if (explicitType === 'fill') {
        return buildFillQuestion(title, stem, answerRaw, explanation, finalScore, index, meta.number);
    }
    // 自动识别：答案能归一化为 正确/错误 → 判断题，否则为填空题
    const tf = normalizeTrueFalse(answerRaw);
    if (tf) {
        return {
            type: 'truefalse',
            title,
            stem,
            choices: [],
            answer: tf,
            explanation,
            score: finalScore,
            number: meta.number,
            index,
        };
    }
    return buildFillQuestion(title, stem, answerRaw, explanation, finalScore, index, meta.number);
}

function buildFillQuestion(
    title: string, stem: string, answerRaw: string,
    explanation: string[], score: number | undefined, index: number, number?: number,
): QuizQuestion {
    const accepts = parseFillAnswers(answerRaw);
    if (!accepts.length) throw new Error(`quiz.import.error.badanswer|${index}|${answerRaw}`);
    return {
        type: 'fill',
        title,
        stem,
        choices: [],
        answer: accepts[0],
        accepts: accepts.length > 1 ? accepts.slice(1) : undefined,
        explanation,
        score,
        number,
        index,
    };
}

/** 显式题型归一化：返回 QuizType，无法识别返回 null */
function normalizeType(raw: string): QuizType | null {
    const v = raw.trim().toLowerCase().replace(/[。．.\s]+$/, '');
    return TYPE_MAP[v] || null;
}

/** 从答案文本中提取字母（单选 1 个，多选多个），升序去重 */
function normalizeChoiceLetters(raw: string): string[] {
    const letters = raw.replace(/选项|answer/gi, '').toUpperCase().match(/[A-Z]/g) || [];
    return [...new Set(letters)].sort();
}

/** 判断题答案归一化：返回 'A'(正确) / 'B'(错误)，无法识别返回 null */
function normalizeTrueFalse(raw: string): 'A' | 'B' | null {
    let v = raw.trim().toLowerCase().replace(/[。．.\s]+$/, '');
    if (!v) return null;
    const direct = TRUEFALSE_MAP[v];
    if (direct) return direct;
    // 容忍 “对√”“错×” 之类的写法：去除尾部对错标记后再查表
    v = v.replace(/[√✓✗×]+$/, '');
    return TRUEFALSE_MAP[v] || null;
}

/** 填空题答案：以 | 或 / 分隔的多个可接受答案（去重、去空白） */
function parseFillAnswers(raw: string): string[] {
    return [...new Set(raw.split(/[|／/]/).map((s) => s.trim()).filter((s) => s))];
}

/** 多选题得分策略 */
export type MultiPolicy = 'partial' | 'strict';

/** 客观题答案配置：`[标准答案, 分值]` 或 `{答案串: 分值}`（枚举形式，Hydro 原生判题均支持） */
export type QuizAnswerConfig = [string | string[], number] | Record<string, number>;

export interface RenderOptions {
    /** 是否在题干中显示解析 */
    showExplanation?: boolean;
    /** 分值标注：追加到题干末尾，如 "2" → "（2 分）" */
    scoreNote?: string;
    /** 小题序号：非空时在题干前加 “N. ” 前缀（多小题题目中的小题） */
    number?: number;
}

/** 去掉选项文本中的字母前缀（如 “A.”、“（A）”） */
function stripChoicePrefix(text: string): string {
    return text.replace(/^\s*(?:[（(]\s*)?[A-Za-z]\s*[.、)）．]\s*/, '').trim();
}

/** 解析器自动生成的小题标题（如 “第1题”），不是真实描述，不并入题干 */
const GENERATED_TITLE_RE = /^第\s*\d+\s*题$/;

/**
 * 返回小题的完整题干：把标题中的题目描述（如 “## 1.（2分）小杨正在编写…”）合并进题干。
 *
 * 当题目描述写在 `##` 标题里、而正文只有代码块/选项时，描述只存在于 title 中；
 * 合并模式渲染时 title 会被丢弃导致描述消失，因此合并渲染前用本函数补全题干。
 * 以下情况不合并：
 * - 标题为自动生成的 “第N题” 占位（不是描述）；
 * - 题干已包含标题文本（如判断题题干同时写在标题与正文，不重复）。
 */
export function fullStem(q: QuizQuestion): string {
    if (!q.title || GENERATED_TITLE_RE.test(q.title)) return q.stem;
    if (q.stem.includes(q.title)) return q.stem;
    return `${q.title}\n\n${q.stem}`;
}

/** 生成单道题的题目内容（Markdown，含 Hydro 客观题占位符） */
export function renderQuestion(q: QuizQuestion, id: number, options: RenderOptions = {}): string {
    const parts: string[] = [];
    const number = options.number !== undefined ? `**${options.number}.**` : '';
    const score = options.scoreNote ? `（${options.scoreNote} 分）` : '';
    if (number || score) parts.push([number, score].filter(Boolean).join(' '));
    if (q.stem) parts.push(q.stem);
    if (q.type === 'multiselect') parts.push(`{{ multiselect(${id}) }}`);
    else if (q.type === 'fill') parts.push(`{{ input(${id}) }}`);
    else parts.push(`{{ select(${id}) }}`); // 单选与判断均为单选按钮
    const choices = q.type === 'truefalse' ? ['正确', '错误'] : q.choices.map(stripChoicePrefix);
    if (choices.length) parts.push(choices.map((c) => `- ${c}`).join('\n'));
    if (options.showExplanation && q.explanation.length) {
        parts.push(`> 解析：${q.explanation[0]}${q.explanation.slice(1).map((l) => `\n> ${l}`).join('')}`);
    }
    return parts.join('\n\n');
}

/**
 * 计算每道小题的分值。
 * - 显式分值（“分值：N”行或标题中的“（N分）”）永远优先，逐题独立，**总分不强制为 100**。
 * - 未显式给分的小题：取“每题默认分值”（customScore > 0），否则默认 100 分。
 * - 例外（保持旧默认）：合并模式 + 未填默认分值 + 全部小题都未显式给分时，均分总分 100（余数给最后一题）。
 */
export function resolveScores(questions: QuizQuestion[], mode: 'split' | 'merge', customScore: number): number[] {
    // 合并模式 + 未填默认分值 + 全部小题都没显式给分 → 均分 100（余数给最后一题），保持旧默认
    if (mode === 'merge' && customScore <= 0 && questions.every((q) => q.score === undefined)) {
        const base = Math.floor(100 / questions.length);
        return questions.map((_, i) =>
            (i === questions.length - 1 ? 100 - base * (questions.length - 1) : base));
    }
    // 其它情况：每题独立给分——显式分值优先，其次“每题默认分值”，最后兜底 100
    const fallback = customScore > 0 ? customScore : 100;
    return questions.map((q) => q.score ?? fallback);
}

/**
 * 生成单道小题的答案配置。
 * - 单选 / 判断：`[字母, 分值]`（精确匹配）。
 * - 多选：枚举所有非空选择组合（Hydro 原生对象形式判分）。
 *   全对满分；漏选（正确选项的真子集）按策略给一半分（向下取整）或 0 分；错选 0 分。
 *   正确选项超过 8 个时回退为原生数组形式（漏选得一半分）。
 * - 填空：单个可接受答案用数组形式精确匹配；多个可接受答案用对象形式（任一匹配即满分）；
 *   忽略大小写时对纯英文答案枚举大小写变体（≤7 个字母时全枚举，更长时补充全小写/全大写）。
 */
export function buildAnswerConfig(
    q: QuizQuestion, score: number, multiPolicy: MultiPolicy, ignoreCase: boolean,
): QuizAnswerConfig {
    if (q.type === 'multiselect') return buildMultiConfig(q.answer, score, multiPolicy);
    if (q.type === 'fill') return buildFillConfig([q.answer, ...(q.accepts ?? [])], score, ignoreCase);
    return [q.answer, score];
}

/** 多选题答案配置：枚举所有非空选择组合 */
function buildMultiConfig(answer: string, score: number, policy: MultiPolicy): QuizAnswerConfig {
    const letters = answer.split('');
    if (letters.length > 8) return [letters, score]; // 回退原生数组形式
    const fullMask = (1 << letters.length) - 1;
    const result: Record<string, number> = {};
    for (let mask = 1; mask <= fullMask; mask++) {
        const subset: string[] = [];
        for (let i = 0; i < letters.length; i++) {
            if (mask & (1 << i)) subset.push(letters[i]);
        }
        // 用户提交的答案为数组，经 yaml 解析后 toString() 为逗号连接的字母串（前端已排序）
        result[subset.join(',')] = mask === fullMask
            ? score
            : policy === 'partial' ? Math.floor(score / 2) : 0;
    }
    return result;
}

/** 填空题答案配置 */
function buildFillConfig(accepts: string[], score: number, ignoreCase: boolean): QuizAnswerConfig {
    const variants = new Set<string>();
    for (const a of accepts) {
        if (ignoreCase) for (const v of expandCaseVariants(a)) variants.add(v);
        else variants.add(a);
    }
    const list = [...variants];
    return list.length > 1
        ? Object.fromEntries(list.map((a) => [a, score]))
        : [list[0], score];
}

/** 展开答案的大小写变体（仅作用于 ASCII 字母） */
function expandCaseVariants(answer: string): string[] {
    const letters = answer.match(/[A-Za-z]/g) || [];
    if (!letters.length) return [answer];
    if (letters.length > 7) {
        // 过长的英文答案仅补充全小写 / 全大写两种常见写法
        return [...new Set([answer, answer.toLowerCase(), answer.toUpperCase()])];
    }
    const variants: string[] = [];
    for (let mask = 0; mask < (1 << letters.length); mask++) {
        let idx = 0;
        variants.push(answer.replace(/[A-Za-z]/g, (ch) => {
            const upper = (mask >> idx) & 1;
            idx++;
            return upper ? ch.toUpperCase() : ch.toLowerCase();
        }));
    }
    return variants;
}
