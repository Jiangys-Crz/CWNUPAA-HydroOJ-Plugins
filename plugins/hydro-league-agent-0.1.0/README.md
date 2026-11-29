# 多校 Hydro 联赛学校端 Agent

本目录收录上游 **0.1.0** 发布包及其安装脚本。Agent 将学校的 Hydro 实例接入联赛中心，联赛中心地址和学校配置由组织方提供。许可及源代码说明见发布包和[上游项目](https://github.com/thedyingkai/hydro-league-sync)。

| 文件 | 用途 |
| --- | --- |
| [`hydro-league-agent-0.1.0.tgz`](hydro-league-agent-0.1.0.tgz) | 含运行代码、榜单模板和前端资源的离线发布包 |
| [`install-beta9.sh`](install-beta9.sh) | 校验包、备份已有安装、注册插件、重启并检查 PM2 服务 |
| [`SHA256SUMS.txt`](SHA256SUMS.txt) | 上游发布文件的校验清单 |

## 安装与配置

安装脚本要求由 root 管理的 HydroOJ **5.0.0-beta.9** 与 PM2。进入服务器上此目录后执行下方命令。脚本会校验发布包 SHA-256，并在 Hydro 版本不匹配时退出。

```bash
sudo bash ./install-beta9.sh "$(realpath ./hydro-league-agent-0.1.0.tgz)"
```

安装后在 Hydro 后台配置由联赛组织方提供的 `leagueId`、`siteId`、共享密钥及比赛、UID、PID 映射。配置未完成时保持 `enabled: false`。确认联赛中心的 `/readyz` 返回 200 后，再启用插件并按部署方式重启 Hydro。

联赛榜单入口为 `/d/<域ID>/contest/<比赛ObjectId>/scoreboard/league-xcpcio`。
