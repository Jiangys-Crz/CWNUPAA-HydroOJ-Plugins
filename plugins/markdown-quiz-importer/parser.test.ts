/**
 * parser.ts 单元测试。
 * 运行方式（Node.js >= 23.6，利用内置 TypeScript 类型剥离）：
 *   node plugins/markdown-quiz-importer/parser.test.ts
 */
import assert from 'node:assert/strict';
import {
    buildAnswerConfig, fullStem, parseQuizMarkdown, renderQuestion, resolveScores,
} from './parser.ts';
import type { QuizProblem, QuizQuestion } from './parser.ts';

/** 取出所有题目中的全部小题（旧测试用扁平视角） */
const questions = (md: string): QuizQuestion[] =>
    parseQuizMarkdown(md).flatMap((p) => p.questions);

let passed = 0;
function check(name: string, fn: () => void) {
    try {
        fn();
        passed++;
        console.log(`  ok - ${name}`);
    } catch (e) {
        console.error(`  FAIL - ${name}`);
        console.error(e);
        process.exitCode = 1;
    }
}

const SINGLE = `# 以下哪个是质数？
- A. 4
- B. 9
- C. 7
- D. 15

答案：C
分值：2
> 解析：7 只有 1 和它本身两个约数。`;

const MULTI = `# 以下哪些是水循环的环节？
- A. 蒸发
- B. 降水
- C. 光合作用
- D. 径流

答案：A、B、D`;

const TRUEFALSE = `# 光在真空中沿直线传播。
答案：正确`;

const SECTIONED = `# 一、单选题

# 第 1 题：1+1=？
- A. 1
- B. 2
- C. 3

答案：B

# 二、判断题

# 地球是圆的。
答案：对`;

const NOHEADING = `下列哪个选项正确？
- A. 甲
- B. 乙

答案：A`;

const FENCED = `# 题干含代码
请阅读代码：

\`\`\`
# 这不是标题
def f():
    return 1
\`\`\`

以下说法正确的是？
- A. 代码正确
- B. 代码有误

答案：A`;

check('单选解析', () => {
    const qs = questions(SINGLE);
    assert.equal(qs.length, 1);
    const q = qs[0];
    assert.equal(q.type, 'select');
    assert.equal(q.title, '以下哪个是质数？');
    assert.equal(q.answer, 'C');
    assert.equal(q.score, 2);
    assert.deepEqual(q.choices, ['4', '9', '7', '15']);
    assert.deepEqual(q.explanation, ['7 只有 1 和它本身两个约数。']);
});

check('多选解析（中文顿号分隔）', () => {
    const qs = questions(MULTI);
    assert.equal(qs.length, 1);
    const q = qs[0];
    assert.equal(q.type, 'multiselect');
    assert.equal(q.answer, 'ABD');
});

check('判断题解析（正确）', () => {
    const q = questions(TRUEFALSE)[0];
    assert.equal(q.type, 'truefalse');
    assert.equal(q.answer, 'A');
});

check('分节标题被跳过', () => {
    const qs = questions(SECTIONED);
    assert.equal(qs.length, 2);
    assert.equal(qs[0].title, '第 1 题：1+1=？');
    assert.equal(qs[0].answer, 'B');
    assert.equal(qs[1].type, 'truefalse');
    assert.equal(qs[1].answer, 'A');
});

check('无标题时整份文件视为一道题', () => {
    const qs = questions(NOHEADING);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].answer, 'A');
});

check('代码块内的 # 不作为标题', () => {
    const qs = questions(FENCED);
    assert.equal(qs.length, 1);
    assert.ok(qs[0].stem.includes('def f():'));
});

check('4 反引号包裹含 3 反引号的代码不误关围栏（后续题目正常）', () => {
    const md = [
        '# 题干含嵌套代码',
        '````',
        '```cpp',
        'cout << 1;',
        '```',
        '````',
        '以下说法正确的是？',
        '- A. 正确',
        '- B. 错误',
        '',
        '答案：A',
        '',
        '# 下一题',
        '答案：对',
    ].join('\n');
    const qs = questions(md);
    assert.equal(qs.length, 2);
    assert.equal(qs[0].type, 'select');
    assert.equal(qs[0].answer, 'A');
    assert.ok(qs[0].stem.includes('cout << 1;'));
    assert.equal(qs[1].type, 'truefalse');
    assert.equal(qs[1].answer, 'A');
});

