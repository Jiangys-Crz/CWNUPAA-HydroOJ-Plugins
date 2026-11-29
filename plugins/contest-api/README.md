# 比赛 API

当前版本为 **1.0.0**。插件在 Hydro 当前域中提供两个只读接口，供比赛管理和数据导出使用。

## 安装

把整个 `contest-api` 目录放到服务器上，以运行 Hydro 的系统账号执行下方命令，然后重启 Hydro。运行环境需要能解析 `hydrooj` 和 `mongodb`。

```bash
cd /绝对路径/CWNUPAA-HydroOJ-Plugins/plugins/contest-api
hydrooj addon add "$PWD"
```

## 接口

两个接口都要求请求账号具有当前域的 `PERM_EDIT_CONTEST` 或 Hydro 的 `PRIV_ADMIN`。将 `:tid` 替换为比赛的 MongoDB ObjectId。在自定义域中通过域路径访问，例如 `/d/training/api/contest/:tid/problems`。

| 方法与路径 | 返回内容 |
| --- | --- |
| `GET /api/contest/:tid/problems` | 按比赛题目顺序返回题号、题名、比赛满分、时间与内存限制 |
| `GET /api/contest/:tid/submissions` | 返回本场提交的记录 ID、状态、得分、题名、用户名、用时、内存、语言、提交时间和源代码 |

提交接口一次返回全部记录，并包含选手源代码。保存或转发导出结果时，按比赛的代码访问权限处理。
