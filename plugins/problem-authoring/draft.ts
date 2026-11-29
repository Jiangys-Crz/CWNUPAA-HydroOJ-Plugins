export const limits = {
    items: 200,
    options: 26,
    payload: 6 * 1024 * 1024,
};

export const statementTemplate = [
    '## 题目描述', '', '## 输入格式', '', '## 输出格式', '',
    '## 样例', '', '```input1', '```', '', '```output1', '```', '', '## 数据范围', '',
].join('\n');

type Fields = Record<string, unknown>;
interface TestFile {
    name: string;
    content: string;
}

const LINE_ENDINGS = /\r\n?/g;
const LINE_BREAK = /[\r\n]/;
const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})/;
const OBJECTIVE_CONTROL = /\{\{ (?:input|select|multiselect|textarea)\(\d+(?:-\d+)?\) \}\}/;

function fail(message: string): never {
    throw new Error(message);
}

function fields(value: unknown, label: string): Fields {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}格式无效`);
    return value as Fields;
}

function items(value: unknown, min: number, max: number, label: string): unknown[] {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
        fail(`${label}需要 ${min}～${max} 项`);
    }
    return value;
}

function isInteger(value: unknown, max: number): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

function integer(value: unknown, max: number, label: string): number {
    if (!isInteger(value, max)) fail(`${label}须为 1～${max} 的整数`);
    return value;
}

function text(value: unknown, max: number, label: string): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
        fail(`${label}须为 1～${max} 字符的非空文本`);
    }
    return value.trim();
}

function markdown(value: unknown, max: number, label: string, preview = false): string {
    const content = text(value, max, label).replace(LINE_ENDINGS, '\n');
    let fence = '';
    for (const line of content.split('\n')) {
        const marker = FENCE_MARKER.exec(line);
        if (!marker) continue;
        const run = marker[1];
        const tail = line.slice(marker[0].length);
        if (fence) {
            if (run[0] === fence[0] && run.length >= fence.length && !tail.trim()) fence = '';
        } else if (run[0] === '~' || !tail.includes('`')) {
            fence = run;
        }
    }
    if (!fence) return content;
    if (preview) return `${content}\n${fence}`;
    return fail(`${label}有未闭合的代码块`);
}

function objectiveMarkdown(value: unknown, max: number, label: string, preview = false): string {
    const content = markdown(value, max, label, preview);
    if (OBJECTIVE_CONTROL.test(content)) {
        fail(`${label}含有 Hydro 作答标记。请用表单添加小题及选项`);
    }
    return content;
}

function blank(value: unknown) {
    return typeof value === 'string' && !value.trim();
}

function testContent(value: unknown, empty: unknown, label: string): string {
    if (typeof value !== 'string' || Buffer.byteLength(value) > 1024 * 1024) {
        fail(`${label}须为不超过 1 MiB 的文本`);
    }
    if (value === '' && empty !== true) fail(`${label}为空，请勾选确认`);
    if (value !== '' && empty === true) fail(`${label}已有内容，请取消空内容确认`);
    return value;
}

const questionTypes = {
    single: '单选题', multiple: '多选题', boolean: '判断题', fill: '填空题',
};

