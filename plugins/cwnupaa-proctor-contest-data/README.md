# 监考比赛数据

当前版本为 **1.0.0**。

供监考后台在 HydroOJ 浏览器比赛中同步外榜和直播。外榜可导出名单内选手的提交源码；直播只读取成绩、题目及直播所需的提交元数据。

## 安装

将本目录注册为 HydroOJ 插件，并与新版监考认证插件（`cwnupaa-proctor-auth` 0.6.0 起）一起启用。由 0.5.0 升级时同时替换认证插件和注册本插件，再重启 Hydro。旧版认证插件已注册同一路由。

## 接口

`POST /api/proctor/board-contest/:tid`，域内比赛可使用 `/d/域ID/api/proctor/board-contest/:tid`。沿用监考平台已有的 `x-proctor-api-key` 请求头，授权由认证插件校验。监考后台使用原 URL、密钥和请求格式；认证服务不可用时，接口拒绝请求。

调用方提供 `usernames`、`since`、`until`，并用返回的 `nextAfter` 作为下一页的 `after`。接口按名单和两个时间窗（所请求时段及比赛时段）的交集读取提交，支持固定时长范围的 ACM、OI、IOI 和 strictioi 比赛。外榜模式返回源码和实际评测结果。直播模式（`broadcast: true`）不读取源码，默认隐藏封榜后的评测结果，导播可通过原有 `reveal: true` 在此授权数据流中揭榜，Hydro 公开榜单继续使用原有封榜状态。

## 测试

在本目录执行 `npm install --no-package-lock` 后运行 `npm test`。
