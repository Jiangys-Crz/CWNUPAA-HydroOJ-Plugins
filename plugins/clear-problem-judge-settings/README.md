# 全站清理题目评测设置

当前版本为 **1.0.0**。

在 Hydro 控制面板的「脚本」页面注册 `clearProblemJudgeSettings`。脚本扫描所有域的原始题目，引用题使用原题的配置。

| 参数 | 操作 |
| --- | --- |
| `{}` | 预览受影响的题目数量和每个字段的命中数 |
| `{"apply":true}` | 备份并清除用户额外文件、评测额外文件和题目语言限制 |

脚本移除顶层 `user_extra_files`、`judge_extra_files`、`langs`。清除题目级语言限制后，提交语言按站点和比赛的规则确定。测试点、子任务、时空限制、评测程序以及额外文件本体均保留。改写的 YAML 会重新排版，其他字段的解析值须通过一致性检查。

预检无法读取配置、解析失败或发现题目记录与配置文件的其余设置不一致时，脚本会报告题目编号并在写入前停止。正式执行逐题备份原配置至运行账户的 `~/.hydro/clear-problem-judge-settings-backups/`。

## 注册

把整个插件目录放到服务器上，以运行 Hydro 的系统账号执行以下命令，然后重启 Hydro。插件使用 Hydro 运行环境中的 `js-yaml` 解析评测配置。

```sh
hydrooj addon add /绝对路径/clear-problem-judge-settings
```

也可在服务器预览。

```sh
hydrooj cli script clearProblemJudgeSettings '{}'
```