check('代码块内出现围栏样式行（~~~ 注释等）不误关围栏', () => {
    const md = [
        '# 题干',
        '```cpp',
        'int x = 1; // ~~~ 不是围栏',
        'std::cout << x;',
        '```',
        '以上代码输出什么？',
        '- A. 1',
        '- B. 2',
        '',
        '答案：A',
        '',
        '# 下一题',
        '答案：错',
    ].join('\n');
    const qs = questions(md);
    assert.equal(qs.length, 2);
    assert.equal(qs[0].answer, 'A');
    assert.equal(qs[1].answer, 'B');
});

check('未闭合的代码块不吞掉后续题目（容错恢复）', () => {
    const md = [
        '# 题一',
        '答案：对',
        '',
        '```cpp',
        'int x = 1;',
        '',
        '# 题二（在未闭合代码块之后仍应识别为标题）',
        '答案：错',
    ].join('\n');
    const qs = questions(md);
    assert.equal(qs.length, 2);
    assert.equal(qs[0].type, 'truefalse');
    assert.equal(qs[1].type, 'truefalse');
    assert.equal(qs[1].answer, 'B');
});

check('未闭合的代码块内不解析 答案/选项（内容保留在题面）', () => {
    const md = [
        '# 题一',
        '```cpp',
        '// 答案：这个不是答案',
        'int x = 1;',
        '```',
        '以下说法正确的是？',
        '- A. 甲',
        '- B. 乙',
        '',
        '答案：B',
    ].join('\n');
    const qs = questions(md);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].answer, 'B');
    assert.ok(qs[0].stem.includes('这个不是答案'));
});

check('漏写闭合围栏导致后续围栏错配时，靠标题行修复（后续题目全部恢复）', () => {
    // 小题 1 的 ``` 代码块漏写闭合 ```（小题 2 的开启 ``` 会被误当作它的闭合），
    // 从小题 2 开始围栏整体错位 → 解析器应依据“代码块内出现 ## 级题目标题”恢复后续题目
    const md = [
        '# 大题',
        '## 1.（2分）小题一',
        '```text',
        '1. 伪代码行',
        '以下说法正确的是？',
        '- A. 甲',
        '- B. 乙',
        '',
        '答案：A',
        '',
        '## 2.（2分）小题二',
        '```cpp',
        '#include <iostream>',
        'int main() { return 0; }',
        '```',
        '输出是什么？',
        '- A. 0',
        '- B. 1',
        '',
        '答案：A',
    ].join('\n');
    const ps = parseQuizMarkdown(md);
    assert.equal(ps.length, 1);
    assert.equal(ps[0].questions.length, 2);
    assert.equal(ps[0].questions[0].answer, 'A');
    assert.equal(ps[0].questions[1].answer, 'A');
});

check('没有围栏的代码（纯文本）不影响题目解析', () => {
    const md = [
        '# 题一',
        '#include <iostream>',
        'int main() { return 0; }',
        '以上程序的返回值是？',
        '- A. 0',
        '- B. 1',
        '',
        '答案：A',
    ].join('\n');
    const qs = questions(md);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].answer, 'A');
    assert.ok(qs[0].stem.includes('#include <iostream>'));
});

check('缺少答案报错', () => {
    assert.throws(
        () => questions('# 没有答案的题\n- A. x\n- B. y\n'),
        /quiz\.import\.error\.noanswer\|1/,
    );
});

check('答案字母越界报错', () => {
    assert.throws(
        () => questions('# 题\n- A. x\n- B. y\n答案：C\n'),
        /quiz\.import\.error\.outofrange\|1\|C\|2/,
    );
});

check('选项顺序错误报错', () => {
    assert.throws(
        () => questions('# 题\n- B. x\n- A. y\n答案：A\n'),
        /quiz\.import\.error\.optionorder\|1\|B\|A/,
    );
});

