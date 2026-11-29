/**
 * score-visibility
 *
 * 为「比赛 / 作业」提供成绩展示控制：
 *
 * - 作业（homework）可设置：
 *   - showScore（是否展示成绩）：在提交页面与成绩表中隐藏所有分数；
 *   - showCorrectness（提交后是否能够看见是否正确）：隐藏提交的判题结果
 *     （提交页面显示“已提交”，不再显示 AC/WA 等状态）；
 *   - autoHide（自动隐藏题目）：作业未结束时把题目设为隐藏（学生看不到
 *     题目、也无法直接访问），作业结束（延迟日期 endAt）后自动恢复显示；
 * - 比赛与作业均可设置：
 *   - showObjectiveScore（客观题是否显示成绩）：在提交页面与成绩表中隐藏
 *     客观题（config.type === 'objective'）的得分，成绩表的总成绩同步扣除
 *     客观题得分，并在成绩表页面给出提示。
 *
 * 以上设置均同时作用于「提交页面」与「成绩表页面」；作业的 showScore 还会
 * 作用于提交详情页（record detail）。所有隐藏只针对普通参与者，作业/比赛的
 * 创建者与拥有“查看隐藏成绩表”权限的管理员始终可见完整数据（含全部得分）；
 * 管理员还可以在排行榜页面通过「查看最终排行榜」开关，随时切换到与选手一致
 * 的视图（cookie final_scoreboard 记忆选择，适用于所有赛制与作业）。
 * 比赛 / 作业结束后（作业指延迟日期 endAt 后），成绩公开，所有用户（含学生）
 * 都看到完整排行榜与完整成绩，隐藏设置不再生效。
 *
 * 实现方式（不改动 Hydro 核心代码，且不依赖任何 handler 类名/路径，
 * 兼容不同 hydrooj 版本）：
 * - 通过 handler/after 通用事件：
 *   - 编辑表单提交（operation=update）时把新设置写入比赛/作业文档；
 *   - 按响应体结构识别成绩表（rows/pdict）、提交页面（psdict/pdict）、
 *     提交详情页（rdoc/pdoc）并做数据脱敏；
 * - 替换 homework 规则的 showSelfRecord / showRecord，实现 showCorrectness；
 * - 包装 scoreboard 的 html / csv / ghost 导出视图：隐藏生效时拒绝普通参与者
 *   导出，避免通过导出泄露分数。
 */

import {
    Context, ContestModel, ContestScoreboardHiddenError, Handler, PERM,
    PRIV, ProblemModel, ScheduleModel, STATUS, Types,
} from 'hydrooj';
import type { ScoreboardNode, ScoreboardRow, Tdoc } from 'hydrooj/src/interface';

/** 本插件存储于 Tdoc 上的设置字段 */
interface ScoreVisibilitySettings {
    showScore?: boolean;
    showCorrectness?: boolean;
    showObjectiveScore?: boolean;
    /** 作业：自动隐藏题目（比赛用核心内置的 autoHide，不在此处理） */
    autoHide?: boolean;
}
type TdocWithSettings = Tdoc & ScoreVisibilitySettings;

/** 作业 autoHide 定时任务的 subType（worker 按 subType 分发，不影响核心的 contest 任务） */
const SCORE_VIS_SCHEDULE = 'score-visibility-homework';

const sv = (tdoc: Tdoc): TdocWithSettings => tdoc as TdocWithSettings;
const isObjective = (pdoc: any) => !!pdoc?.config && typeof pdoc.config === 'object' && pdoc.config.type === 'objective';

/** 获取 ContestModel：优先使用核心全局注册（版本无关），回退到 hydrooj 导出 */
function getContestModel(): any {
    return (globalThis as any).Hydro?.model?.contest || ContestModel;
}

/** 获取 ProblemModel（版本无关，同 getContestModel 策略） */
function getProblemModel(): any {
    return (globalThis as any).Hydro?.model?.problem || ProblemModel;
}

/** 获取 ScheduleModel（版本无关，同 getContestModel 策略） */
function getScheduleModel(): any {
    return (globalThis as any).Hydro?.model?.schedule || ScheduleModel;
}

/** 创建者/拥有隐藏成绩表权限的管理员不受隐藏限制 */
function isAdmin(h: Handler, tdoc: Tdoc): boolean {
    if (h.user.own(tdoc)) return true;
    return tdoc.rule === 'homework'
        ? h.user.hasPerm(PERM.PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD)
        : h.user.hasPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
}

/** 同 isAdmin，但接收 applyProjection 传入的 user 参数（非 handler） */
function isAdminUser(user: any, tdoc: Tdoc): boolean {
    if (!user) return false;
    if (typeof user.own === 'function' && user.own(tdoc)) return true;
    return tdoc.rule === 'homework'
        ? user.hasPerm(PERM.PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD)
        : user.hasPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
}

/**
 * 能否管理作业（设置题目分数等）：
 * 超级管理员，或拥有编辑作业权限（own / PERM_EDIT_HOMEWORK /
 * PERM_EDIT_HOMEWORK_SELF / 新建时 PERM_CREATE_HOMEWORK）。
 */
function canManageHomework(h: Handler, tdoc: Tdoc | undefined): boolean {
    // PRIV 可能未从 hydrooj 导出（版本差异），安全回退：PRIV_ADMIN 标准值为 1
    const privAdmin = (PRIV as any)?.PRIV_ADMIN;
    if (privAdmin !== undefined && typeof h.user.hasPriv === 'function' && h.user.hasPriv(privAdmin)) return true;
    if (tdoc && typeof h.user.own === 'function' && h.user.own(tdoc)) return true;
    if (h.user.hasPerm(PERM.PERM_EDIT_HOMEWORK)) return true;
    if (h.user.hasPerm(PERM.PERM_EDIT_HOMEWORK_SELF)) return true;
    if (!tdoc && h.user.hasPerm(PERM.PERM_CREATE_HOMEWORK)) return true;
    return false;
}

