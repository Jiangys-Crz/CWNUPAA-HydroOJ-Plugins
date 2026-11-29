import { createHash } from 'node:crypto';
import { BadRequestError, Context, Handler, PERM, ProblemModel, randomstring } from 'hydrooj';
import { compileDraft, limits, renderDraftPreview, statementTemplate } from './draft';

type Kind = 'objective' | 'programming';
type Draft = ReturnType<typeof compileDraft>;
interface Save {
    digest: string;
    result: Promise<number>;
}

const SAVE_TOKEN = /^[a-z0-9]{24}$/i;

async function saveProblem(domainId: string, owner: number, draft: Draft) {
    const tags = draft.config.type === 'objective' ? ['客观题'] : [];
    const docId = await ProblemModel.add(domainId, '', draft.title, draft.content, owner, tags, { hidden: true });
    try {
        const files = [
            ...draft.files,
            { name: 'config.yaml', content: `${JSON.stringify(draft.config, null, 2)}\n` },
        ];
        for (const file of files) {
            // eslint-disable-next-line no-await-in-loop
            await ProblemModel.addTestdata(domainId, docId, file.name, Buffer.from(file.content), owner);
        }
        if (!draft.hidden) await ProblemModel.edit(domainId, docId, { hidden: false });
        return docId;
    } catch (error) {
        await ProblemModel.del(domainId, docId);
        throw error;
    }
}

export function apply(ctx: Context) {
    const saves = new Map<string, Save>();

    class AuthoringHandler extends Handler {
        kind: Kind = 'objective';

        async get() {
            this.response.template = 'guided_problem_create.html';
            this.response.body = {
                kind: this.kind,
                token: randomstring(24),
                limits,
                statementTemplate,
                page_name: 'guided_problem_create',
            };
        }

        private readDraft<T>(compile: (value: unknown, kind: Kind) => T): T {
            if (!this.context.is('application/json')) throw new BadRequestError('请通过题目创建表单提交');
            try {
                return compile(this.request.body?.draft, this.kind);
            } catch (error) {
                throw new BadRequestError(error.message);
            }
        }

        async post() {
            const domainId = this.context.domainId;
            if (this.request.body?.preview === true) {
                const statement = this.readDraft(renderDraftPreview);
                this.response.body = {
                    html: await this.renderHTML('guided_problem_preview.html', statement),
                };
                return;
            }
            const token = this.request.body?.token;
            if (typeof token !== 'string' || !SAVE_TOKEN.test(token)) {
                throw new BadRequestError('创建编号无效，请重新打开创建页面');
            }
            const draft = this.readDraft(compileDraft);
            const key = JSON.stringify([domainId, this.user._id, this.kind, token]);
            const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex');
            let save = saves.get(key);
            if (save && save.digest !== digest) throw new BadRequestError('该次创建已提交，请使用原内容重试');
            if (!save) {
                const result = saveProblem(domainId, this.user._id, draft);
                save = { digest, result };
                saves.set(key, save);
                result.then(() => {
                    ctx.setTimeout(() => saves.delete(key), 30 * 60 * 1000);
                }, () => saves.delete(key));
            }
            const pid = await save.result;
            const url = this.url('problem_detail', { pid, ...(domainId === 'system' ? {} : { domainId }) });
            this.response.body = { pid, url };
        }
    }

    class ProgrammingAuthoringHandler extends AuthoringHandler {
        kind = 'programming' as const;
    }

    ctx.Route('guided_problem_objective', '/problem/create/objective', AuthoringHandler, PERM.PERM_CREATE_PROBLEM);
    ctx.Route('guided_problem_programming', '/problem/create/simple', ProgrammingAuthoringHandler, PERM.PERM_CREATE_PROBLEM);
    ctx.i18n.load('zh', { guided_problem_create: '创建题目' });
    ctx.i18n.load('en', { guided_problem_create: 'Create Problem' });
    ctx.on('handler/after/ProblemMain#get', (handler) => {
        if (!handler.user.hasPerm(PERM.PERM_CREATE_PROBLEM)) return;
        handler.UiContext.guidedProblemCreate = {
            original: handler.url('problem_create'),
            objective: handler.url('guided_problem_objective'),
            programming: handler.url('guided_problem_programming'),
        };
    });
}
