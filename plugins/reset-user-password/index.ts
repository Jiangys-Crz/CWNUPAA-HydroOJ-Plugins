import {
    Context, Schema, UserModel, UserNotFoundError,
} from 'hydrooj';

export function apply(ctx: Context) {
    ctx.addScript(
        'resetPassword',
        '将指定用户的密码重置为 123456，参数示例：{"uid":2}',
        Schema.object({
            uid: Schema.number().min(1).max(Number.MAX_SAFE_INTEGER).step(1).required()
                .description('需要重置密码的用户 UID（正整数）'),
        }),
        async ({ uid }, report) => {
            const udoc = await UserModel.setPassword(uid, '123456');
            if (!udoc) throw new UserNotFoundError(uid);
            report({ message: `用户 ${udoc.uname}（UID: ${uid}）的密码已重置为 123456。` });
            return true;
        },
    );
}
