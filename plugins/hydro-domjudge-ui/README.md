# DOMjudge UI

HydroOJ 比赛选手界面插件。选手登录并报名后，在比赛页点击 **⇄ DOMjudge UI** 即可进入选手界面。左上角的 **DOMjudge → Hydro UI** 可以切回。题目、提交和评测记录沿用同一套 Hydro 数据。

## 选手端

| 页面 | 功能 |
| --- | --- |
| Home | 查看本队排名、罚时和逐题成绩，下载自己的提交源码，展开完整的裁判澄清或向裁判提问。可开启新澄清的浏览器通知。 |
| Problemset | 页首和题卡可在当前页预览整册或单题题面，关闭后回到原处。整场和单题均可下载公开样例。每题用两行色块展示本场所有队伍的提交，按比赛时间分成 20 段。绿色表示通过，红色表示未通过，封榜时段的蓝色显示总提交数。 |
| Submit | 上传单个源码文件，或展开输入框粘贴源码。顶栏提交框可用 `B.cpp` 这样的文件名识别题号和语言。提交成功后自动回到 Home，可从最新一行打开评测详情。排队、编译和评测期间，结果栏显示灰色小型大写的 pending，首页对应的未解题计分格使用封榜蓝色。Home 和评测详情收到 Hydro 的判题通知后会自动显示结果，连接不可用时每 2 秒检查一次。 |
| Languages | 查看本站为比赛开放的语言及文件扩展名。提交框按当前题目的语言限制更新。 |
| Scoreboard | 点击本队的题目格，在弹窗中按时间倒序查看历次提交的时间、语言和结果。结果可见时可以打开详情，封榜后的记录在榜单弹窗中显示为 pending。XCPC 榜单展示解题数、罚时和一血。 |
| Print | 比赛开启打印后，向 Hydro 打印队列投递文件并查看自己的请求状态。 |

界面选择在当前浏览器保存 30 天，按账号、域和比赛区分。比赛计时、组队、个人限时、隐藏成绩及封榜遵循 Hydro 的赛制。未开赛的选手可以切换界面，题面在开赛后开放。灵活计时比赛要显式进入题目列表才会开始个人计时。

## 全站学校校徽库

管理员在「系统设置 → DOMjudge UI → 管理学校校徽」维护共享图库。每所学校只需导入一次，开启学校显示的比赛会自动使用最新校徽。

1. 图片已经用学校全名命名时，把所有图片放入同一个 ZIP，点击「导入校徽」。例如，`西华师范大学.png` 会匹配用户资料中的「西华师范大学」。
2. 图片使用编号、缩写或其他文件名时，在 ZIP 中加入 UTF-8 编码的 `schools.csv`。管理页面提供 CSV 模板。下面这一行会让「西华师大」和「CWNU」都显示为「西华师范大学」，并共用同一张图片。

```csv
school,filename,aliases
西华师范大学,logos/cwnu.png,西华师大|CWNU
```

图片路径相对于 CSV，多个别名用 `|` 分隔。学校匹配会整理空白、全角字符和英文字母大小写。再次上传会按校名更新，并报告新增、更新和未变更的数量。省略 `aliases` 列会保留已有别名，留空该列中的单元格会清除该校别名。别名冲突或图片缺失时，整包退回，页面指出需要修正的学校或文件。

支持 PNG、JPEG、WebP、GIF 和 SVG。每包最多 2,000 个文件，单文件上限 2 MiB，压缩包和解压总量各限 64 MiB。已有图片服务器也可在校徽库填写全站网址模板，例如 `https://example.org/logos/{school}.png`。

## 比赛设置

同时启用 `hydro-ccs-api` 时，固定时间 ACM 比赛的管理员在 DOMjudge 左上角菜单和「编辑比赛 → DOMjudge UI」中可直接点击 **下载比赛 Event Feed（.ndjson）** 导出当前比赛的完整未封榜 CCS Event Feed。