check('无选项且答案非对错关键词 → 填空题', () => {
    const q = questions('# 题\n答案：也许\n')[0];
    assert.equal(q.type, 'fill');
    assert.equal(q.answer, '也许');
});

check('BOM 与 CRLF 处理', () => {
    const qs = questions(`\uFEFF# 题\r\n答案：错误\r\n`);
    assert.equal(qs[0].type, 'truefalse');
    assert.equal(qs[0].answer, 'B');
});

check('判断题答案 T/F/√/×/错 归一化', () => {
    for (const [raw, expected] of [
        ['T', 'A'], ['√', 'A'], ['对', 'A'], ['正确', 'A'],
        ['F', 'B'], ['×', 'B'], ['错', 'B'], ['错误', 'B'],
    ]) {
        const q = questions(`# 题\n答案：${raw}\n`)[0];
        assert.equal(q.answer, expected, `答案 ${raw} 应归一化为 ${expected}`);
    }
});

check('选项括号写法（A）', () => {
    const qs = questions('# 题\n- （A）甲\n- （B）乙\n答案：B\n');
    assert.equal(qs[0].choices.length, 2);
    assert.equal(qs[0].answer, 'B');
});

check('renderQuestion 单选输出', () => {
    const q = questions(SINGLE)[0];
    const content = renderQuestion(q, 1);
    assert.ok(content.includes('{{ select(1) }}'));
    assert.ok(content.includes('- 4\n- 9\n- 7\n- 15'));
    assert.ok(!content.includes('解析'));
    assert.ok(!content.includes('A.'));
});

check('renderQuestion 多选输出', () => {
    const q = questions(MULTI)[0];
    assert.ok(renderQuestion(q, 2).includes('{{ multiselect(2) }}'));
});

check('renderQuestion 判断输出（自动生成 正确/错误 选项）', () => {
    const q = questions(TRUEFALSE)[0];
    const content = renderQuestion(q, 1);
    assert.ok(content.includes('{{ select(1) }}'));
    assert.ok(content.includes('- 正确\n- 错误'));
});

check('renderQuestion 显示解析', () => {
    const q = questions(SINGLE)[0];
    const content = renderQuestion(q, 1, { showExplanation: true });
    assert.ok(content.includes('> 解析：7 只有 1 和它本身两个约数。'));
});

check('renderQuestion 分值标注', () => {
    const q = questions(SINGLE)[0];
    const content = renderQuestion(q, 1, { scoreNote: '2' });
    assert.ok(content.startsWith('（2 分）\n\n以下哪个是质数？'));
});

check('分值：拆分模式每题 100', () => {
    const qs = questions('# 题\n答案：对\n');
    assert.deepEqual(resolveScores(qs, 'split', 0), [100]);
});

check('分值：合并模式默认总分恒为 100（均分，余数给最后一题）', () => {
    const qs = questions(['# 一', '答案：对', '# 二', '答案：对', '# 三', '答案：对'].join('\n'));
    assert.deepEqual(resolveScores(qs, 'merge', 0), [33, 33, 34]);
    assert.equal(resolveScores(qs, 'merge', 0).reduce((a, b) => a + b, 0), 100);
});

check('分值：合并模式部分显式给分，其余按默认 100，总分不强制为 100', () => {
    const qs = questions([
        '# 一\n答案：对\n分值：60',
        '# 二\n答案：对',
        '# 三\n答案：对',
        '# 四\n答案：对',
    ].join('\n'));
    const scores = resolveScores(qs, 'merge', 0);
    assert.deepEqual(scores, [60, 100, 100, 100]);
    assert.equal(scores.reduce((a, b) => a + b, 0), 360);
});

check('分值：合并模式全部显式给分时按显式分值累加', () => {
    const qs = questions(['# 一\n答案：对\n分值：20', '# 二\n答案：对\n分值：30'].join('\n'));
    assert.deepEqual(resolveScores(qs, 'merge', 0), [20, 30]);
});

