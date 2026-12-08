# 更新日志

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与[语义化版本](https://semver.org/lang/zh-CN/)。

## [1.5.5] - 2026-12-08

### Added —「自动更新」由用户自己选

- 菜单新增「自动更新」二级页：**面板自动刷新（每 60 秒）** 与 **自动同步云端（每 10 分钟）** 两个独立开关，带 `‹` 返回（`Esc` / `←` 也能退）。
- 偏好存 `localStorage['mifit.prefs']`，默认 `{ autoRefresh: true, autoCloud: false }` —— 只做轻量重读，不会在后台替你写云端。
- 自动同步云端走静默模式：**成功不弹提示**，只在失败时提示；隐藏标签页、正在登录或已在同步时跳过该轮。
- 关掉自动刷新后，面板只在打开时读一次，「刷新」按钮的 tooltip 会跟着改口径。

### Changed — 抬头时间说清楚是什么时间

- 菜单抬头「更新于 HH:MM」→ **「同步于 HH:MM」**（最近一次云端同步完成）。
- 面板抬头「更新于 HH:MM」→ **「读取于 HH:MM」**（本面板上次读数）。
  两处都在说数据新鲜度，跟插件版本更新无关；版本号仍只在标题旁 `v1.5.5`。

测试仍 125 条全过。

## [1.5.4] - 2026-12-08

### Changed — 操作菜单重排

- 「数据」标题左缘与条目文字对齐：原来标题自己又加了 8px 左内边距，视觉上被推进去一格；现在同一条竖线上，并加了下边框做分层。
- 标题右侧补「更新于 HH:MM」，取自最近一次成功同步，不再需要展开面板才知道数据新不新。
- 条目统一 29px 行高、左右 8px 留白；右侧状态（本机 40 条 / 云端 252 条 / 已登录 …）右对齐、等宽数字、超长省略。
- 「清除登录态」悬停给红色底衬；所有条目 `:focus-visible` 有描边，键盘操作也能看出焦点在哪。
- 分隔线改用 `.mf-menu__sep`，去掉内联样式；抬头字号层级修正（10px 大写 → 11px/600 正常大小写）。

测试仍 125 条全过。

## [1.5.3] - 2026-12-08

### Fixed — 发布包与仓库字节一致

- 新增 `.gitattributes`（`* text=auto eol=lf`，`.ps1/.bat/.cmd` 保持 CRLF），固定仓库内的换行符。
- 起因：Windows 上 `core.autocrlf=true` 时 `git archive` 会把 `client.js` 转成 CRLF 再打包，Release 附件的 `client.js` 是 187,492 B，而仓库里的 blob 是 184,008 B —— 内容等价但字节不同，下游做校验/镜像会对不上。1.5.3 起导出包与 tag 逐字节一致，已复核。
- `package.json` / `CHANGELOG.md` 去掉 UTF-8 BOM：带 BOM 时 CI 的 `JSON.parse` 会直接抛错（v1.5.3 的前两次发布就是这么挂的），`scripts/mifit_autorecord.ps1` 例外保留 BOM（Windows PowerShell 5.1 需要它才能正确读中文）。
- `package.json` 补 `main: index.js`，npm 包与直连下载都能找到入口。

### Added — 打包守卫

- 新增 `test_packaging.mjs`（28 条）：JSON 可解析、关键文件齐全、无 BOM、`.gitattributes` 的 LF/CRLF 策略、`npm test` 覆盖自身。
- 全套测试 97 → **125 条**全过。
## [1.5.2] - 2026-12-08

### Added — 效率因子 EF（训练卡）

跑量只说明「跑了多少」，EF 说明「练到了没有」：同样的心率能跑得更快，EF 就更高。

- 定义 `EF = 速度(m/min) ÷ 心率(bpm)`，例如 6:00/km + 150 bpm → 166.7 ÷ 150 = **1.11**。
- 取**每周中位数**而不是均值：一次高温、爬坡或放松跑不该把整周拉偏。
- 只收 3:00–15:00/km（180–900 s/km）且心率 80–210 的课次，走跑走与热身不计入。
- 训练卡里给 8 周折线 + 本周数值 + 「较 4 周前 ±x%」，并附一句口径说明；不足两周的数据不显示。

### Changed

- 该区块抽成 `EfCard` 组件并暴露到 `window.__mifitComponents`，渲染层可以脱离浏览器直接验收。
- `test_profile.mjs` 29 → 32 条（组件暴露、数值/涨跌/样本量渲染、空态返回 null）。全套 97 条。

## [1.5.1] - 2026-12-08

### Added — 等效平地配速（GAP）

本机镜像那条 GPS 链路本来就给了逐公里坡度（`km_profile[].grade_pct`），现在把它用起来：

- 明细里的海拔剖面标题会多一句「等效平地配速 5:05/km（实际 5:34/km，地形折算 ×1.096）」。
- 折算用 Minetti (2002) 的跑步能量代价曲线 `Cr(i)`（i 为坡度小数）：
  `Cr = 155.4i⁵ − 30.4i⁴ − 43.3i³ + 46.3i² + 19.5i + 3.6`，平路 `Cr(0) = 3.6`；
  每公里按 `Cr(i)/3.6` 折成等效平地距离，`GAP = Σsec / Σ等效km`。
- 不用「每爬升 100 m 加 1 km」那类经验折算：那只对上坡成立；Minetti 曲线能表达
  「−6% 附近最省、−20% 前后谷底、再陡因为要刹车反而更费」，测试里专门锁了这三点。
- **平路不刷这条**：折算系数与 1 相差不到 1% 就不显示，避免给一条全是平地的大多数课次
  加一句「GAP = 实际配速」的废话。

### Added — 本月 / 本年累计

训练卡底部那行改成「本月 32.0 km · 5 次 · 本年 1317 km · 223 次 · 近 4 周周均 32.5 km · 上次 …」，
数据来自同一份记录表，不额外请求。

### Changed — 测试

- `test_profile.mjs` 19 → 29 条：新增 GAP 的数学性质（上坡 > 1、−6% < 1、−20% 谷底、−30% 回升、
  平路恰好 1）、真数据量级、以及「有起伏才渲染 / 平路不渲染」两条渲染断言。
- `test_training.mjs` 16 → 18 条：本月 / 本年累计。全套 88 条。

## [1.5.0] - 2026-12-08

### Added — 训练卡：把「练得够不够、累不累、强不强」三件事摆到面板上

新增一块「训练」，位于「云端数据」与「这一天」之间，全部本地计算、不额外请求：

- **本周跑量**：最近 7 天距离合计，副标题直接给目标区间（默认 30–40 km，可在
  `trainingModel(rows, { target: [min, max] })` 覆盖）与次数。
- **本周负荷**：小米每条运动自带的 `train_load` 之和（不再自造负荷分），副标题给近四周均值与上周。
- **负荷比 ACWR**：7 天负荷 ÷ 28 天日均负荷。0.8–1.3 舒适区，>1.3 提示、>1.5 报警、<0.8 提示减量周；
  近 28 天不足 6 次时只显示数值并标「仅供参考」，不硬下结论。
- **强度分布**：按小米五区间折算 —— 热身 + 燃脂 + 有氧 = 低强度，无氧 + 极限 = 高强度；
  给出高强度占比，>30% 时按 80/20 原则提示。
- **近 8 周跑量柱**：柱高按窗口内最大值归一，本周用强调色，悬停给具体公里数与次数。
- **比赛预测**：按 Riegel 公式 `t₂ = t₁ × (d₂/d₁)^1.06`，用近 90 天每条 4.5 km 以上的跑外推到
  5K / 10K / 半马并取最好值，标出样本课次。只作参考，不等于实测成绩。

口径与实现都写在 `client.js` 的 `trainingModel()` 注释里；纯函数通过 `window.__mifitPure`
暴露，便于脚本核对（`node .taste-skill/check-training.mjs` 一类脚本可直接跑真数据）。

### Changed — 参考同类项目后的取舍

调研了 GitHub 上几个拿小米 / Garmin / Strava 数据做训练分析的仓库
（`mbarberis99/my-week-os`、`GuillermoMorfin/strava-dashboard`、
`Konano/mi-fitness-data-viz` 等）后确定两个原则：

1. **不重复造负荷分**：小米的 `train_load` 已经按心率区间与时长加权，自造的 TRIMP 只会和它打架；
2. **只上能自证的口径**：ACWR 与 80/20 都有公开定义，页面上的每个数字都能指回一条公式，
   而不是「算法认为你累了」。

### Fixed — 细节

- 「连续训练 N 天」改成从今天或昨天起往回数；今天还没跑不算断，没有连续天数时整段不显示
  （原先会在隔天跑过的情况下显示「0 天」）。
- 四列瓷砖的副标题压缩成短句（「目标 30–40 · 5 次」），避免在 480px 抽屉里被省略号吃掉关键信息。

## [1.4.5] - 2026-12-08

### Fixed — 测试不再依赖「本机正在跑服务」

- `test_profile.mjs` 原先无条件请求 `127.0.0.1:8788/activity` 取一节真课次；
  CI 上没有本机服务，`fetch failed / ECONNREFUSED 8788` 直接让流水线变红。
  现在数据来源有优先级：显式传参 > 本机服务（1.5 秒超时）> 仓库内样例，并打印实际来源。
- 新增 `testdata/profile-sample.json`：10.1 km 课次的**脱敏** GPS 汇总（只有海拔上下界、
  累计爬升/下降、10 段公里坡度，不含经纬度与逐秒序列），1.8 KB。
- `MIFIT_OFFLINE=1` 可强制走样例；CI 的 UI 测试步骤已固定设置该变量。
## [1.4.4] - 2026-12-08

### Added — 数据不再「挂载时算一次」

- 打开面板即重新拉取（本机镜像 / 云端状态 / 汇总 / 记录），副标题显示「更新于 hh:mm」。
  原先 `load()` 只在组件挂载时跑一次，页面开了一整天，芯片上的「本机 N 条」还是早上的数字。
- 面板开着时每 60 秒静默刷新（`load({quiet:true})` 不切 loading，不会每分闪一次「刷新中」）；
  切回标签页且距上次刷新超过 30 秒时补一次，手机端休眠回来也能看到新数据。
- 面板头部新增「刷新」按钮，走非静默路径，有可见反馈。

### Added — 持续集成

- `.github/workflows/ci.yml`：push / PR 触发，跑语法检查、60 条 jsdom UI 测试、版本与 CHANGELOG 一致性。
- `devDependencies`（react 18 / react-dom 18 / jsdom 24）+ `package-lock.json`，`npm ci && npm test` 一条命令跑全部测试；
  之前测试依赖一个临时目录里的 node_modules，仓库本身跑不起来。

### Fixed

- `.gitignore` 里一行注释是乱码（早期按 ANSI 写入的中文），重写为 UTF-8；顺带忽略 `.npmrc`。
## [1.4.3] - 2026-12-08

### Fixed — 文字发虚、菜单右侧被裁

- 弹出层 keyframes 里带 `scale(.985)` 又常驻 `will-change: opacity, transform`：Chrome 按起始缩放把整个菜单先光栅化一次，再放大回 1 —— 文字因此发虚、细笔画出现锯齿（截图里的「毛边」）。三处弹出动画（菜单 / 面板 / 提示条）去掉缩放，只保留位移与淡入，并移除 `will-change`。
- `.mf-menu` 补 `overflow-x: hidden` 与 `max-width: calc(100vw - 16px)`；`.mf-menu__hint` 改为可收缩 + 省略号。原先最长的一行（已登录账号）把整行撑破盒子，值被右边缘切掉，看起来像「字少了一半」。
- 菜单定位 `left` 取整：非整数坐标让文字落在半像素上，横向细笔画发灰。

### Changed

- 菜单宽度常量与 CSS 宽度对齐（260 → 272），避免测量与实际不一致导致贴边。
## [1.4.2] — 2026-12-08

### 修复
- **版本徽标写死在代码里**：面板头一直显示 `v1.3.8`，跟 `package.json` 完全脱钩。改为 `scopeView()` 每次请求实时读 `package.json` 返回 `version`，客户端渲染 `v${scope.version}`；服务端没这个字段时干脆不显示，不再出现「假装是最新」的假版本号。
- **详情区长文本被裁**：`.mf-table td` 的 `nowrap` 会继承进展开区，坡度说明、分段说明都被截在面板边上。`.mf-detail td` 补回 `white-space: normal`。
- **表格横向溢出、心率列被截**：`colgroup` 写死像素宽（合计 532px）加上单元格内边距后超过面板内宽，最后一列被裁掉。改用 `table-layout: fixed` + `th:nth-child(n)` 百分比列宽（20/14/15/12/16/23），六列完整落在面板内，不再出现横向滚动。
- **表头「日期 ↓」折行**：排序按钮改成 `inline-flex + nowrap`，图标和文字同行。
- **详情展开区与面板同色**：详情单元格背景就是 `surface-2`，里面的每公里/时间分段瓷砖也用 `surface-2`，等于隐形。瓷砖改为 `surface` 底 + 1px 描边，暗色是下凹的井、亮色是白砖。
- 曲线填充改用新令牌 `--mf-area`（暗色 10% 白、亮色 7% 黑），此前写死 `rgba(255,255,255,.10)`，亮色主题下曲线下面是灰块。
- 「这一天」当天课次行去掉每行都画的上边线（首行会多一条），时间改等宽数字。

### 变更
- 详情区全面令牌化：新增 `.mf-detail__kv / __k / __v / __note / __csv`、`.mf-zone / __legend / __dot`、`.mf-tiles / .mf-tile` 等类，删掉详情区 20 余处内联样式（含写死的 `rgba(255,255,255,0.04)`）。
- 表格单元格内边距 9px → 8px，与卡片内边距对齐。

### 测试
- `test_toast` 22 / `test_profile` 19 / `test_export` 19 全过；`impeccable detect` → `[]`；真 GUI 截图核对了展开详情、每公里瓷砖与表格六列。

## [1.4.1] — 2026-12-08

### 修复（这次是根因，不是调样式）
- **整个界面的字号被宿主 16px 盖掉**：`.mifit-root button, input, select { font: inherit }` 这个 `font` 简写会把 `font-size` 一起重置，且权重 (0,1,1) 高于 `.mf-btn`/`.mf-menu__item` (0,1,0)——所以按钮、菜单项、分段控件全都按 16px 渲染，令牌里的 10.5–13.5 从来没生效。改为只继承 `font-family`，一改之下整屏回正常比例。
- **指标区出现「空位」**：9 个指标是 3+3+3 三组，2 列布局每组都留一个空洞。改成 3 列后 9 项正好三行，无空洞。
- 内联字号（29 处 9.5/10/11/12/13/15）统一到 `--mf-fs-*` 令牌；记录列表的 1px 虚线分隔改成实线细线。

### 变更
- 指标格从「标签左 / 数值右」的读数行改成**瓷砖**：surface-2 底、9px 圆角、标签在上、17px 数值 + 10.5px 单位、10px 补充说明——对齐 Apple Health / Withings / Oura 的指标格做法（数字大、单位小、说明更小），而不是把标签和数字拉到两端。
- `docs/DESIGN.md` 增补「类型尺度的坑」，把 `font` 简写这条写进规范。

### 测试
- `test_toast` 22、`test_profile` 19、`test_export` 19 全过；真 GUI 截图核对菜单、面板、表格三处。

## [1.4.0] — 2026-12-08

### 变更（整套界面重做：从「卡片堆」改成「仪表读数」）
- **去卡片化**：卡片不再是「框」，改成用上方 1px 细线分段的区块；删掉彩色左边框、状态条、嵌套框。信息靠字号、字距、细线建立层级。
- **读数对齐**：概要改 2 列读数网格——标签在左、数值右对齐（等宽数字）、补充说明在下，取代原来的大数字瓷砖；奇数项自动占满整行。
- **表头吸顶 + 展开行左侧 1px 强调线**；行悬停改为整行淡染，排序箭头改用图标并随方向切换。
- **统一图标系统**：内置 16×16 / 1.5px 描边的内联 SVG 图标（关闭、上下左右箭头、排序、加载），替换全部 unicode 字形图标。
- **表面处理**：滚动条、::selection、::placeholder 统一主题化；模态遮罩压暗降到 16% 并去掉 backdrop-filter；面板出现动画改为 220ms 位移 + 淡入。
- **令牌重整**：--mf-surface/-2/-3、--mf-text/-2/-3（深色 text-3 5.9:1、亮色 4.8:1）、半径 6/9/12、字号 10.5–15 六档；亮色主题同名覆盖。
- docs/DESIGN.md 按新令牌与组件重写（含交互规则、可访问性检查项）。

### 测试
- test_toast 23 项、test_profile 20 项、test_export 20 项全部通过；impeccable detect 无 finding。
## [1.3.8] — 2026-12-08

### 修复
- **点胶囊弹出菜单「僵硬/跳一下」**：`@keyframes mf-pop` 原来把 `transform` 收到 `none`，直接盖掉了菜单上方展开所需的 `translateY(-100%)` —— 前 120ms 菜单先掉到胶囊下方再弹回，看起来就是硬跳。现在锚点位移走 CSS 变量（`--mf-menu-y`），动画从 `锚点 + 8px` 滑到位，缓动换成 `cubic-bezier(.22,1,.36,1)`（170ms），并从胶囊一侧展开（`transform-origin` 跟随上下方向）。
- **打开详情后旁边发虚**：遮罩原来的 `backdrop-filter: blur(1.5px)` 把整个界面糊掉，去掉；压暗从 34% 降到 18%，面板投影从 `0 18px 50px 46%` 收到 `0 6px 18px 26%`，不再在面板四周形成一圈「雾」。

### 变更
- 胶囊按下有 1px 下沉反馈（`:active`），展开箭头旋转更顺。

## [1.3.7] — 2026-12-08

### 修复
- **抽屉不再压在窗口按钮上**：面板原来是 `top: 0` 整高贴边，头部的「同步 / 云端全量 / ✕」正好叠在 DSH 标题栏的最小化/最大化/关闭上，看起来像重影。现在改为内缩抽屉（`top: 52px`、`right: 12px`、`bottom: 12px`、圆角 14px），标题栏和窗口按钮完全露出来。
- **遮罩也让开标题栏**：`.mf-scrim` 从 `inset: 0` 改成 `inset: 52px 0 0`，面板打开时窗口按钮仍可点。
- **头部不再截断**：标题改成两行——第一行「小米运动健康 + 版本徽标」，第二行状态文案；窄窗口下也不会被压成「云端…」。

## [1.3.6] — 2026-12-08

### 修复
- **「点出来关不掉」**：菜单头行右侧加了 ✕（原来只能点空白处或按 Esc）；面板右上 ✕、底部说明与 Esc 仍然有效，三个入口任选其一都能关。
- **看不出自己跑的是哪版**：面板标题右侧现在显示 `· v1.3.6`。看到的仍是旧样式（浮卡、没有头部）就说明页面还在用旧 bundle，刷新页面（Ctrl+R）即可。

### 变更
- 菜单标题行改成 `.mf-menu__head`（左「数据」右 ✕），菜单宽度维持 260px。

## [1.3.5] — 2026-12-08

### 修复
- **云端同步不再「部分失败」**：`service/mifit_mcp.py` 会以子进程方式调用同目录脚本（`mihlth.py` / `mifit_session.py` / `mifit_health.py` / `mifit_cloud_pull.py`），1.3.2–1.3.4 的包里漏了这四个文件，云端同步报 `can't open file …/service/mihlth.py`。现在四个模块随包发布，实测 `sport / daily / raw` 三步 `rc=0`，增量一次 7–8 秒（首次全量约 50 秒）。
- **提示条（toast）行为按「点/没点」分开**：没点 → 3 秒自动消失；点一下 → 固定，直到点别处 / 按 Esc / 再点它自身；面板打开时结果写在面板正文里，不再攒一个「关掉面板后才冒出来」的旧提示。
- **面板打开时不再叠菜单**：点胶囊就是开/关抽屉，菜单不会压在面板内容上。
- **`config.local.json` 路径不再写坏**：安装器会先校验 `--workspace` 指向的目录真实存在（此前被按 ANSI 写坏的中文路径会让服务把数据写进仓库，长出 `athlete/`）。

### 变更
- **面板改成右侧抽屉**：整高滑出、`min(480px, 100vw)` 宽，带一层薄遮罩；点遮罩、按 Esc、点右上 ✕ 都能关，不再是一张压在聊天记录上的浮卡。
- **面板头部新增「同步」「云端全量」**：不用先点胶囊菜单，打开面板就能直接操作；`↑ 顶部` 与 `✕` 保留。
- **胶囊菜单自适应**：上方放不下时自动翻到胶囊下方；宽度 260px，滚动容器高度收到 `min(64vh, 420px)`。
- 服务端数据根目录改为 `MIFIT_HOME`（插件拉起时注入，缺省回落到工作目录），`mifit_local.py` / `mifit_health.py` / `mifit_cloud_pull.py` / `mihlth.py` 里不再写死本机路径。

## [1.3.4] — 2026-12-07

### 修复
- **客户端胶囊不再消失**：`client.js` 的 `__ModuleLoader__.load({ id })` 从 `@local/dsh-plugin-mifit` 改为 `dsh-plugin-mifit`，与 `cordis.patch.yml` 的 `name` 和宿主侧的 bundle id 一致。此前宿主按包名挂载时会出现 `loaded without registering "dsh-plugin-mifit"`，胶囊、菜单、面板整体不显示（控制台只有一行 warning）。
- `docs/API.md` 的示例响应不再写死本机路径（改为 `<你的数据目录>`）；`render_day.mjs` 默认工作区改为 `MIFIT_WORKSPACE` 环境变量或占位路径。

## [1.3.3] — 2026-12-07

### 修复
- npm 包不再包含 `service/__pycache__/*.pyc`：`files` 增加 `!**/__pycache__` 负向排除（1.3.2 首次发布时把本地字节码带了进去；包版本不可覆盖，故以 1.3.3 重发）。

## [1.3.2] — 2026-12-07

### 新增
- **插件自带 Python 服务**：`service/` 放 `mifit_mcp.py` / `mifit_local.py` / `mifit_cloud.py` / `vhd_carve.py` / `ext4_read.py`（纯标准库）。clone 下来就能跑，不再依赖某个工作区里的 `scripts/` 目录。
- **安装器** `install.mjs`（`install.ps1` / `install.sh` 包装）：建链接或 `--copy`、写 `config.local.json`、把 `@local/dsh-plugin-mifit` 注册进 profile 的 `dependencies` 与 `dsh.profile.bundles`、检查 Python 与自带服务文件；带 `--uninstall` / `--dry-run`。
- **`docs/INSTALL-ALL.md`**：一整套清单——每个组件由谁提供、三分钟路径、参数表、云端与本机两条通道的开启步骤、自检、卸载、常见问题。
- **GitHub Packages 自动发布**：`.github/workflows/publish.yml` 在打 `v*` tag 时用 `GITHUB_TOKEN` 把包发到 `npm.pkg.github.com`（scoped 为 `@mengxing123456789/dsh-plugin-mifit`），本地不需要 `write:packages` 权限。

### 变更
- `index.js`：服务脚本优先用插件自带的 `service/mifit_mcp.py`（存在即用），没有才回退 `$MIFIT_HOME/scripts/mifit_mcp.py`；`MIFIT_SCRIPT` 仍可覆盖。
- `index.js`：端口从「只认 `MIFIT_PORT`」改为「`MIFIT_PORT` > `config.local.json` 的 `port` > 8788」。
- `package.json`：`files` 增加 `service/`、`install.*`、`CHANGELOG.md`；加 `publishConfig` 指向 GitHub Packages。

## [1.3.1] — 2026-12-07

### 变更
- README 的「架构」从等宽 ASCII 框图换成手绘 SVG（`docs/images/architecture.svg`，矢量、可缩放、跟随页面宽度），并附 2× 栅格版 `architecture.png` 给不认 SVG 的阅读器。图里把三条判定链直接标在对应的进程框上，不再是图外一段文字。

### 说明
- 仅文档与图示，`index.js` / `client.js` / `mifit_mcp.py` 未改动，行为与 1.3.0 一致；升级可直接覆盖文件。

## [1.3.0] — 2026-12-07

### 新增
- **记录表类型筛选**：全部 / 跑步（含跑步机）/ 健走 / 骑行 / 其它，与日期范围一起在本地过滤，不重复请求。
- **导出记录表 CSV**：把当前筛选结果导成 `date / time / type / distance_km / duration_s / pace_s_per_km / avg_hr / max_hr`，本地拼装、带 BOM、不上传。
- `scripts/mifit_autorecord.ps1`：后台替你在 App 里点「记录」（`-Mode adb` 走 `adb shell input tap`，`-Mode window` 给 Androws 窗口投鼠标消息，不抢焦点）；配套 `scripts/autorecord.json` 模板，`-DryRun` 先看计划。
- `docs/DATA.md`：数据字典——两条通道的粒度对照、运动/逐秒/睡眠/GPS 字段与单位、为空的含义、一致性校验怎么读、时区口径。
- README「要装什么」章节：写明云端通道只要账号、本机镜像通道必须装 Androws + 小米运动健康 App，并配 App 图标；补 1 Hz 序列需要点「记录」的说明。
- 发行包：Release 同时提供源码 zip 与 `npm pack` 生成的 tgz（可离线 `npm i ./dsh-plugin-mifit-1.3.0.tgz` 安装）。

### 修改
- README 文件说明补「改一个文件会牵动什么」对照表，并给出四条边界（Host / 浏览器 / 外部脚本 / 测试与文档）。
- 前置条件表里的「安卓数据」一行指向新的「要装什么」章节。

### 测试
- `test_toast.mjs` 22 条、`test_profile.mjs` 19 条、`test_export.mjs` 19 条全部通过；`node --check` 两个入口通过。
## [1.2.0] — 2026-12-07

### 修复
- **界面完全不渲染（胶囊消失）**：DSH 按包名定位客户端 bundle，profile 里以 `@local/dsh-plugin-mifit` 安装、而 `package.json` 的 `name` 是 `dsh-plugin-mifit`，两者对不上时宿主静默跳过客户端半边（控制台无报错，后端路由照常可用）。README 故障排查新增该现象与处理方式，`cordis.patch.yml` 的 bundle 行名同步为 `dsh-plugin-mifit`。

### 文档
- 故障排查补「服务接口能用但界面没有胶囊」「改了 client.js 没变化」两条。

## [1.1.0] — 2026-12-07

### 新增
- **导出 CSV**：「这一天」卡内一键导出 1 分钟心率与睡眠分期（`kind / time / value / unit / extra` 五列，RFC 4180 转义，带 BOM 便于 Excel 直开）。全部在浏览器本地拼装，不经后端、不上传。
- **复制摘要**：底部按钮把服务状态、云端与镜像条数、当天心率点数与睡眠段数拼成 Markdown，写入剪贴板。
- `test_export.mjs`：19 条断言，覆盖 CSV 转义、时间不可解析的行、空数据与导出接线。
- `CHANGELOG.md`、README「文件说明」表（逐文件说明用途）。

### 修改
- README 补全：安装三种途径（发行版 / clone / GitHub Packages）、开发命令、逐文件说明。
- 许可年份与 `LICENSE` 对齐（2026）。

### 修复
- 导出按钮在数据未载入时不再出现（避免点出空表）。

## [1.0.0] — 2026-12-06

首个公开版本。

### 新增
- Host 半边：本机服务探活、自动拉起 Python、30s 看门狗、`GET /api/mifit/scope`、配置层（env > `config.local.json` > 默认值）、工作区作用域判定（`workspace` / `global`）。
- 浏览器半边：胶囊 + 菜单 + 六块面板（连接 / 云端数据 / 这一天 / 记录表 / 明细 / 底部操作）、1 分钟心率面积图、睡眠分期色带、逐秒曲线、海拔剖面（逐公里台阶 + 坡度色带）。
- 云端同步：增量 / 全量两种模式、进度与耗时、401 自动用 `passToken` 续票并重试一次。
- 设计令牌体系与 `mf-*` 组件层，跟随宿主暗/亮主题。
- 测试：`selfcheck.mjs`（端到端 8 项）、`test_profile.mjs`（19）、`test_toast.mjs`（22）、三个渲染冒烟脚本。