在 Hydro 的「编辑比赛 → DOMjudge UI」中配置。已有比赛可以点击「保存 DOMjudge UI 设置」单独保存扩展项。新建和克隆比赛也支持随比赛表单保存这些选项。

同时使用 `rating-system 1.6.28` 时，可在 Rating 插件目录应用兼容补丁并重启 Hydro Web。Rating 结算后，有编辑权限的用户可用「保存 DOMjudge UI 设置」调整学校校徽和奖牌，也可在「气球状态 → 设置颜色」修改各题颜色。[赛后显示设置兼容补丁](compat/rating-system-1.6.28-settled-ui.patch)

- 勾选「在 Home 和 Scoreboard 显示学校名称和校徽」即可使用全站图库。升级后按顺序匹配全站图库、本场原有同名图片、全站网址模板和本场旧网址模板。
- 在 Hydro 的参赛者管理中切换打星状态后，Home 和 Scoreboard 只给打星队标记 `Unofficial`。打星队在榜上显示 `*`，成绩保留，不占正式名次和奖牌。
- 榜单标题下的 **Filter** 支持按学校（Affiliations）、正式或打星（Categories）筛选，也可选择 Hydro 原榜对当前账号可见的用户组（Groups）。开启比赛的学校显示后即可按学校筛选，跨校队可以通过任一所属学校找到。同一栏可多选，不同栏同时生效。筛选后的排名和 XCPC 汇总按当前队伍重算，奖牌沿用全场结果。
- **组队参赛**。插件优先使用队伍账号的学校。队伍未单独填写时，取报名成员中唯一已填写的学校。跨校队列出各校名称。
- **DOMjudge 奖牌分配**。可以填写固定名额，也可以填写金、银、铜各自的百分比。分母是总榜上有成绩的正式队伍数，XCPC 要求至少通过一题。各档比例之和最多 100%，分别向上取整，同名次取较高奖牌。固定名额按榜单行序占用。两种方式均可填 0 关闭某档。

Hydro Markdown 题面中的 `input1`、`output1` 等样例代码块在完整题面和 Problemset 预览里都会显示编号。中文题面显示「输入样例1」「输出样例1」，英文题面显示「Sample Input 1」「Sample Output 1」。

在 Problemset 点击题卡上的 **samples** 可下载单题样例，文件名为 `1.in`、`1.ans` 等。页首的 **all samples** 下载整场 ZIP，按比赛题号分目录，例如 `B/1.in`。

插件优先配对题目公开附件（Hydro 的 `additional_file`）。从 Polygon 导入时，将题面目录中的 `example.01` 和 `example.01.a` 放进题目附件即可，PDF 题面也能提供下载。附件中的同名 `.in` 和 `.out` / `.ans` 也支持。附件样例按文件名中的数字排序，下载保留原始字节和换行。

没有单独上传的样例对时，插件会检查 `samples.zip` 或 `examples.zip` 附件，可将成对文件放在压缩包根目录或 `sample(s)`、`example(s)` 目录。每个 ZIP 最多 2,048 个条目，压缩包及其中配对样例的解压总量各限 64 MiB。再没有附件样例时，会从当前语言的题面读取 Hydro 输入输出代码块、中英文样例标题，以及 Polygon HTML 的公开样例。下载只取完整的输入输出对。评测数据留在 Hydro 的 `testdata` 中。

## 整场与单题题面 PDF

1. 在「编辑比赛 → DOMjudge UI → 管理比赛题面 PDF」拖入完整题册或点击「选择文件」，核对文件名后点击「上传整册并切分题面」。插件从书签和类似 `Problem A` 的页标题识别分界，识别齐全时直接将对应页面写入各题的 Hydro 中文 PDF 题面。此操作需要各题的编辑权限，修改会反映在题库中。其他语言的题面保留。
2. 扫描件或页码识别不全的题册会进入分页表。按 PDF 阅读器从 1 开始的实际页序填写起止页，点击「保存分页并写入题面」。已经发布的题册也可以在这里调整页码，封面和附录可以只保留在整册。
3. 选手在 Problemset 页首点击 **Problemset PDF** 预览整册，点击题目标题或 **Preview PDF** 预览该题。预览在当前页弹出，点右上角的 **×** 关闭。每道题的编辑页都能看到拆出的 PDF，也可以用 Hydro 自带的题面编辑器单独维护。从 0.8.0 升级的旧题册，在分页表保存一次即可写入原生题面。