/**
 * 客观题 pid 的同步判断缓存（applyProjection 是同步函数，无法查库）。
 * key 为 `${domainId}:${pid}`，由 fillObjectiveCache 异步填充；
 * 未命中时不隐藏（保守，避免误伤编程题），下次请求命中后生效。
 */
const objectivePidCache = new Map<string, boolean>();

/** 填充客观题缓存（幂等，只查缺失的 pid） */
async function fillObjectiveCache(domainId: string | undefined, pids: number[] | undefined): Promise<void> {
    if (!domainId || !pids?.length) return;
    const miss = pids.filter((pid) => !objectivePidCache.has(`${domainId}:${pid}`));
    if (!miss.length) return;
    let pdict: any = {};
    try {
        pdict = await getProblemModel().getList(domainId, miss, true, false);
    } catch (e) {
        return;
    }
    for (const pid of miss) {
        objectivePidCache.set(`${domainId}:${pid}`, !!isObjective(pdict[pid]));
    }
}

/** 作业隐藏生效时，对提交记录 rdoc 做投影（页面渲染与 WebSocket 推送前都会调用） */
function maskRdocForVisibility(tdoc: Tdoc, rdoc: any): any {
    if (!rdoc || typeof rdoc !== 'object') return rdoc;
    if (isEnded(tdoc)) return rdoc; // 结束后成绩公开
    if (sv(tdoc).showScore === false) return maskObjectiveRecord(rdoc);
    if (sv(tdoc).showObjectiveScore === false) {
        const key = `${rdoc.domainId}:${rdoc.pid}`;
        if (objectivePidCache.get(key)) return maskObjectiveRecord(rdoc);
    }
    return rdoc;
}

/** 作业是否隐藏全部成绩 */
function hideAllScore(tdoc: Tdoc): boolean {
    return tdoc.rule === 'homework' && sv(tdoc).showScore === false;
}

/** 比赛/作业是否隐藏客观题成绩 */
function hideObjectiveScore(tdoc: Tdoc): boolean {
    return sv(tdoc).showObjectiveScore === false;
}

/**
 * 比赛/作业是否已结束（成绩定型、公开）。
 * - 比赛：endAt 之后；
 * - 作业：延迟日期（endAt，即惩罚截止 + 延期天数）之后。
 * 结束后所有用户（含学生）都看到完整成绩，隐藏设置不再生效。
 */
function isEnded(tdoc: Tdoc, now: Date = new Date()): boolean {
    return now.getTime() >= new Date(tdoc.endAt).getTime();
}

/** 读取管理员“查看最终排行榜”偏好：cookie 或查询参数，任一为 '0' 即选手视图 */
function wantsFinalScoreboard(h: Handler): boolean {
    const cookieVal = h.request?.cookies?.get?.('final_scoreboard');
    const queryVal = h.args?.finalScoreboard;
    return cookieVal !== '0' && queryVal !== '0' && queryVal !== 'false';
}

/**
 * 单个客观题对总成绩的贡献。
 * - 作业（homework）：单元格格式为 “罚分[/原始分]\n用时”，计入总成绩的是罚分
 *   （已含题目权重与超时系数），直接从单元格第一行解析；
 * - OI 系规则（oi/ioi/ledo/strictioi）：单元格的 score 为原始分（0-100），
 *   需乘上题目权重；records 单元格取计入比赛成绩的第一条记录。
 */
function scoreContribution(tdoc: Tdoc, cell: ScoreboardNode, hdr: ScoreboardNode): number {
    const pid = hdr?.raw;
    const weight = pid != null ? ((tdoc.score?.[pid] || 100) / 100) : 1;
    if (tdoc.rule === 'homework') {
        const firstLine = String(cell.value ?? '').split('\n')[0] || '';
        return parseFloat(firstLine.split('/')[0].trim()) || 0;
    }
    if (cell.type === 'records') {
        return (cell.raw?.[0]?.score || 0) * weight;
    }
    return (cell.score || 0) * weight;
}

/**
 * 对成绩表行数据做脱敏。
 * rows[0] 为表头，其余为数据行；数据行与表头按列索引对齐。
 * 隐藏客观题得分时，总成绩列同时扣除客观题得分。
 */
function sanitizeScoreboard(
    tdoc: Tdoc,
    rows: ScoreboardRow[],
    pdict: Record<number, any>,
    translate: (key: string) => string,
): void {
    if (!rows?.length) return;
    const header = rows[0] || [];
    const hideAll = hideAllScore(tdoc);
    const hideObjective = hideObjectiveScore(tdoc);
    if (!hideAll && !hideObjective) return;

    // 导出视图中的 “Original Score” 列（表头 value 为翻译后的文案）
    const originalScoreLabel = translate('Original Score');

    // 隐藏整列（作业隐藏全部成绩时）：总分列、导出视图中的原始分列
    const isTotalColumn = (h: ScoreboardNode | undefined): boolean =>
        !!h && hideAll && (h.type === 'total_score' || (h.type === 'string' && h.value === originalScoreLabel));
    // 需要隐藏分数的客观题列：仅隐藏得分，作业规则下保留用时
    const isObjectiveColumn = (h: ScoreboardNode | undefined): boolean =>
        !!h && hideObjective && h.type === 'problem' && h.raw != null && isObjective(pdict[h.raw]);

    // 总成绩列：隐藏客观题得分时，把客观题得分从总成绩中扣除
    const totalColIndex = hideObjective ? header.findIndex((h) => h?.type === 'total_score') : -1;

    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;

        // 第一遍：在清空单元格之前，累计所有客观题对总成绩的贡献
        let objectiveTotal = 0;
        if (hideObjective) {
            for (let j = 0; j < row.length; j++) {
                const cell = row[j];
                const hdr = header[j];
                if (!cell || !isObjectiveColumn(hdr)) continue;
                if (cell.type !== 'record' && cell.type !== 'records') continue;
                objectiveTotal += scoreContribution(tdoc, cell, hdr);
            }
        }

        // 第二遍：总成绩扣除客观题得分（须先于隐藏单元格执行）
        if (hideObjective && objectiveTotal > 0 && totalColIndex >= 0 && totalColIndex < row.length) {
            const totalCell = row[totalColIndex];
            if (totalCell) {
                const current = parseFloat(String(totalCell.value ?? '')) || 0;
                totalCell.value = Math.round((current - objectiveTotal) * 100) / 100;
            }
        }

        // 第三遍：隐藏单元格
        for (let j = 0; j < row.length; j++) {
            const cell = row[j] as ScoreboardNode;
            const hdr = header[j];
            if (!cell) continue;
            if (isTotalColumn(hdr)) {
                cell.value = '';
                cell.raw = null as any;
                cell.score = undefined as any;
                cell.hover = undefined as any;
                continue;
            }
            if (cell.type !== 'record' && cell.type !== 'records') continue;
            if (!hideAll && !isObjectiveColumn(hdr)) continue;
            if (tdoc.rule === 'homework' && typeof cell.value === 'string' && cell.value.includes('\n')) {
                // 作业的单元格格式为 “分数\n用时”，隐藏分数但保留用时
                cell.value = cell.value.split('\n').pop() || '-';
            } else {
                cell.value = '-';
            }
            if (cell.type === 'records') cell.type = 'record';
            cell.raw = null as any;
            cell.score = undefined as any;
            cell.hover = undefined as any;
        }
    }
    // 隐藏整列的表头文案一并清空，避免空列残留 “Score” 字样
    for (let j = 0; j < header.length; j++) {
        if (isTotalColumn(header[j])) header[j].value = '';
    }
}

