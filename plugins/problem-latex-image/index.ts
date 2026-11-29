import type { Context } from 'hydrooj';
import { replaceProblemMath } from './problem-html';

export function apply(ctx: Context) {
    ctx.inject(['server', 'template'], (c) => {
        const renderer = c.server.renderers['ui-default'];
        if (!renderer || renderer.output !== 'html') return;

        const render = renderer.render;
        const renderWithImages: typeof render = async (name, args, context) => {
            const html = await render(name, args, context);
            const handler = context.handler;
            if (!/^(?:problem_detail|partials\/problem_description)(?:\..+)?\.html$/.test(name)) return html;
            const userAgent = handler?.request?.headers?.['user-agent'] || '';
            if (!handler?.session?.legacy && !/Windows NT 6\.1|MSIE |Trident\//i.test(userAgent)) return html;
            return replaceProblemMath(html, {
                dark: handler?.user?.theme?.includes('dark'),
                htmlStatement: !!args.pdoc?.html,
            });
        };
        c.effect(() => {
            renderer.render = renderWithImages;
            return () => {
                if (renderer.render === renderWithImages) renderer.render = render;
            };
        });
    });
}
