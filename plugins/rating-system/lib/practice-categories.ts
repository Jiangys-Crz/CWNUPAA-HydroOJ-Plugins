// Each row is a filter label followed by equivalent tags already used in the main bank.
const groups: Record<string, string[]> = {
    '赛事与训练': [
        '周赛', '月赛', 'CWNU算协挑战赛|挑战赛', 'XCPC与ACM赛事', '团体程序设计天梯赛|天梯赛',
        '蓝桥杯', '杭电多校', '算法培训营|算法培训', 'CSP-J', 'CSP-S', 'NOIP', 'CCF春季测试', 'GESP考级|GESP',
        'GESP一级', 'GESP二级', 'GESP三级', 'GESP四级', 'GESP五级', 'GESP六级', 'GESP七级', 'GESP八级',
    ],
    '编程基础': [
        '输入输出|输出|输出格式', '顺序结构', '条件判断|分支结构|多分支', '循环结构|循环|嵌套循环',
        '整数运算|整数除法|乘法|累加', '浮点数|分数运算', '字符', '数组|二维数组', '结构体', '函数与递归|函数|递归',
        '进制转换|进制', '数位分解|数位统计', '时间计算', '逻辑运算', '顺序查找', 'STL|vector',
    ],
    '基础算法': [
        '模拟|事件模拟', '排序|sort', '枚举|枚举优化', '贪心|反悔贪心', '二分|二分答案', '三分',
        '前缀和', '差分', '双指针|双指针扫描|双指针 two-pointer', '滑动窗口', '离散化', '分治|cdq 分治|根号分治',
        '倍增', '递推|逆序递推', '打表', '频次统计|统计', '中位数', '逆序对', '离线处理',
        '扫描线', '循环移位', 'Mex', '排列', '分组与聚类|分组|聚类',
    ],
    '搜索与构造': [
        '搜索|遍历', '深度优先搜索|dfs', '广度优先搜索|BFS', '网格搜索', '记忆化搜索', '搜索与剪枝|剪枝',
        '折半搜索|折半搜索 meet in the middle', '启发式搜索', '模拟退火', '构造|排列重建', '分类讨论', '随机化',
        '思维|Ad-hoc|结构观察|方案比较', '等价变换',
    ],
    '动态规划': [
        '线性DP|线性 DP', '背包', '区间DP|区间 DP', '树形DP|树形 DP|树形动态规划',
        '状态压缩DP|状压 DP', '数位DP|数位 DP', '动态规划优化|单调性DP', '动态DP|动态 DP',
    ],
    '数据结构': [
        '栈', '队列', '堆与优先队列|堆|优先队列', '单调栈', '单调队列', '链表', '哈希表',
        '树状数组', '线段树', '线段树合并', '可持久化线段树', '并查集', '带权并查集', '可撤销并查集',
        'ST表|ST 表', '平衡树|全局平衡二叉树', '树套树', '动态树|动态树 LCT', '分块', '莫队', '笛卡尔树',
        '区间查询|区间最值|二区间合并（猫树分治）', '区间更新|动态维护',
    ],
    '图与树': [
        '图论|图结构|图论建模', '图遍历|图的可达性', '连通性|图的连通性|连通块|动态连通性',
        '最短路|Dijkstra|SPFA|Floyd 算法|负权边', '最小生成树|生成树', '拓扑排序', '二分图',
        '网络流|费用流|最小割', '双连通分量|Tarjan', '2-SAT', '欧拉路径', '树论|树形结构|树形数据结构|树结构',
        '树的遍历|DFS序列', '树的直径', '树上路径', '最近公共祖先|最近公共祖先 LCA', '树链剖分', '树上启发式合并', '基环树|仙人掌',
        '网格图', '平面图', '最小平均权环',
    ],
    '数学与数论': [
        '数学|数学公式|代数运算', '数论', '整除性|同余|取模', '最大公约数|最大公约数 gcd|欧几里得算法',
        '最小公倍数', '素数判定|素数判断', '素数筛|线性筛法', '质因数分解', '快速幂', '逆元', '不定方程',
        '中国剩余定理|中国剩余定理 CRT|扩展中国剩余定理', '位运算|bitmask|bitset|异或', '高精度', '线性代数|矩阵乘法|向量点积',
        '奇偶性', '方程|二次方程|线性方程', '数列|等差数列|Fibonacci数列', '原根', '积性函数',
        '求和变换|望远镜求和|调和级数', '群论', '整数规划',
    ],
    '组合、概率与几何': [
        '计算几何|曼哈顿距离', '运动学', '组合数学|组合计数|排列组合|乘法原理', '容斥原理', '概率与期望|期望', '博弈论|尼姆博弈',
        '生成函数', '拉格朗日插值法', 'Lucas定理', 'Dilworth定理|Dilworth 定理', '数学归纳法',
    ],
    '字符串': [
        '字符处理|字符串（入门）', '字符串匹配', 'KMP|KMP 算法', '字典树|Trie树|字典树 Trie',
        'AC自动机|AC 自动机', 'Z函数|Z 函数', '回文串|回文', '括号序列', '子序列', '表达式解析|表达式|字符串解析',
        '字符串哈希|Hashing', '游程编码', '信息编码',
    ],
    '题目类型': ['普通编程题', '交互题', '通信题', '客观题'],
};