/** 作业是否设置了题目权重（存在非 100 的分数） */
function hasScoreWeight(tdoc: Tdoc): boolean {
    const score = sv(tdoc).score as Record<number, number> | undefined;
    return !!score && Object.keys(score).some((k) => score[+k] !== undefined && score[+k] !== 100);
}

/**
 * 计算题目的原始满分：
 * - 客观题（objective）：answers 各答案分数之和；
 * - 其他：subtasks（取 subtask.score，缺省时用其 cases 分数和）或
 *   平铺 cases 的 score 之和；
 * - 无法确定时回退 100。
 */
function problemFullScore(pdoc: any): number {
    const cfg = pdoc?.config;
    if (!cfg || typeof cfg !== 'object') return 100;
    let sum = 0;
    if (cfg.type === 'objective') {
        for (const k of Object.keys(cfg.answers || {})) {
            const v = cfg.answers[k];
            if (Array.isArray(v) && typeof v[1] === 'number') sum += v[1];
        }
        return sum || 100;
    }
    for (const st of cfg.subtasks || []) {
        if (st.score) sum += st.score;
        else for (const c of st.cases || []) sum += c.score || 0;
    }
    if (!(cfg.subtasks || []).length) {
        for (const c of cfg.cases || []) sum += c.score || 0;
    }
    return sum || 100;
}

/**
 * 作业成绩表调整：
 * - 每题显示 = 原始分 × 权重/100（仅有权重时替换 value 分数部分，
 *   保留“\n提交时间”）；
 * - 每题取色字段 score 改为“得分率”（原始分 / 题目原始满分 × 100，
 *   满分从题目 config 计算、回退 100），使颜色按得分率分档
 *   （100% 深绿 / ≥75% 浅绿 / ≥50% 浅浅绿 / ≥25% 浅黄 / <25% 红）；
 * - 总成绩列在“有权重”时改为各题折合分之和，并去掉“Original score”提示。
 */
function adjustScoreboardWeights(tdoc: Tdoc, rows: ScoreboardRow[], pdict?: any): void {
    if (!rows?.length) return;
    const hasWeight = hasScoreWeight(tdoc);
    const header = rows[0] || [];
    const problemIdxs: number[] = [];
    let totalIdx = -1;
    for (let j = 0; j < header.length; j++) {
        const hdr = header[j] as ScoreboardNode;
        if (!hdr) continue;
        if (hdr.type === 'total_score') totalIdx = j;
        else if (hdr.type === 'problem') problemIdxs.push(j);
    }
    if (!problemIdxs.length) return;
    for (let i = 1; i < rows.length; i++) {
        const row = rows[i] as ScoreboardNode[];
        if (!row) continue;
        let total = 0;
        for (const j of problemIdxs) {
            const hdr = header[j] as ScoreboardNode;
            const cell = row[j];
            if (!cell) continue;
            const pid = hdr.raw as number;
            const rate = pid != null ? ((tdoc.score?.[pid] || 100) / 100) : 1;
            const lines = String(cell.value ?? '').split('\n');
            const firstLine = lines[0] || '';
            const cellScore = (cell as any).score;
            let shown: number;
            if (typeof cellScore === 'number' && cellScore > 0 && rate !== 1) {
                // 有权重：折合显示 = 原始分 × 权重/100，保留提交时间
                shown = Math.round(cellScore * rate * 100) / 100;
                lines[0] = shown as any;
                cell.value = lines.join('\n');
            } else {
                shown = parseFloat(firstLine) || 0;
            }
            // 得分率 = 原始分 / 题目原始满分 × 100（rate 不影响得分率）；
            // 无 cell.score 时用显示分 /（满分×权重）近似。
            const full = problemFullScore(pdict?.[pid]);
            if (typeof cellScore === 'number') {
                (cell as any).score = full > 0
                    ? Math.min(Math.round((cellScore / full) * 100), 100)
                    : 0;
            } else {
                const full2 = full * rate;
                (cell as any).score = full2 > 0
                    ? Math.min(Math.round((shown / full2) * 100), 100)
                    : 0;
            }
            total += shown;
        }
        // 仅有权重时把总成绩改为各题折合分之和（无权重保持核心原始总分）
        if (hasWeight && totalIdx >= 0 && row[totalIdx]) {
            row[totalIdx].value = Math.round(total * 100) / 100;
            delete row[totalIdx].hover; // 去掉 “Original score: xxx”
        }
    }
}