function compileObjective(draft: Fields, preview = false) {
    const answers: Record<string, [string | string[], number]> = {};
    const sections = items(draft.questions, preview ? 0 : 1, limits.items, '小题').map((value, index) => {
        const id = index + 1;
        const label = `第 ${id} 小题`;
        const question = fields(value, label);
        const kind = question.kind as keyof typeof questionTypes;
        if (!Object.hasOwn(questionTypes, kind)) fail(`${label}题型无效`);
        const score = preview && !isInteger(question.score, 100) ? undefined : integer(question.score, 100, `${label}分值`);
        const scoreLabel = score === undefined ? '' : `（${score} 分）`;
        const stem = preview && blank(question.content) ? '*请输入题干*'
            : objectiveMarkdown(question.content, 200_000, `${label}题干`, preview);
        const heading = `## ${id}. ${questionTypes[kind]}${scoreLabel}`;
        if (kind === 'fill') {
            if (!preview) {
                const answer = text(question.answer, 2000, `${label}标准答案`);
                if (LINE_BREAK.test(answer)) fail(`${label}标准答案须为单行文本`);
                answers[id] = [answer, score];
            }
            return `${heading}\n\n${stem}\n\n{{ input(${id}) }}`;
        }

        let options: string[];
        if (kind === 'boolean') {
            options = ['正确', '错误'];
            if (!preview) {
                if (question.answer !== 'A' && question.answer !== 'B') fail(`${label}请选择正确或错误`);
                answers[id] = [question.answer, score];
            }
        } else {
            options = items(question.options, 2, limits.options, `${label}选项`).map((option, i) =>
                (preview && blank(option)) ? '*请输入选项内容*'
                    : objectiveMarkdown(option, 20_000, `${label}选项 ${String.fromCharCode(65 + i)}`, preview));
            if (!preview) {
                const selection = items(question.answers, 1, kind === 'single' ? 1 : options.length, `${label}标准答案`);
                const letters = selection.map((option) => {
                    const pos = integer(option, options.length, `${label}答案对应的选项编号`);
                    return String.fromCharCode(64 + pos);
                });
                if (new Set(letters).size !== letters.length) fail(`${label}的标准答案包含重复选项`);
                answers[id] = [kind === 'single' ? letters[0] : letters.sort(), score];
            }
        }

        const control = kind === 'multiple' ? 'multiselect' : 'select';
        const list = options.map((option) => `- ${option.replaceAll('\n', '\n  ')}`).join('\n');
        return `${heading}\n\n${stem}\n\n{{ ${control}(${id}) }}\n\n${list}`;
    });
    return { content: sections.join('\n\n---\n\n'), config: { type: 'objective', answers }, files: [] as TestFile[] };
}

function compileProgramming(draft: Fields) {
    const content = markdown(draft.content, 200_000, '题面');
    if (content === statementTemplate.trim()) fail('请填写实际题面');
    const time = integer(draft.timeMs, 60_000, '时间限制');
    const memory = integer(draft.memoryMb, 4096, '内存限制');
    const files: TestFile[] = [];
    const subtasks = items(draft.tests, 1, limits.items, '测试点').map((value, index) => {
        const id = index + 1;
        const label = `测试点 ${id}`;
        const test = fields(value, label);
        const input = `${id}.in`;
        const output = `${id}.out`;
        const score = integer(test.score, 100, `${label}分值`);
        files.push(
            { name: input, content: testContent(test.input, test.emptyInput, `${label}输入`) },
            { name: output, content: testContent(test.output, test.emptyOutput, `${label}预期输出`) },
        );
        return { id, type: 'sum', score, cases: [{ input, output, score }] };
    });
    const config = { type: 'default', time: `${time}ms`, memory: `${memory}m`, checker_type: 'default', subtasks };
    return { content, config, files };
}

function checkedDraft(value: unknown) {
    const draft = fields(value, '题目');
    if (Buffer.byteLength(JSON.stringify(draft)) > limits.payload) fail('题目和测试数据合计不能超过 6 MiB');
    return draft;
}

export function renderDraftPreview(value: unknown, kind: 'objective' | 'programming') {
    const draft = checkedDraft(value);
    const title = typeof draft.title === 'string' && draft.title.trim() ? text(draft.title, 200, '标题') : '未命名题目';
    const content = kind === 'objective'
        ? compileObjective(draft, true).content || '*添加小题后会在这里显示题面。*'
        : blank(draft.content) ? '*请输入题面*' : markdown(draft.content, 200_000, '题面', true);
    return { title, content };
}

export function compileDraft(value: unknown, kind: 'objective' | 'programming') {
    const draft = checkedDraft(value);
    const title = text(draft.title, 200, '标题');
    if (LINE_BREAK.test(title)) fail('标题须为单行文本');
    return {
        title,
        hidden: draft.hidden === true,
        ...(kind === 'objective' ? compileObjective(draft) : compileProgramming(draft)),
    };
}