check('小题标题解析：序号 + （N分）', () => {
    const ps = parseQuizMarkdown('# 大题\n## 1.（2分）以下哪个是质数？\n- A. 4\n- B. 9\n答案：B\n');
    const q = ps[0].questions[0];
    assert.equal(q.number, 1);
    assert.equal(q.score, 2);
    assert.equal(q.title, '以下哪个是质数？');
    assert.equal(q.stem, '以下哪个是质数？');
});

check('小题标题解析：序号 + 标题末尾（N分）', () => {
    const ps = parseQuizMarkdown('# 大题\n## 2. 水循环的主要动力来自____。（3分）\n答案：太阳\n');
    const q = ps[0].questions[0];
    assert.equal(q.number, 2);
    assert.equal(q.score, 3);
    assert.equal(q.title, '水循环的主要动力来自____。');
});

check('小题标题解析：旧式（1）序号', () => {
    const ps = parseQuizMarkdown('# 大题\n## （1）判断题\n答案：对\n');
    const q = ps[0].questions[0];
    assert.equal(q.number, 1);
    assert.equal(q.title, '判断题');
});

check('小题标题解析：无序号仅分数', () => {
    const ps = parseQuizMarkdown('# 大题\n## （2分）选择题\n- A. 甲\n- B. 乙\n答案：A\n');
    const q = ps[0].questions[0];
    assert.equal(q.number, undefined);
    assert.equal(q.score, 2);
    assert.equal(q.title, '选择题');
});

check('独立题标题末尾的（N分）作为分值', () => {
    const qs = questions('# 下列说法正确的是？（2分）\n- A. 甲\n- B. 乙\n答案：B\n');
    assert.equal(qs[0].score, 2);
    assert.equal(qs[0].title, '下列说法正确的是？');
});

check('分值行优先于标题中的（N分）', () => {
    const qs = questions('# 题（2分）\n答案：对\n分值：5\n');
    assert.equal(qs[0].score, 5);
});

check('renderQuestion 序号前缀 + 分值标注', () => {
    const q = questions('# 题\n- A. 甲\n- B. 乙\n答案：B\n')[0];
    const content = renderQuestion(q, 1, { number: 1, scoreNote: '2' });
    assert.ok(content.startsWith('**1.** （2 分）\n\n题'));
});

check('分组：多小题渲染时小题带序号与分值（总分不强制 100）', () => {
    const ps = parseQuizMarkdown([
        '# 阅读大题',
        '## 1.（2分）单选小题',
        '- A. 甲',
        '- B. 乙',
        '',
        '答案：B',
        '## 2.（3分）填空小题',
        '答案：北京',
    ].join('\n'));
    const scores = resolveScores(ps[0].questions, 'merge', 0);
    assert.deepEqual(scores, [2, 3]);
    const rendered = ps[0].questions.map((q, i) => renderQuestion(q, i + 1, {
        number: q.number ?? i + 1,
        scoreNote: String(scores[i]),
    }));
    assert.ok(rendered[0].startsWith('**1.** （2 分）\n\n单选小题'));
    assert.ok(rendered[1].startsWith('**2.** （3 分）\n\n填空小题'));
});

check('分值：无序号小题自动补齐序号', () => {
    const ps = parseQuizMarkdown('# 大题\n## 甲题\n答案：对\n## 乙题\n答案：错\n');
    const qs = ps[0].questions;
    assert.deepEqual(qs.map((q) => q.number), [undefined, undefined]);
    const rendered = qs.map((q, i) => renderQuestion(q, i + 1, { number: i + 1 }));
    assert.ok(rendered[0].startsWith('**1.**\n\n甲题'));
    assert.ok(rendered[1].startsWith('**2.**\n\n乙题'));
});

check('分值：自定义默认分值覆盖', () => {
    const qs = questions(['# 一\n答案：对', '# 二\n答案：对', '# 三\n答案：对'].join('\n'));
    assert.deepEqual(resolveScores(qs, 'merge', 5), [5, 5, 5]);
    assert.deepEqual(resolveScores(qs, 'split', 5), [5, 5, 5]);
});

check('答案配置：单选为 [字母, 分值]', () => {
    const q = questions(SINGLE)[0];
    assert.deepEqual(buildAnswerConfig(q, 2, 'partial', false), ['C', 2]);
});

