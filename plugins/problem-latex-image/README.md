# HydroOJ 题面 LaTeX 转图片

当前版本为 **1.0.0**。

在 Windows 7（`Windows NT 6.1`）、IE 或 HydroOJ 的旧版模式下，将普通题目、比赛题目和切题片段中的 LaTeX 公式渲染为透明 PNG。公式图片随题面 HTML 返回，浏览器无需执行公式脚本或加载数学字体。现代浏览器默认继续使用 HydroOJ 的 KaTeX。插件适用于使用 `@hydrooj/ui-default` 的 HydroOJ 5。

支持 HydroOJ 已生成的 KaTeX 公式，以及题面纯文本中的 `$...$`、`$$...$$`、`\(...\)`、`\[...\]` 和常用 AMS 环境。代码块和行内代码保留原样。遇到无法转图或超出大小限制的公式时，保留题面的原有输出。插件只处理发送给浏览器的 HTML，数据库里的题面和 API 数据保持原样。

## 安装

将整个插件目录复制到 HydroOJ 服务器。以运行 HydroOJ 的系统账号安装依赖并注册插件，下面以 root 安装目录为例。

```bash
cd /root/.hydro/addons/problem-latex-image
npm ci --omit=dev --workspaces=false
hydrooj addon add /root/.hydro/addons/problem-latex-image
pm2 restart hydrooj
```

使用 Windows 7 或打开 HydroOJ 的旧版模式后访问一道带公式的题目。查看页面源码，公式应包含 `class="problem-latex-image"` 和 `src="data:image/png;base64,..."`。