/**
 * 对提交页面（作业/比赛题单）数据做脱敏：psdict / rdict / rdocs。
 * - 「展示成绩」关闭（showScore=关，仅作业）：所有题的提交连对错一起隐藏
 *   （状态改为“已提交”，测试点详情、分数、用时内存均不可见）；
 * - 客观题成绩关闭（showObjectiveScore=关，作业/比赛）：仅客观题的提交
 *   连对错一起隐藏；编程题等其余题目不受影响。
 */
function sanitizeSubmission(h: Handler, tdoc: Tdoc): void {
    const body: any = h.response.body;
    if (!body || !body.pdict || !body.psdict) return;
    if (isAdmin(h, tdoc)) return;
    const hideAll = hideAllScore(tdoc);
    const hideObjective = hideObjectiveScore(tdoc);
    if (!hideAll && !hideObjective) return;
    for (const pidStr of Object.keys(body.psdict)) {
        const detail = body.psdict[pidStr];
        if (!detail) continue;
        const isObj = hideObjective && isObjective(body.pdict[pidStr]);
        if (!hideAll && !isObj) continue;
        maskObjectiveSummary(detail);
        const rid = detail.rid;
        if (rid && body.rdict?.[rid]) maskObjectiveRecord(body.rdict[rid]);
    }
    for (const rdoc of body.rdocs || []) {
        const isObj = hideObjective && isObjective(body.pdict[rdoc.pid]);
        if (hideAll || isObj) maskObjectiveRecord(rdoc);
    }
}

/** 客观题提交记录的完整隐藏：对错与得分均不可见（状态显示为“已提交”）。
 *  注意：必须返回 rdoc —— applyProjection 依赖返回值（返回 undefined
 *  会把 record_main 的 rdocs 元素变成 undefined，导致渲染/后续访问报错）。 */
function maskObjectiveRecord(rdoc: any): any {
    if (!rdoc || typeof rdoc !== 'object') return rdoc;
    rdoc.status = (STATUS as any)?.STATUS_SUBMITTED ?? 0;
    delete rdoc.score;
    rdoc.testCases = [];
    delete rdoc.subtasks;
    rdoc.judgeTexts = [];
    rdoc.compilerTexts = [];
    delete rdoc.progress;
    delete rdoc.time;
    delete rdoc.memory;
    return rdoc;
}

/** 客观题提交摘要（题单 psdict 条目）的隐藏：删分数、状态改为“已提交” */
function maskObjectiveSummary(detail: any): any {
    if (!detail || typeof detail !== 'object') return detail;
    delete detail.score;
    detail.status = (STATUS as any)?.STATUS_SUBMITTED ?? 0;
    return detail;
}

/**
 * 对提交详情页（record_detail）数据做脱敏。
 * - 「展示成绩」关闭（showScore=关，仅作业）：该题提交连对错一起隐藏
 *   （状态显示为“已提交”，测试点详情、分数、用时内存均不可见）；
 * - 客观题成绩关闭（showObjectiveScore=关，作业/比赛）：仅客观题的提交
 *   连对错一起隐藏；编程题等其余题目不受影响。
 */
function sanitizeRecordDetail(h: Handler, tdoc: Tdoc): void {
    const body: any = h.response.body;
    if (!body || !body.rdoc) return;
    if (isAdmin(h, tdoc)) return;
    const isObj = isObjective(body.pdoc);
    if (hideAllScore(tdoc) || (hideObjectiveScore(tdoc) && isObj)) {
        maskObjectiveRecord(body.rdoc);
    }
}

/**
 * 把字符串 tid 转换为 ObjectId。
 * 不直接依赖 hydrooj 是否导出 ObjectId 类（旧版本可能没有），
 * 而是使用装饰器系统核心的 Types.ObjectId 转换器（任何版本都有）。
 */
function toObjectId(v: any): any {
    if (v && typeof v === 'object') return v; // 已是 ObjectId（如 response.body.tid）
    return (Types.ObjectId as readonly any[])[0](v);
}

/** 把编辑表单提交的新设置写入 tdoc */
async function saveSettings(h: Handler, isHomework: boolean): Promise<void> {
    try {
        const rawTid = h.args.tid || h.response.body?.tid;
        if (!rawTid) return;
        // 注意：h.args.tid 来自路由参数，是字符串而非 ObjectId，
        // 直接传给 ContestModel.edit 会因 _id 类型不匹配而查不到文档，
        // 必须显式转换为 ObjectId。
        const tid = toObjectId(rawTid);
        const $set: Partial<ScoreVisibilitySettings> = {};
        if (isHomework) {
            // 「展示成绩」为合并开关：同时控制分数与判题结果（对错）的展示
            $set.showScore = !!h.args.showScore;
            $set.showCorrectness = !!h.args.showScore; // 兼容字段，与 showScore 同步
            $set.showObjectiveScore = !!h.args.showObjectiveScore;
            // autoHide（自动隐藏题目）需要题目编辑权限；无权限视为未勾选
            $set.autoHide = !!(h.user.hasPerm(PERM.PERM_EDIT_PROBLEM) && h.args.autoHide);
            // 题目分数设置（权重）：仅超级管理员 / 编辑作业权限可操作。
            // 模板输入框 name="score_{pid}"（默认 100）；只保存非 100 的稀疏值，
            // 全部为 100 时写空对象（清除旧权重）。
            if (canManageHomework(h, h.tdoc)) {
                const pids = String(h.args.pids || '').replace(/，/g, ',').split(',').map((i) => +i).filter((i) => i);
                if (pids.length) {
                    const score: Record<number, number> = {};
                    let hasScoreInput = false;
                    for (const pid of pids) {
                        const raw = h.args[`score_${pid}`];
                        if (raw === undefined || raw === null || raw === '') continue;
                        hasScoreInput = true;
                        const n = Math.round(Number(raw));
                        if (Number.isFinite(n) && n > 0 && n !== 100) score[pid] = n;
                    }
                    if (hasScoreInput) $set.score = score as any;
                }
            }
        } else {
            $set.showObjectiveScore = !!h.args.showObjectiveScore;
        }
        if (Object.keys($set).length) {
            await getContestModel().edit(h.domain?._id, tid, $set);
            h.ctx.logger.info('[score-visibility] saved settings %o for %s', $set, tid.toHexString());
            // 题目分数变化后重算成绩
            if (isHomework && 'score' in $set) {
                await getContestModel().recalcStatus(h.domain?._id, tid).catch(() => { /* 忽略 */ });
            }
        }
        // 作业 autoHide：勾选（且有权）→ 隐藏题目并调度结束后自动恢复；
        // 取消勾选 → 清理旧定时任务（已隐藏的题目保持现状，由管理员手动处理）。
        if (isHomework) {
            if (h.user.hasPerm(PERM.PERM_EDIT_PROBLEM) && h.args.autoHide) {
                await scheduleHomeworkAutoHide(h, tid);
            } else {
                await getScheduleModel().deleteMany({
                    type: 'schedule', subType: SCORE_VIS_SCHEDULE,
                    domainId: h.domain?._id, tid,
                });
            }
        }
    } catch (e) {
        h.ctx.logger.error('[score-visibility] failed to save settings: %o', e);
    }
}

