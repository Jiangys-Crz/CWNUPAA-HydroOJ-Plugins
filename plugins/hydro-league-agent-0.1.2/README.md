# Hydro 联赛 Agent 0.1.2

这是 Hydro League Sync 的学校端 Agent。发行包内含源代码、构建产物和许可说明。[上游 v0.1.2 发行页](https://github.com/thedyingkai/hydro-league-sync/releases/tag/v0.1.2) · [对应源码](https://github.com/thedyingkai/hydro-league-sync/tree/v0.1.2)

下载后在本目录校验发行包和安装脚本。

```sh
sha256sum -c SHA256SUMS.txt
```

`install-beta9.sh` 适用于上游指定的 HydroOJ 5.0.0-beta.9 环境。使用其他 HydroOJ 版本时，先验证 Agent 与该站点运行环境的兼容性，再注册插件。部署时在本地填写本站配置。

## HydroOJ 5.1.0 兼容补丁

补丁使用 HydroOJ 提供的配置 Schema，并在心跳中报告站点实际的 HydroOJ 版本。原版发行包与安装脚本仍使用上游校验文件，兼容补丁使用 `COMPAT-SHA256SUMS.txt`。

在本目录校验文件，再对独立解包目录应用补丁。

```sh
sha256sum -c SHA256SUMS.txt
sha256sum -c COMPAT-SHA256SUMS.txt
release_dir="$PWD"
work_dir="$(mktemp -d)"
tar -xzf "$release_dir/hydro-league-agent-0.1.2.tgz" -C "$work_dir"
(
  cd "$work_dir/package"
  git apply --check "$release_dir/hydro-league-agent-v0.1.2-hydro5.1.0-compat.patch"
  git apply "$release_dir/hydro-league-agent-v0.1.2-hydro5.1.0-compat.patch"
  node --check dist/config.js
  node --check dist/index.js
)
```

在 macOS 可用 `shasum -a 256 -c` 代替 `sha256sum -c`。部署补丁后的 Agent 时沿用站点现有的配置和登记方式。
