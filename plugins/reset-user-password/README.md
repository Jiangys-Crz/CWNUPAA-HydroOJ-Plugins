# reset-user-password

当前版本为 **1.0.0**。在 Hydro 控制面板的「脚本」列表中，按 UID 将指定用户的密码重置为 `123456`。

## 启用

在部署 Hydro 的环境中执行（路径需替换为实际的插件目录）：

```bash
hydrooj addon add /绝对路径/CWNUPAA-HydroOJ-Plugins/plugins/reset-user-password
```

重启 Hydro 后生效。

## 使用

1. 使用拥有系统管理权限（`PRIV_EDIT_SYSTEM`）的账号登录。
2. 打开**控制面板 → 脚本**（`/manage/script`）。
3. 找到 `resetPassword`，点击**运行**。
4. 在参数框中输入 JSON，例如重置 UID 为 2 的用户：

   ```json
   {"uid":2}
   ```

5. 确认执行，在跳转的运行记录页面查看结果。

`uid` 必须是正整数，不能只填一个数字或将 UID 写为字符串。用户不存在时会报告失败。

密码通过 Hydro 原生的 `UserModel.setPassword` 接口加密保存，同时更新用户缓存。
UID 对应全站账号，重置后该账号在所有域中均使用新密码。
请让该用户在首次登录后修改临时密码。

## 验证

在安装了 `esbuild` 和 `schemastery` 的 Hydro 开发工作区执行 `node --test plugins/reset-user-password/tests/*.test.cjs`。测试使用模拟用户接口。
