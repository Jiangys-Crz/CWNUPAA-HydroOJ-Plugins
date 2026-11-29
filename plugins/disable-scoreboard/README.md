# 限制比赛成绩表

当前版本为 **1.0.0**。插件将比赛成绩表页面限制为超级管理员（`PRIV_ALL`）可访问，作业成绩表沿用 Hydro 权限。

## 安装

以运行 Hydro 的系统账号，进入服务器上的插件目录执行以下命令，然后重启 Hydro。

```bash
cd /绝对路径/CWNUPAA-HydroOJ-Plugins/plugins/disable-scoreboard
hydrooj addon add "$PWD"
```

插件通过 Hydro 内部的 `ContestScoreboardHandler` 生效。安装后，用普通用户和超级管理员分别验证比赛成绩表，再确认作业成绩表仍可访问。

## 比赛结束后的会话

插件每 10 秒检查非作业比赛的结束时间。发现比赛结束时，会删除全站登录会话并清除所有用户的比赛模式 IP 绑定。届时所有在线用户都需要重新登录。该行为随插件启用，当前版本没有独立开关。
