# cwnupaa-proctor-auth

当前版本为 **0.1.1**。此插件对接 CWNUPAA 监考服务，提供快捷登录、独立比赛页接口、题库同步判题和 Hydro 原生比赛的浏览器监考。

## 安装

将整个 `cwnupaa-proctor-auth` 目录复制到服务器。以运行 Hydro 的系统账号，在插件目录下执行 `hydrooj addon add "$PWD"`，重启 Hydro 后在插件管理中配置共享密钥和 API Key。

## 接口

插件提供：

- `POST /api/proctor/login-ticket`：监考系统服务端使用 HMAC 签名请求，按配置的公共 Hydro 用户名签发短时自动登录 URL。
- `GET /proctor/consume-ticket?token=...`：桌面客户端打开该 URL 后写入 Hydro 会话并跳转到比赛页面。
- `POST /api/proctor/contest/:tid`：返回比赛倒计时所需的比赛规则、参考文件、题目列表、语言以及当前用户提交记录。
- `POST /api/proctor/contest/:tid/submit`：以配置的公共 Hydro 用户身份创建提交并进入 Hydro 判题队列。
- `POST /api/proctor/contest/:tid/submissions`：返回当前用户的提交、判题结果和测试点数据。
- `POST /api/proctor/contest/:tid/leaderboard`：返回按照 Hydro 比赛规则计算的排行榜。
- `POST /api/proctor/contest/:tid/file`：生成参考文件的短期下载地址。
- `POST /api/proctor/problem/sync`、`POST /api/proctor/problems` 及 `/api/proctor/problem/:pid` 相关接口负责同步、列出和读取独立题库的题目及文件。
- `/api/proctor/judge`、`/api/proctor/judge-status` 和 `/api/proctor/judge/:rid` 用于独立判题及结果查询。

请求头：

- `x-proctor-timestamp`
- `x-proctor-signature = hmac_sha256(secret, timestamp + "." + JSON.stringify(body))`

请求体：

```json
{
  "contestId": "hydroContestId",
  "account": "sharedJudgeUsername",
  "password": "candidatePasswordForAudit",
  "redirect": "/contest/hydroContestId"
}
```

## 配置

- `sharedSecret`：必须与监考系统 `HYDRO_PROCTOR_SHARED_SECRET` 一致。
- `apiKey`：必须与监考系统 `HYDRO_PROCTOR_API_KEY` 一致；请求还必须携带 `x-proctor-api-key`，用于阻止未授权调用。
- `problemDomainId`：固定题库和判题域，默认 `Problems`；插件启动时会创建并关闭普通成员访问权限。
- `domainId`：固定的 Hydro 域，默认 `system`。
- `ownerUid`：创建同步题目时使用的 Hydro 用户 ID，默认 `1`。
- `judgeAccount`：所有平台提交共用的 Hydro 用户名。
- `judgePassword`：可选。配置后 `/api/proctor/judge` 会校验请求中的公共账号密码。
- `ticketTtlSeconds`：默认 120。
- `allowedRedirectPrefix`：默认 `/contest/`。
- `websiteUrl`：本项目比赛网页的完整地址，用于标识允许访问插件接口的网站来源。
- `ruleMappings`：Hydro 赛制标识到独立比赛页展示策略的映射表。展示策略只能是 `acm`、`oi`、`ioi`。

安装插件并重启 Hydro 后，这些字段会出现在 Hydro 插件后台配置中。推荐配置：

```text
websiteUrl   = https://candidate.example.org
apiKey       = 与监考服务端 HYDRO_PROCTOR_API_KEY 相同
sharedSecret = 与监考服务端 HYDRO_PROCTOR_SHARED_SECRET 相同
```

默认赛制映射：

| Hydro 赛制 | 比赛页策略 | 提交反馈 |
| --- | --- | --- |
| `acm` | `acm` | 只返回最终状态，不返回测试点和分数 |
| `oi`、`homework` | `oi` | 只显示“已提交” |
| `ioi`、`strictioi`、`ledo` | `ioi` | 返回分数、子任务和测试点 |

可在 `ruleMappings` 中增加第三方赛制，例如把 `my-icpc` 映射为 `acm`。未命中的赛制自动采用 `oi`，避免比赛中意外泄露评测细节。Hydro 自身的排行榜公开规则仍优先生效，映射不会绕过封榜或赛制权限。

比赛网页接口使用 `apiKey` 和 `sharedSecret` 双重校验。共享密钥只配置在监考服务端和 Hydro 插件中，不下发到考生浏览器。

接口安全校验同时要求：

- `x-proctor-api-key` 与配置的 `apiKey` 完全一致；
- `x-proctor-timestamp` 在 5 分钟内；
- `x-proctor-signature` 为 HMAC-SHA256(`sharedSecret`, `${timestamp}.${JSON.stringify(body)}`)。

独立比赛页不会直接拿到这两个密钥。调用路径固定为：桌面内置浏览器 → 监考服务端 `/api/client/contest/*` → Hydro 插件 `/api/proctor/contest/*`。监考服务端会校验桌面会话，再为发往 Hydro 的请求附加 API Key 与 HMAC 签名。

赛制相关响应会统一带上：

```json
{
  "contest": {
    "rule": "acm | oi | ioi",
    "sourceRule": "Hydro 原始赛制标识"
  }
}
```

题名和题面在 Hydro 开赛时间到达前不会由插件下发。提交代码通过 `RecordModel.add` 进入 Hydro 原生判题队列；比赛页轮询 submissions 接口获取最新评测结果。

### 考试发布与语言限制更新

插件新增签名接口 `POST /api/proctor/languages`，返回 Hydro 当前启用的语言 ID 与显示名称。考试端按 C、C++、Python、Java 分类后，与题目的语言限制取交集；提交接口也会验证同一份许可列表。更新监考服务时，请同步部署本目录的插件版本并重启 Hydro。

题目搜索支持数字题号、公开题目编号及标题模糊搜索。搜索文本按字面量处理，不作为正则表达式执行。

## HydroOJ 原生比赛的浏览器监考

监考后台通过 `POST /api/proctor/browser-contest/:tid` 登记比赛。这个接口使用插件的 API-Key。发布后，HydroOJ 开考至结束期间仅放行有效原生会话和监考客户端专用凭据；比赛管理人员保留管理权限。普通浏览器在比赛结束后恢复原有访问权限。
