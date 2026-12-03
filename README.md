# CWNUPAA HydroOJ 插件

西华师范大学程序设计协会使用的 HydroOJ 插件集合。每个目录的 README 对应仓库内的插件版本，列出了安装方式、使用入口和相关配置。

| 插件 | 版本 | 用途 |
| --- | --- | --- |
| [AlgoSpark Hydro Bridge](plugins/algospark-hydro-bridge-v0.2.0/README.md) | 0.2.1 | 绑定 AlgoSpark 账号，提交代码并回传评测结果 |
| [清理题目评测设置](plugins/clear-problem-judge-settings/README.md) | 1.0.0 | 批量预览、备份和清理题目级额外文件设置与语言限制 |
| [比赛 API](plugins/contest-api/README.md) | 1.0.0 | 向有权限的用户提供比赛题目与提交数据 |
| [比赛代码查重](plugins/contest-code-check/README.md) | 1.1.1 | 按题目和语言分析比赛历史提交的代码相似度 |
| [比赛信息板](plugins/contest-info-board/README.md) | 1.0.0 | 查看已结束比赛及选手的逐题通过情况 |
| [协会账号登录](plugins/cwnupaa-external-login/README.md) | 1.0.0 | 使用协会账号密码或邮箱验证码登录 Hydro |
| [监考认证](plugins/cwnupaa-proctor-auth/README.md) | 0.6.0 | HydroOJ 选手自动登录绑定、监考比赛访问控制 |
| [监考比赛数据](plugins/cwnupaa-proctor-contest-data/README.md) | 1.0.0 | 为外榜导出指定账号的比赛提交及源码，为直播提供封榜数据 |
| [限制比赛成绩表](plugins/disable-scoreboard/README.md) | 1.0.0 | 仅允许超级管理员打开比赛成绩表，比赛结束时清理全站会话 |
| [Hydro CCS API](plugins/hydro-ccs-api/README.md) | 1.1.0 | 提供只读 ICPC Contest API（2023-06）、逐测试点 Event Feed 与管理员导出 |
| [DOMjudge 选手界面](plugins/hydro-domjudge-ui/README.md) | 0.10.4 | 提供 HydroOJ 比赛 DOMjudge 选手界面、PDF 题册切分、校徽库与奖牌配置 |
| [Hydro 联赛 Agent](plugins/hydro-league-agent-0.1.2/README.md) | 0.1.2 | 学校端联赛接入套件 |
| [Markdown 客观题导入](plugins/markdown-quiz-importer/README.md) | 1.0.0 | 从 Markdown 或含图片的 ZIP 批量导入客观题 |
| [题库创建](plugins/problem-authoring/README.md) | 1.0.0 | 引导式客观题和编程题创建 |
| [题目重复检测](plugins/problem-duplicate-check/README.md) | 1.0.1 | 检测当前域相似题面，支持复核和恢复 |
| [题面 LaTeX 转图片](plugins/problem-latex-image/README.md) | 1.0.0 | 向旧版浏览器提供 PNG 公式 |
| [Rating 系统](plugins/rating-system/README.md) | 1.6.30 | 管理选手 Rating、题目评级、题库筛选和比赛榜单 |
| [重置用户密码](plugins/reset-user-password/README.md) | 1.0.0 | 用管理脚本重置指定 UID 的密码 |
| [成绩可见性](plugins/score-visibility/README.md) | 1.0.0 | 控制比赛和作业的成绩可见性 |

另有一个 [空插件占位文件](plugins/nop.README.md)。

各插件的许可信息见目录内的许可证文件、`package.json` 或上游发布包。部署时在 Hydro 后台或服务器环境中填写本站配置。