check('答案配置：多选 半对半分（漏选得一半分，向下取整）', () => {
    const q = questions(MULTI)[0]; // 答案 ABD
    const cfg = buildAnswerConfig(q, 5, 'partial', false) as Record<string, number>;
    assert.equal(cfg['A,B,D'], 5); // 全对满分
    assert.equal(cfg['A,B'], 2); // 漏选一半（floor(5/2)=2）
    assert.equal(cfg['A'], 2);
    assert.equal(cfg['A,B,C'], undefined); // 错选不在枚举中 → 0
});

check('答案配置：多选 严格判分（漏选/错选均 0）', () => {
    const q = questions(MULTI)[0];
    const cfg = buildAnswerConfig(q, 5, 'strict', false) as Record<string, number>;
    assert.equal(cfg['A,B,D'], 5); // 全对满分
    assert.equal(cfg['A,B'], 0); // 漏选 0
    assert.equal(cfg['A'], 0);
    assert.equal(cfg['A,B,C'], undefined); // 错选 0
});

check('答案配置：填空 单个可接受答案', () => {
    const q = questions('# 中国的首都是____。\n答案：北京\n')[0];
    assert.deepEqual(buildAnswerConfig(q, 2, 'partial', false), ['北京', 2]);
});

check('答案配置：填空 多个可接受答案（对象形式，任一匹配满分）', () => {
    const q = questions('# 中国的首都是____。\n答案：北京|北京市\n')[0];
    assert.deepEqual(buildAnswerConfig(q, 2, 'partial', false), { 北京: 2, 北京市: 2 });
});

check('答案配置：填空 忽略大小写（英文答案全变体）', () => {
    const q = questions('# The capital is ____.\n答案：Beijing\n')[0];
    const cfg = buildAnswerConfig(q, 2, 'partial', true) as Record<string, number>;
    assert.equal(cfg['Beijing'], 2);
    assert.equal(cfg['beijing'], 2);
    assert.equal(cfg['BEIJING'], 2);
    assert.equal(Object.keys(cfg).length, 128); // 7 个字母 → 2^7 个变体
});

check('答案配置：填空 忽略大小写对纯中文无影响', () => {
    const q = questions('# 中国的首都是____。\n答案：北京\n')[0];
    assert.deepEqual(buildAnswerConfig(q, 2, 'partial', true), ['北京', 2]);
});

check('多行解析（引用块续行）', () => {
    const q = questions('# 题\n答案：对\n> 解析：第一行\n> 第二行\n')[0];
    assert.deepEqual(q.explanation, ['第一行', '第二行']);
});

check('填空题自动识别（答案非对错关键词）', () => {
    const q = questions('# 中国的首都是____。\n答案：北京\n')[0];
    assert.equal(q.type, 'fill');
    assert.equal(q.answer, '北京');
    assert.equal(q.accepts, undefined);
});

check('填空题多个可接受答案（| 分隔）', () => {
    const q = questions('# 中国的首都是____。\n答案：北京|北京市\n')[0];
    assert.equal(q.type, 'fill');
    assert.equal(q.answer, '北京');
    assert.deepEqual(q.accepts, ['北京市']);
});

check('填空题多个可接受答案（/ 分隔）', () => {
    const q = questions('# 一年有____个月。\n答案：十二/12\n')[0];
    assert.equal(q.type, 'fill');
    assert.equal(q.answer, '十二');
    assert.deepEqual(q.accepts, ['12']);
});

check('显式题型：填空覆盖自动识别', () => {
    const q = questions('# 判断题式的填空\n题型：填空\n答案：正确\n')[0];
    assert.equal(q.type, 'fill');
    assert.equal(q.answer, '正确');
});

check('显式题型：判断覆盖自动识别', () => {
    const q = questions('# 题\n题型：判断\n答案：对\n')[0];
    assert.equal(q.type, 'truefalse');
    assert.equal(q.answer, 'A');
});