同时运行 HydroOJ 5.1.0 和 `rating-system 1.6.28` 的站点，需要在 Rating 插件目录应用题目编辑器补丁并重启 Hydro Web。补丁让「编辑题目」加载 Hydro 5.1 的多语言和 PDF 题面编辑器，并保留只读的题目 Rating。[题目编辑器兼容补丁](compat/rating-system-1.6.28-hydro-5.1-problem-editor.patch)

## 登峰杯四校联赛

0.10.4 适配 `trccpc-cloud 1.0.0`、`hydro-ccs-api 1.1.0`、`cwnupaa-proctor-auth 0.4.0` 和 `rating-system 1.6.28`。在现有 Hydro 插件清单末尾加入本插件，保留 `@hydrooj/scoreboard-xcpcio` 在 `trccpc-cloud` 之前。使用监考桌面端时，首次安装依次应用下面两个补丁，再重启 Hydro Web。从已打过 0.7.1 补丁的环境升级时，直接执行最后两行。0.8.0 使用的监考补丁可继续使用。

```sh
git -C /opt/cwnupaa-proctor-auth apply --check /opt/hydro-domjudge-ui/compat/cwnupaa-proctor-auth-0.4.0.patch
git -C /opt/cwnupaa-proctor-auth apply /opt/hydro-domjudge-ui/compat/cwnupaa-proctor-auth-0.4.0.patch
git -C /opt/cwnupaa-proctor-auth apply --check /opt/hydro-domjudge-ui/compat/cwnupaa-proctor-auth-0.4.0-booklet.patch
git -C /opt/cwnupaa-proctor-auth apply /opt/hydro-domjudge-ui/compat/cwnupaa-proctor-auth-0.4.0-booklet.patch
```

补丁让已取得本场 HTTPS 监考会话的选手切换界面、查看校徽和题目提交记录、预览题面 PDF 并下载公开样例。监考端校验比赛、来源、有效期和账号，Hydro 继续检查每个页面的权限。

### 建赛和导入名单

1. 在同一域创建热身赛、正式赛两场 XCPC 比赛，分别勾选「登峰杯联赛」和「显示学校名称和校徽」。Rating 按各场安排设置。在「CCS 比赛数据接口」的允许清单填写两场各自的 `域ID/比赛ID`，配置直播用户名和密码。
2. 收集每校的「账号导入」工作表，一人一行。学号、校内编号使用文本，后者同校唯一。填写四位入学年份，「联赛参评」「校内参评」均使用「是」或「否」。北电科按负责人填写的「新生」「老生」分组，其他三校的「北电科组别（手动）」整列留空。
3. 用 Python 3 和 `openpyxl` 生成私有导入文件。四列账号密码已齐时，直接运行第二条命令，将其输入路径改为学校原表。遇到空账号时按学校和阶段生成用户名，空密码分别随机生成，已填写的有效账号密码予以保留。若要分发账号，先生成填好的工作簿，再以这份工作簿生成 JSON，这样两处密码一致。

```sh
python3 /opt/hydro-domjudge-ui/league/prepare_roster.py 学校原表.xlsx 已补齐账号.xlsx
python3 /opt/hydro-domjudge-ui/league/prepare_roster.py 已补齐账号.xlsx /root/league-batch.json
```

4. 替换下面的两个比赛 ID，使用运行 Hydro 的管理员 CLI 导入。各校可以分批导入。重试时复用同一个 JSON。导入器为热身和正式两场分别设置专属报名组，追加成员并核对已有身份。遇到占用的账号、密码不一致或同校学号与编号冲突时，报告冲突供负责人核对。工作簿和 JSON 均含登录凭据，应保存在管理员的私有目录。