/**
 * 作业 autoHide：把作业题目设为隐藏，并注册定时任务在延迟日期（endAt）后自动恢复。
 * tdoc 需要已保存（新建作业时 response.body.tid 为新增文档的 id，可直接读取最新文档）。
 */
async function scheduleHomeworkAutoHide(h: Handler, tid: any): Promise<void> {
    const domainId = h.domain?._id;
    if (!domainId) return;
    const tdoc = await getContestModel().get(domainId, tid);
    if (!tdoc || tdoc.rule !== 'homework') return;
    // 先清理旧任务（避免重复调度；也覆盖 endAt / pids 变更的场景）
    await getScheduleModel().deleteMany({
        type: 'schedule', subType: SCORE_VIS_SCHEDULE, domainId, tid,
    });
    if (!sv(tdoc).autoHide || isEnded(tdoc)) return; // 未勾选或已结束：不再隐藏
    const pids = (tdoc.pids || []).filter((pid: unknown) => typeof pid === 'number');
    if (pids.length) {
        await Promise.all(pids.map((pid: number) => getProblemModel().edit(domainId, pid, { hidden: true })));
        h.ctx.logger.info('[score-visibility] hidden %d problem(s) for homework %s', pids.length, tdoc.docId);
    }
    const endAt = new Date(tdoc.endAt);
    await getScheduleModel().add({
        type: 'schedule', subType: SCORE_VIS_SCHEDULE,
        domainId, tid, executeAfter: endAt,
    });
    h.ctx.logger.info('[score-visibility] scheduled unhide for homework %s at %s', tdoc.docId, endAt.toISOString());
}

/**
 * 惰性兜底：作业已结束且 autoHide 时，检查题目隐藏状态并恢复，
 * 防止定时任务错过（服务器停机 / endAt 变更等）导致题目一直隐藏。
 * 幂等：全部可见时不产生写操作。
 */
async function lazyUnhideHomework(h: Handler, tdoc: Tdoc): Promise<void> {
    const domainId = h.domain?._id;
    const pids = (tdoc.pids || []).filter((pid: unknown) => typeof pid === 'number');
    if (!domainId || !pids.length) return;
    let pdict: any;
    try {
        pdict = await getProblemModel().getList(domainId, pids, true, false);
    } catch (e) {
        return;
    }
    const hiddenPids = pids.filter((pid: number) => !!pdict[pid]?.hidden);
    if (!hiddenPids.length) return;
    await Promise.all(hiddenPids.map((pid: number) => getProblemModel().edit(domainId, pid, { hidden: false })));
    h.ctx.logger.info('[score-visibility] lazy unhide %o for homework %s', hiddenPids, tdoc.docId);
}

