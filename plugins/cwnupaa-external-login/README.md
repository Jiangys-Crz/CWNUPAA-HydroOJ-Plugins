# 协会账号登录

当前版本为 **1.0.0**。插件让用户在 Hydro 登录页使用西华师范大学程序设计协会账号，支持学号、用户名或邮箱加密码，也支持邮箱验证码。

## 安装与配置

以运行 Hydro 的系统账号，进入服务器上的插件目录执行以下命令，然后重启 Hydro。在 Hydro 后台为 `cwnupaa-external-login` 设置参数。

```bash
cd /绝对路径/CWNUPAA-HydroOJ-Plugins/plugins/cwnupaa-external-login
hydrooj addon add "$PWD"
```

| 配置项 | 说明 |
| --- | --- |
| `appKey` | 协会官网颁发的应用密钥，部署时填写 |
| `endpoint` | 协会官网 HTTPS API 根地址，默认 `https://www.cwnupaa.com/api` |
| `disableBuiltinRegister` | 默认开启，禁用 Hydro 自带的注册、验证码注册和找回密码入口 |

官网服务需提供 `POST /user/external/login` 与 `POST /user/external/send-code`。插件在 Hydro 端通过 `POST /cwnupaa/send-code` 接收本站登录表单的发码请求。

## 登录与账号绑定

- 首次登录优先按官网用户 ID 查找已绑定的 Hydro 账号，其次按邮箱匹配，均无匹配时创建账号。绑定后保留原 Hydro UID，即使官网用户名或邮箱更新。
- 密码登录优先校验官网密码。官网校验失败时，可以用已有 Hydro 账号的本地密码登录。验证码登录依赖官网校验，成功后同步资料并保留现有密码。
- 登录继续校验 Hydro 的封禁、比赛模式 IP 绑定和二步验证。绑定或身份冲突会阻止登录，需由管理员核对。

## 测试

在安装了 Hydro 开发依赖的工作区执行 `node --test plugins/cwnupaa-external-login/tests/login.test.cjs`。用例通过模拟服务覆盖绑定、密码回退、验证码和二步验证。