```sh
hydrooj cli execute "return await require('/opt/hydro-domjudge-ui/league/import-roster.cjs')('/root/league-batch.json', 'system', '热身赛的24位ID', '正式赛的24位ID')"
```

| 学校 | 联赛参评 | 校内参评 |
| --- | --- | --- |
| 北京电子科技学院 BESTI | 2026 级、手动组别为新生且学校确认参评 | 按学校确认的资格，在新生组、老生组分别评奖 |
| 西华师范大学 CWNU | 符合资格的 2026 级 | 学校确认参加本校评奖的 2026 级 |
| 新疆大学 XJU | 符合资格的 2026 级 | 学校确认参加选拔的 2026 级和 2025 级 |
| 中南民族大学 SCMU | 符合资格的 2026 级 | 全部填「否」 |

账号形如 `wu_xju_001` 和 `ft_xju_001`。导入器将两个账号报名到各自场次，按联赛资格设置 Hydro 的打星标记，按校内资格生成校内榜。例如，参加选拔的新疆大学 2025 级选手在联赛打星，在新疆大学选拔榜参评。

### 看榜

DOMjudge 的 **Scoreboard** 默认显示联赛总榜。联赛资格和名次来自 `trccpc-cloud`，队伍首页、学校视图和筛选结果上的奖牌统一取自 DOMjudge 联赛总榜。未选择过分配方式的既有联赛默认采用金 10%、银 20%、铜 30%。展开 **Filter**，可以按学校、正式或打星身份、公开组别组合筛选。例如，选择「北京电子科技学院老生」即可查看该组在联赛中的成绩。空组显示 0 人。XCPCIO 的校内榜按各校规则分组评奖。

**Groups** 与 CCS 共享 `besti_fresh`、`besti_senior`、`cwnu`、`xju`、`scmu` 五个分组 ID。CCS 的 `participants`、`observers` 表示联赛正式和打星身份。校内评奖在对应校内榜查看。Hydro 原生排行榜入口继续打开 XCPCIO，已切换到 DOMjudge 的选手通过 `/contest/<tid>/scoreboard/domjudge` 看榜。

从本仓库恢复已经建立的本地联赛时，使用与建赛相同的 Compose 配置。Web 入口为 `http://127.0.0.1:8788`。

```sh
docker compose --env-file .local/league.env -f local/compose.yaml -f local/league.compose.yaml up -d --wait
```

## 本地练习环境

在仓库根目录执行以下命令。源码运行需要 npm、Docker Compose 和 Linux 容器。

```sh
npm ci --legacy-peer-deps
docker compose -f local/compose.yaml up -d --build --wait
docker compose -f local/compose.yaml exec -T -e NODE_APP_INSTANCE=cli web ./node_modules/.bin/hydrooj cli execute "return await require('/opt/domjudge-ui/local/seed.cjs')()"
docker compose -f local/compose.yaml exec -T web cat /data/domjudge-demo.json
```

第一条命令等待数据库、Web 和沙箱就绪。第二条命令输出比赛地址，第三条命令显示本实例随机生成的本地密码。

- **practice-team** 是预先报名的体验账号。
- **dom-team** 供浏览器测试提交，可用来查看示例评测和榜单。
- **dom-jury** 是本地管理员，可以编辑比赛、回复澄清和管理打印队列。