export async function apply(ctx: Context) {
    ctx.logger.info('[score-visibility] plugin loaded');

    // 0. 作业 autoHide 定时任务：作业结束后自动恢复题目显示。
    //    worker 按任务 subType 分发，使用独立 subType，不覆盖核心的 contest 任务。
    await ctx.inject(['worker'], (c: any) => {
        if (c.worker?.handlers?.[SCORE_VIS_SCHEDULE]) return;
        c.worker.addHandler(SCORE_VIS_SCHEDULE, async (task: any) => {
            const tdoc = await getContestModel().get(task.domainId, task.tid);
            if (!tdoc || tdoc.rule !== 'homework') return;
            if (!sv(tdoc).autoHide) return; // 已取消 autoHide：不解除，保持现状
            if (!isEnded(tdoc)) {
                // endAt 被推迟：按最新时间重新调度
                await getScheduleModel().add({
                    ...task, executeAfter: new Date(tdoc.endAt),
                });
                return;
            }
            const pids = (tdoc.pids || []).filter((pid: unknown) => typeof pid === 'number');
            if (!pids.length) return;
            await Promise.all(pids.map((pid: number) => getProblemModel().edit(task.domainId, pid, { hidden: false })));
            ctx.logger.info('[score-visibility] unhidden %d problem(s) for homework %s (scheduled)', pids.length, tdoc.docId);
        });
    });

    // 1. 提交后是否展示成绩（作业）：替换 homework 规则的
    //    showSelfRecord / showRecord，使 canShowSelfRecord / canShowRecord
    //    对普通参与者返回 false（管理员不受影响）。
    //    与「展示成绩」为同一个开关（showScore）：关闭时提交列表/题单显示
    //    “已提交”，不显示对错；提交详情页不显示判题结果。
    //    同时影响提交页面（显示“已提交”）、成绩表链接与提交详情页。
    const homeworkRule = getContestModel()?.RULES?.homework as any;
    if (homeworkRule && !homeworkRule.__scoreVisibilityPatched) {
        homeworkRule.__scoreVisibilityPatched = true;
        const originalShowSelfRecord = homeworkRule.showSelfRecord;
        const originalShowRecord = homeworkRule.showRecord;
        const originalApplyProjection = homeworkRule._originalRule?.applyProjection
            || ((_tdoc: Tdoc, rdoc: any) => rdoc);
        homeworkRule.showSelfRecord = function (tdoc: Tdoc, now: Date) {
            if (isEnded(tdoc, now)) return true; // 作业结束后成绩公开
            if (sv(tdoc).showScore === false) return false;
            return originalShowSelfRecord.call(this, tdoc, now);
        };
        homeworkRule.showRecord = function (tdoc: Tdoc, now: Date) {
            if (isEnded(tdoc, now)) return true; // 作业结束后成绩公开
            if (sv(tdoc).showScore === false) return false;
            return originalShowRecord.call(this, tdoc, now);
        };
        // 关键：替换 homework 规则的 applyProjection。核心在页面渲染
        // （record_main / record_detail / 题单）与 WebSocket 推送
        // （record-conn / record-detail-conn）前都会调用它——
        // 这里做脱敏，才能在“渲染/推送之前”生效（通用 handler/after
        // 事件修改 body 不保证在渲染前，且 WebSocket 推送不经过它）。
        homeworkRule.applyProjection = function (tdoc: Tdoc, rdoc: any, user: any) {
            const result = originalApplyProjection.call(this, tdoc, rdoc, user);
            if (isAdminUser(user, tdoc)) return result;
            return maskRdocForVisibility(tdoc, result);
        };
    }

    // 2. handler/after 通用事件（版本无关，不依赖 handler 类名）：
    //    - 编辑表单提交（operation=update）时保存新设置；
    //    - 按响应体结构识别成绩表 / 提交页面 / 提交详情页并脱敏。
    ctx.on('handler/after', async (h: Handler) => {
        const body: any = h.response.body;
        if (!body) return;
        const tdoc: Tdoc | undefined = h.tdoc;

        // 2.1 保存设置：作业/比赛编辑表单提交（operation=update）
        if (h.args?.operation === 'update' && (h.args.tid || body.tid)) {
            const isHomework = tdoc?.rule === 'homework'
                || (h.request?.path || '').includes('/homework/');
            await saveSettings(h, isHomework);
        }

        if (!tdoc) return;

        // 2.1.5 客观题缓存填充（applyProjection 同步判断需要；幂等）
        // 注意：handler/after 可能在渲染后触发，但缓存填充是副作用，
        // 对后续请求（含 WebSocket 推送）生效。
        if (tdoc.rule === 'homework' && sv(tdoc).showObjectiveScore === false && !isEnded(tdoc)) {
            await fillObjectiveCache(h.domain?._id, tdoc.pids || []);
        }

        // 2.2 惰性兜底：作业已结束且 autoHide 时，恢复仍被隐藏的题目
        if (tdoc.rule === 'homework' && sv(tdoc).autoHide && isEnded(tdoc)) {
            await lazyUnhideHomework(h, tdoc);
        }

        // 2.3 成绩表页面：先注入模板变量（模板内不做日期运算——
        //     nunjucks 表达式不支持 new Date(...)，所有计算放在服务器端），
        //     再按“是否结束 / 管理员开关”决定脱敏。
        if (body.rows && body.pdict && Array.isArray(body.rows) && body.rows.length) {
            // 成绩表页面（默认视图 / pjax）
            // 注意：不能通过给 ContestModel.getScoreboard 赋值来替换函数——
            // 模块导出属性是 esbuild 生成的只读 getter，赋值会静默失败；
            // 因此直接在响应体里修改 rows。
            body.ended = isEnded(tdoc); // 比赛/作业结束后成绩公开，所有用户看完整榜
            body.hidingActive = !body.ended && (hideAllScore(tdoc) || hideObjectiveScore(tdoc));
            body.finalScoreboard = wantsFinalScoreboard(h);
            body.isAdmin = isAdmin(h, tdoc);
            // 作业题目权重折合：每题按权重显示折合分、总成绩改为各题折合分之和、
            // 去掉“Original score”原始分提示（设 30 → 该题得分按 30% 显示）
            const hasWeight = tdoc.rule === 'homework' && hasScoreWeight(tdoc);
            if (tdoc.rule === 'homework') {
                // 确保 pdict 含题目 config（成绩表的 pdict 可能不含 config，
                // 而计算“真实满分”需要 config）——缺失时补查。
                let fullPdict: any = body.pdict;
                if (body.pdict && Array.isArray(tdoc.pids) && tdoc.pids.length) {
                    const missingConfig = tdoc.pids.some((pid) => {
                        const p = body.pdict[pid];
                        return !p || !p.config || typeof p.config !== 'object';
                    });
                    if (missingConfig) {
                        try {
                            fullPdict = await getProblemModel().getList(h.domain?._id, tdoc.pids, true, false);
                        } catch (e) { /* 查询失败则使用原 pdict */ }
                    }
                }
                adjustScoreboardWeights(tdoc, body.rows, fullPdict);
                // 诊断：第一数据行每题单元格结构与满分
                try {
                    const hdr0 = (body.rows || [])[0] || [];
                    const row0 = (body.rows || [])[1];
                    if (row0) {
                        const sample: any[] = [];
                        for (let j = 0; j < hdr0.length; j++) {
                            if (hdr0[j]?.type === 'problem') {
                                const pid = hdr0[j].raw;
                                sample.push({
                                    pid,
                                    type: row0[j]?.type,
                                    value: row0[j]?.value,
                                    score: row0[j]?.score,
                                    full: problemFullScore(fullPdict?.[pid]),
                                });
                            }
                        }
                        h.ctx.logger.info('[score-visibility] scoreboard cells: %j', sample);
                    }
                } catch (e) { /* 忽略诊断异常 */ }
            }
            h.ctx.logger.info(
                '[score-visibility] scoreboard: uid=%s admin=%s ended=%s final=%s rule=%s hasWeight=%s score=%j',
                h.user?._id ?? 'guest', body.isAdmin, body.ended, body.finalScoreboard,
                tdoc.rule, hasWeight, sv(tdoc).score || null,
            );
            if (body.ended) return;
            if (body.isAdmin && body.finalScoreboard) return;
            h.ctx.logger.info(
                '[score-visibility] scoreboard: uid=%s admin=%s ended=%s final=%s',
                h.user?._id ?? 'guest', body.isAdmin, body.ended, body.finalScoreboard,
            );
            sanitizeScoreboard(tdoc, body.rows, body.pdict, h.translate.bind(h));
        } else if (!isEnded(tdoc) && body.psdict && body.pdict) {
            // 提交页面（contest_problemlist / homework_detail）
            sanitizeSubmission(h, tdoc);
        } else if (!isEnded(tdoc) && Array.isArray(body.rdocs) && body.pdict && !body.psdict) {
            // 我的提交记录（record_main，作业/比赛内）
            const hideAll = hideAllScore(tdoc);
            const hideObjective = hideObjectiveScore(tdoc);
            let masked = 0;
            if (!isAdmin(h, tdoc)) {
                for (const rdoc of body.rdocs) {
                    if (!rdoc || typeof rdoc !== 'object') continue; // 防御异常数据
                    if (hideAll || (hideObjective && isObjective(body.pdict[rdoc.pid]))) {
                        maskObjectiveRecord(rdoc);
                        masked++;
                    }
                }
            }
            h.ctx.logger.info(
                '[score-visibility] record_main: uid=%s admin=%s ended=%s rule=%s hideAll=%s hideObj=%s rdocs=%d masked=%d',
                h.user?._id ?? 'guest', isAdmin(h, tdoc), isEnded(tdoc), tdoc.rule,
                hideAll, hideObjective, body.rdocs.length, masked,
            );
        } else if (!isEnded(tdoc) && body.pdoc && body.tsdoc && body.tdoc) {
            // 做题页面（problem_detail，作业/比赛内）：客观题成绩关闭时，
            // 题号导航中客观题的题号不显示对错图标（勾/叉）
            if (hideObjectiveScore(tdoc) && !isAdmin(h, tdoc) && body.tsdoc?.detail) {
                const detail = body.tsdoc.detail;
                const pids = Object.keys(detail).filter((k) => detail[k] && typeof detail[k] === 'object');
                if (pids.length) {
                    let pdict: any = null;
                    try {
                        pdict = await getProblemModel().getList(h.domain?._id, pids.map(Number), true, false);
                    } catch (e) { /* 查询失败则不处理 */ }
                    if (pdict) {
                        for (const pidStr of pids) {
                            if (isObjective(pdict[pidStr])) {
                                detail[pidStr].status = (STATUS as any)?.STATUS_SUBMITTED ?? 0;
                            }
                        }
                    }
                }
            }
        } else if (!isEnded(tdoc) && body.rdoc && body.pdoc) {
            // 提交详情页（record_detail）
            const isObj = isObjective(body.pdoc);
            const hideAll = hideAllScore(tdoc);
            const hideObjective = hideObjectiveScore(tdoc);
            const before = JSON.stringify({
                status: body.rdoc.status,
                score: body.rdoc.score,
                tc: Array.isArray(body.rdoc.testCases) ? body.rdoc.testCases.length : typeof body.rdoc.testCases,
                st: body.rdoc.subtasks ? 'yes' : 'no',
                judge: Array.isArray(body.rdoc.judgeTexts) ? body.rdoc.judgeTexts.length : 'n/a',
                keys: Object.keys(body.rdoc),
            });
            sanitizeRecordDetail(h, tdoc);
            h.ctx.logger.info(
                '[score-visibility] record_detail: uid=%s admin=%s ended=%s hideAll=%s hideObj=%s isObj=%s before=%s after={status:%s,score:%s,tc:%s}',
                h.user?._id ?? 'guest', isAdmin(h, tdoc), isEnded(tdoc), hideAll, hideObjective, isObj,
                before, body.rdoc.status, body.rdoc.score,
                Array.isArray(body.rdoc.testCases) ? body.rdoc.testCases.length : typeof body.rdoc.testCases,
            );
        }
    });

    // 3. HTML / CSV / Ghost 导出视图：对普通参与者在隐藏生效时直接拒绝访问，
    //    防止通过导出按钮或直接输入 URL 泄露分数。
    ctx.inject(['scoreboard'], ({ scoreboard }) => {
        if (!scoreboard?.views) return;
        for (const viewId of ['html', 'csv', 'ghost']) {
            const view = scoreboard.views[viewId];
            if (!view || (view as any).__scoreVisibilityPatched) continue;
            (view as any).__scoreVisibilityPatched = true;
            const originalDisplay = view.display;
            view.display = async function (this: Handler, args: any) {
                if (!isAdmin(this, this.tdoc) && !isEnded(this.tdoc)
                    && (hideAllScore(this.tdoc) || hideObjectiveScore(this.tdoc))) {
                    throw new ContestScoreboardHiddenError(this.tdoc.docId);
                }
                return originalDisplay.call(this, args);
            };
        }
    });

    // 4. 界面文案（键即为中文显示文本；未匹配到用户语言时默认回退为中文）
    ctx.inject(['i18n'], ({ i18n }) => {
        i18n.load('zh', {
            '成绩展示设置': '成绩展示设置',
            '展示成绩': '展示成绩',
            '在提交列表、提交详情、题目列表与成绩表中展示得分与判题结果': '在提交列表、提交详情、题目列表与成绩表中展示得分与判题结果',
            '客观题显示成绩': '客观题显示成绩',
            '在提交列表、提交详情、题目列表与成绩表中展示客观题得分': '在提交列表、提交详情、题目列表与成绩表中展示客观题得分',
            '自动隐藏题目': '自动隐藏题目',
            '题目分数设置': '题目分数设置',
            '为每道题设置权重分数（默认 100）：成绩表与成绩统计中，该题得分按 分数/100 折算（如设为 30，则该题得分按 30% 计入）。仅超级管理员与拥有编辑作业权限的用户可设置。': '为每道题设置权重分数（默认 100）：成绩表与成绩统计中，该题得分按 分数/100 折算（如设为 30，则该题得分按 30% 计入）。仅超级管理员与拥有编辑作业权限的用户可设置。',
            '作业期间自动隐藏题目，作业结束后自动显示': '作业期间自动隐藏题目，作业结束后自动显示',
            '开启后，作业未结束时题目将被隐藏（学生看不到题目、也无法直接访问），作业结束后（延迟日期后）自动恢复显示。仅拥有题目编辑权限的管理员可设置。': '开启后，作业未结束时题目将被隐藏（学生看不到题目、也无法直接访问），作业结束后（延迟日期后）自动恢复显示。仅拥有题目编辑权限的管理员可设置。',
            '成绩已由管理员隐藏。': '成绩已由管理员隐藏。',
            '返回作业': '返回作业',
            '查看最终排行榜': '查看最终排行榜',
            '客观题得分已隐藏，总成绩不包含客观题得分。': '客观题得分已隐藏，总成绩不包含客观题得分。',
            '以下设置仅影响普通参与者，管理员始终可见完整成绩（可在成绩表页面切换“查看最终排行榜”预览选手视图）。': '以下设置仅影响普通参与者，管理员始终可见完整成绩（可在成绩表页面切换“查看最终排行榜”预览选手视图）。',
            '勾选后，所有题目（含客观题）的得分与判题结果（AC/WA 等）在提交列表、提交详情、题目列表与成绩表中均正常显示；关闭后以上内容均不显示，状态显示“已提交”。': '勾选后，所有题目（含客观题）的得分与判题结果（AC/WA 等）在提交列表、提交详情、题目列表与成绩表中均正常显示；关闭后以上内容均不显示，状态显示“已提交”。',
            '关闭后，客观题（选择题/判断题/填空题等）的得分与判题结果在提交列表、提交详情、题目列表与成绩表中均不显示，成绩表的总成绩同步扣除客观题得分，并在成绩表页面给出提示。编程题等其余题目不受影响。比赛与作业均适用。': '关闭后，客观题（选择题/判断题/填空题等）的得分与判题结果在提交列表、提交详情、题目列表与成绩表中均不显示，成绩表的总成绩同步扣除客观题得分，并在成绩表页面给出提示。编程题等其余题目不受影响。比赛与作业均适用。',
        });
        i18n.load('zh_TW', {
            '成绩展示设置': '成績展示設定',
            '展示成绩': '展示成績',
            '在提交列表、提交详情、题目列表与成绩表中展示得分与判题结果': '在提交列表、提交詳情、題目列表與成績表中展示得分與判題結果',
            '客观题显示成绩': '客觀題顯示成績',
            '在提交列表、提交详情、题目列表与成绩表中展示客观题得分': '在提交列表、提交詳情、題目列表與成績表中展示客觀題得分',
            '自动隐藏题目': '自動隱藏題目',
            '题目分数设置': '題目分數設定',
            '为每道题设置权重分数（默认 100）：成绩表与成绩统计中，该题得分按 分数/100 折算（如设为 30，则该题得分按 30% 计入）。仅超级管理员与拥有编辑作业权限的用户可设置。': '為每道題設定權重分數（預設 100）：成績表與成績統計中，該題得分按 分數/100 折算（如設為 30，則該題得分按 30% 計入）。僅超級管理員與擁有編輯作業權限的使用者可設定。',
            '作业期间自动隐藏题目，作业结束后自动显示': '作業期間自動隱藏題目，作業結束後自動顯示',
            '开启后，作业未结束时题目将被隐藏（学生看不到题目、也无法直接访问），作业结束后（延迟日期后）自动恢复显示。仅拥有题目编辑权限的管理员可设置。': '開啟後，作業未結束時題目將被隱藏（學生看不到題目、也無法直接訪問），作業結束後（延遲日期後）自動恢復顯示。僅擁有題目編輯權限的管理員可設定。',
            '成绩已由管理员隐藏。': '成績已由管理員隱藏。',
            '返回作业': '返回作業',
            '查看最终排行榜': '查看最終排行榜',
            '客观题得分已隐藏，总成绩不包含客观题得分。': '客觀題得分已隱藏，總成績不包含客觀題得分。',
            '以下设置仅影响普通参与者，管理员始终可见完整成绩（可在成绩表页面切换“查看最终排行榜”预览选手视图）。': '以下設定僅影響普通參與者，管理員始終可見完整成績（可在成績表頁面切換「查看最終排行榜」預覽選手視圖）。',
            '勾选后，所有题目（含客观题）的得分与判题结果（AC/WA 等）在提交列表、提交详情、题目列表与成绩表中均正常显示；关闭后以上内容均不显示，状态显示“已提交”。': '勾選後，所有題目（含客觀題）的得分與判題結果（AC/WA 等）在提交列表、提交詳情、題目列表與成績表中均正常顯示；關閉後以上內容均不顯示，狀態顯示「已提交」。',
            '关闭后，客观题（选择题/判断题/填空题等）的得分与判题结果在提交列表、提交详情、题目列表与成绩表中均不显示，成绩表的总成绩同步扣除客观题得分，并在成绩表页面给出提示。编程题等其余题目不受影响。比赛与作业均适用。': '關閉後，客觀題（選擇題/判斷題/填空題等）的得分與判題結果在提交列表、提交詳情、題目列表與成績表中均不顯示，成績表的總成績同步扣除客觀題得分，並在成績表頁面給出提示。程式題等其餘題目不受影響。比賽與作業均適用。',
        });
    });
}