const prefixes: Record<string, string> = {
    '周赛': 'ZS', '月赛': 'YS', 'CWNU算协挑战赛': 'CAAC', 'XCPC与ACM赛事': 'XCPC',
    '团体程序设计天梯赛': 'GPLT', '蓝桥杯': 'LQB', '杭电多校': 'HD', '算法培训营': 'PX',
    'CSP-J': 'CSPJ', 'CSP-S': 'CSPS', NOIP: 'NOIP',
};
['一','二','三','四','五','六','七','八'].forEach((grade,i) => { prefixes[`GESP${grade}级`] = `GESP0${i+1}`; });
const types: Record<string, string> = { '交互题': 'interactive', '通信题': 'communication', '客观题': 'objective' };
const nonstandard = /^\s*type:\s*['"]?(?:interactive|communication|objective|submit_answer|remote_judge)\b/m;
const matchers = new Map<string, any>();
// Preserve bookmarked category searches after unifying equivalent stored tag names.
const renamedTags: Record<string, string> = {
    '线性 DP': '线性DP', '树形 DP': '树形DP', '树形动态规划': '树形DP', '区间 DP': '区间DP',
    '数位 DP': '数位DP', '状压 DP': '状态压缩DP', '动态 DP': '动态DP', '双指针 two-pointer': '双指针',
    '双指针扫描': '双指针', '最大公约数 gcd': '最大公约数', '最近公共祖先 LCA': '最近公共祖先',
    '素数判断': '素数判定', '字典树 Trie': '字典树', 'Trie树': '字典树', 'KMP 算法': 'KMP',
    'AC 自动机': 'AC自动机', 'Z 函数': 'Z函数', 'ST 表': 'ST表', dfs: '深度优先搜索',
    BFS: '广度优先搜索', '中国剩余定理 CRT': '中国剩余定理', '天梯赛': '团体程序设计天梯赛', '挑战赛': 'CWNU算协挑战赛',
};
export const practiceCategories: Record<string, string[]> = {};
for (const [group, rows] of Object.entries(groups)) {
    const members: any[] = [{ tag: group }];
    practiceCategories[group] = [];
    for (const row of rows) {
        const tags = row.split('|');
        const label = tags[0];
        let clause: any = { tag: { $in: tags } };
        if (prefixes[label]) clause = { $or: [clause, { pid: new RegExp(`^${prefixes[label]}[0-9]`) }] };
        if (types[label]) clause = { config: new RegExp(`^\\s*type:\\s*['"]?${types[label]}\\b`, 'm') };
        if (label === '普通编程题') clause = { config: { $not: nonstandard } };
        practiceCategories[group].push(label);
        members.push(clause);
        matchers.set(label, clause);
    }
    matchers.set(group, { $or: members });
}

export function expandPracticeCategories(query: any) {
    if (!Array.isArray(query.$and)) return;
    query.$and = query.$and.map((item: any) => {
        if (Object.keys(item).length !== 1 || typeof item.tag !== 'string') return item;
        return matchers.get(renamedTags[item.tag] || item.tag) || item;
    });
}