练习赛使用 XCPC 赛制，时长五小时，含 A+B Problem 和 Relay Distance 两题。再次运行初始化命令会复用进行中的练习赛，结束后会创建新一场。Web 入口只绑定本机回环地址，MongoDB、评测缓存和文件存储使用独立的 Docker 卷。沙箱镜像包含 GCC、G++ 和 Python 3。[本地首页](http://127.0.0.1:8788)

新建的本地练习赛默认启用校徽，金、银、铜牌各设 1 枚。本地初始化会把西华师范大学的示例校徽加入共享库。[校徽来源](https://www.cwnu.edu.cn/images/favicon.png)

```sh
docker compose -f local/compose.yaml stop
docker compose -f local/compose.yaml up -d
```

## Hydro 原生比赛页的模板加载

`@hydrooj/ui-default 4.59.1` 在启动时可能先处理 HTML 请求，随后才读完插件模板。此时 Nunjucks 会缓存原生布局，导致 Rating 比赛卡片缺少样式、倒计时停在「正在计算比赛时间」。本仓库的本地镜像在构建时应用修复。独立部署使用该版本时，在安装或重新安装 ui-default 后，将下方的 `ui_dir` 设为该实例实际加载的包目录，从本仓库运行补丁命令，再重启 Hydro Web。

```sh
ui_dir=/opt/hydro/node_modules/@hydrooj/ui-default
patch --batch --forward --fuzz=0 -d "$ui_dir" -p1 < compat/ui-default-4.59.1-template-ready.patch
```

修复后，启动期间的首次 HTML 请求会等待插件模板就绪。可以打开原生比赛页，确认比赛信息横向排列，倒计时逐秒变化。[模板加载修复补丁](compat/ui-default-4.59.1-template-ready.patch)

## 安装到已有 HydroOJ

已验证 **HydroOJ 5.1.0** 和 **@hydrooj/ui-default 4.59.1**。发布包已包含题面、图片和 CSV 解析依赖。解压后，将包内 `package` 目录放到 Hydro 服务可以读取的位置，用运行该实例的用户执行注册，然后重启 Web 服务。直接使用源码时，先在插件目录运行 `npm ci --legacy-peer-deps`。容器部署使用容器内的绝对路径。

```sh
hydrooj addon add /opt/hydro-domjudge-ui
```

Hydro 直接加载 `index.ts`、`templates/` 和 `public/`。现有站点可继续使用原有评测机。本仓库的 `local/` 用于独立试用。从源码运行 `npm pack` 可生成只含插件和安装说明的 npm 包。

## 浏览器回归测试

测试在独立的本地回归赛中进行。它用裁判账号保存校徽显示开关和奖牌名额，用正式队 **dom-team** 和打星队 **practice-team** 核对 Home、Scoreboard、校徽和奖牌，并检查沙箱评测、榜单弹窗、全场热力图及移动端布局。使用 Edge 时可将环境变量 `PLAYWRIGHT_CHANNEL` 设为 `msedge`。

```sh
npm ci --prefix local
npm test --prefix local
```

运行 `npm --prefix local run test:medals` 可单独验证奖牌的百分比取整、并列边界和校内筛选。

本地镜像就绪后，运行 `npm --prefix local run test:freeze` 可在临时 Hydro 实例里复测 XCPC 封榜。测试覆盖封榜前一秒、封榜时刻和后一秒，并用沙箱实际评测一次 WA 和一次 AC。两支队伍和裁判分别核对公开榜、实时榜、提交弹窗和热力图，最后由裁判在赛后解榜，验证已打开的榜单自动更新。

## 实现依据

插件在 Hydro 原生 handler 完成权限检查后选择模板。文件提交发往带 `tid` 的原生 `problem_submit`，语言选项来自该题的提交表单。XCPC 从设定的封榜时刻起将新提交计为 pending，直到管理员解榜。`src/freeze.ts` 使用 Hydro 的 XCPC 计分规则和提交日志计算当前视图的排名、罚时和一血，Hydro 和 DOMjudge 两种界面共用这份榜单。[Hydro 源码](https://github.com/hydro-dev/Hydro)

选手界面直接使用 NovaJudge（MIT）的 `app/(main)/contest/domjudge.css` 和 `domjudge-scoreboard.css`。导航、队伍首页、计分格、题目列表和提交弹窗的模板对应其 `components/contest/Domjudge*.tsx` 组件。`public/domjudge-ui/contest.css` 补齐 Hydro 的页面基础样式，并适配原生题面和对话框。Roboto 可变字体和 Font Awesome Free 图标随插件分发，授权文件在 `public/domjudge-ui/licenses/`。[DOMjudge 选手手册](https://www.domjudge.org/docs/manual/main/team.html)