check('显式题型：判断但答案无法识别为对错 → 报错', () => {
    assert.throws(
        () => questions('# 题\n题型：判断\n答案：北京\n'),
        /quiz\.import\.error\.badtf\|1\|北京/,
    );
});

check('显式题型无法识别报错', () => {
    assert.throws(
        () => questions('# 题\n题型：问答\n答案：x\n'),
        /quiz\.import\.error\.badtype\|1\|问答/,
    );
});

check('显式题型为选择但无选项报错', () => {
    assert.throws(
        () => questions('# 题\n题型：单选\n答案：A\n'),
        /quiz\.import\.error\.nooptions\|1/,
    );
});

check('显式题型为单选但答案多字母报错', () => {
    assert.throws(
        () => questions('# 题\n题型：单选\n- A. 甲\n- B. 乙\n答案：AB\n'),
        /quiz\.import\.error\.singleselect\|1\|AB/,
    );
});

check('题型为判断但写了选项报错', () => {
    assert.throws(
        () => questions('# 题\n题型：判断\n- A. 对\n- B. 错\n答案：A\n'),
        /quiz\.import\.error\.unexpectedoptions\|1/,
    );
});

check('renderQuestion 填空输出', () => {
    const q = questions('# 中国的首都是____。\n答案：北京\n')[0];
    const content = renderQuestion(q, 3);
    assert.ok(content.includes('{{ input(3) }}'));
    assert.ok(!content.includes('- '));
});

check('混合题型合并渲染（选择+多选+判断+填空）', () => {
    const md = [
        '# 单选\n- A. 甲\n- B. 乙\n答案：A',
        '# 多选\n- A. 甲\n- B. 乙\n答案：AB',
        '# 判断\n答案：对',
        '# 填空\n答案：北京',
    ].join('\n\n');
    const qs = questions(md);
    assert.deepEqual(qs.map((q) => q.type), ['select', 'multiselect', 'truefalse', 'fill']);
    const contents = qs.map((q, i) => renderQuestion(q, i + 1));
    assert.ok(contents[0].includes('{{ select(1) }}'));
    assert.ok(contents[1].includes('{{ multiselect(2) }}'));
    assert.ok(contents[2].includes('{{ select(3) }}') && contents[2].includes('- 正确\n- 错误'));
    assert.ok(contents[3].includes('{{ input(4) }}'));
});

check('分组：# 大题下含多道 ## 小题', () => {
    const ps = parseQuizMarkdown([
        '# 综合大题',
        '## （1）单选',
        '- A. 甲',
        '- B. 乙',
        '',
        '答案：A',
        '## （2）判断',
        '答案：对',
        '## （3）填空',
        '答案：北京|北京市',
    ].join('\n'));
    assert.equal(ps.length, 1);
    assert.equal(ps[0].title, '综合大题');
    assert.equal(ps[0].questions.length, 3);
    assert.deepEqual(ps[0].questions.map((q) => q.type), ['select', 'truefalse', 'fill']);
    assert.deepEqual(ps[0].questions[2].accepts, ['北京市']);
});

check('分组：同一文件混排独立题与多小题大题', () => {
    const ps = parseQuizMarkdown([
        '# 独立单选',
        '- A. 甲',
        '- B. 乙',
        '答案：A',
        '',
        '# 独立判断',
        '答案：对',
        '',
        '# 阅读大题',
        '材料内容第一行',
        '材料内容第二行',
        '## 第一问',
        '- A. 甲',
        '- B. 乙',
        '答案：B',
        '## 第二问',
        '答案：错',
    ].join('\n'));
    assert.deepEqual(ps.map((p) => p.questions.length), [1, 1, 2]);
    assert.equal(ps[2].title, '阅读大题');
    assert.equal(ps[2].intro, '材料内容第一行\n材料内容第二行');
});

check('分组：无一级标题时每个标题独立成题（旧行为）', () => {
    const ps = parseQuizMarkdown('## 题一\n答案：对\n## 题二\n答案：错\n');
    assert.deepEqual(ps.map((p) => p.questions.length), [1, 1]);
    assert.equal(ps[0].title, '题一');
});

check('分组：分节标题（无小题）不产生题目', () => {
    const ps = parseQuizMarkdown('# 一、选择题\n# 独立题\n答案：对\n');
    assert.equal(ps.length, 1);
    assert.equal(ps[0].title, '独立题');
});

check('分组：分节标题下有小题时作为大题', () => {
    const ps = parseQuizMarkdown('# 一、选择题\n## 小题1\n答案：对\n## 小题2\n答案：错\n');
    assert.equal(ps.length, 1);
    assert.equal(ps[0].title, '一、选择题');
    assert.equal(ps[0].questions.length, 2);
});

check('分组：文件开头试卷标题（空 #）被跳过', () => {
    const ps = parseQuizMarkdown('# 初一地理期末测试\n\n# 独立题\n答案：对\n');
    assert.equal(ps.length, 1);
    assert.equal(ps[0].title, '独立题');
});

check('fullStem：标题中的题目描述并入题干（描述在 ## 标题、正文为代码块）', () => {
    const ps = parseQuizMarkdown([
        '# 大题',
        '## 1.（2分）以下程序输出什么？',
        '```cpp',
        'cout << 1;',
        '```',
        '- A. 1',
        '- B. 2',
        '',
        '答案：A',
    ].join('\n'));
    const q = ps[0].questions[0];
    assert.equal(q.title, '以下程序输出什么？');
    assert.equal(q.stem, '```cpp\ncout << 1;\n```'); // 原题干仅代码
    assert.equal(fullStem(q), '以下程序输出什么？\n\n```cpp\ncout << 1;\n```');
});

check('fullStem：题干已含标题文本时不重复（判断题题干同时写在标题与正文）', () => {
    const ps = parseQuizMarkdown('# 大题\n## 1. 水循环的主要动力来自太阳。\n水循环的主要动力来自太阳。\n答案：对\n');
    const q = ps[0].questions[0];
    assert.equal(q.title, '水循环的主要动力来自太阳。');
    assert.equal(q.stem, '水循环的主要动力来自太阳。');
    assert.equal(fullStem(q), q.stem);
});

check('fullStem：自动生成的“第 N 题”标题不并入题干', () => {
    const ps = parseQuizMarkdown('# 大题\n## 1.\n```cpp\nint x;\n```\n答案：对\n');
    const q = ps[0].questions[0];
    assert.equal(q.title, '第1题');
    assert.equal(fullStem(q), q.stem);
});

check('fullStem：合并渲染结果包含描述（模拟 buildTasks 合并分支）', () => {
    const ps = parseQuizMarkdown([
        '# GESP模拟卷',
        '## 1.（2分）小杨想交换两个变量的值，输出是（ ）。',
        '```cpp',
        'int t = *a;',
        '```',
        '- A. 100',
        '- B. 200',
        '',
        '答案：A',
        '## 2.（3分）下面程序的总分是（ ）。',
        '- A. 90',
        '- B. 88',
        '',
        '答案：B',
    ].join('\n'));
    const rendered = ps[0].questions.map((q, i) =>
        renderQuestion({ ...q, stem: fullStem(q) }, i + 1, { number: i + 1, scoreNote: String([2, 3][i]) }));
    assert.ok(rendered[0].startsWith('**1.** （2 分）\n\n小杨想交换两个变量的值，输出是（ ）。'));
    assert.ok(rendered[0].includes('```cpp\nint t = *a;\n```\n\n{{ select(1) }}\n\n- 100\n- 200'));
    assert.ok(rendered[1].startsWith('**2.** （3 分）\n\n下面程序的总分是（ ）。'));
});

check('renderQuestion：代码块独占题干时，序号和分值保持在围栏外', () => {
    for (const fence of ['```', '~~~', '````']) {
        const q = questions(`# 输出结果？\n${fence}text\n1 + 2\n${fence}\n答案：3\n分值：2\n`)[0];
        const content = renderQuestion(q, 1, { number: 1, scoreNote: String(q.score) });
        assert.equal(content, `**1.** （2 分）\n\n${fence}text\n1 + 2\n${fence}\n\n{{ input(1) }}`);
    }
});

console.log(`\n${passed} 个用例通过`);

