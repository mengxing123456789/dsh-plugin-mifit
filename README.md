# dsh-plugin-mifit · 小米运动健康连接器

> 在 DeepSeek Harness（DSH）的对话界面里直接看小米运动健康的数据：运动记录、逐秒心率、睡眠分期、GPS 轨迹与海拔剖面，一键同步云端、免扫码续期登录态。所有数据留在本机。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-3c873a.svg)](https://nodejs.org)
[![CI](https://github.com/mengxing123456789/dsh-plugin-mifit/actions/workflows/ci.yml/badge.svg)](https://github.com/mengxing123456789/dsh-plugin-mifit/actions/workflows/ci.yml)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#兼容性)

---

## 这是什么

小米运动健康（Mi Fitness / `com.mi.health`）的数据有两份，都不好直接用：

| 数据 | 在哪 | 拿法 | 要装什么 |
| --- | --- | --- | --- |
| 全历史运动 / 睡眠 / 心率 / 步数 | 小米云端 `hlth.io.mi.com` | 官方 App 同一套接口，需要 `serviceToken` / `passToken` | **不用装**，有小米账号就能拉 |
| 1 秒级逐秒序列 + 完整 GPS 轨迹 | 手机本地（Androws 安卓虚拟机的 `userdata` 镜像） | ext4 直读，不需要导出、不需要 ADB | **要装**：Androws + 里面装「小米运动健康」并登录同一账号 |

这个插件把两条通道接成一个 DSH 插件：**胶囊**常驻输入框上方，点开是**面板**；面板里能同步、能看数据、能续期登录态。

不做的事：不改你的训练计划、不上传任何数据、不模拟打卡。它只读。

---

## 要装什么（两条通道各自的前置条件）

两条通道互相独立，只装一条也能用，缺的那条在面板里会显示成「未配置」而不是报错。

### ① 云端通道：一个小米账号就够

只要在面板里点「登录」走一次扫码（或已有登录态直接点「同步」）。插件走的是小米运动健康 App 自己的接口，Token 过期时用 `passToken` 免密续期，不需要你重新扫码。

### ② 本机镜像通道：要装 Androws + 小米运动健康 App

<p align="center">
  <img src="./docs/images/mi-fitness-app.png" width="88" alt="小米运动健康 App 图标">
  <br><sub>本机通道依赖这个 App：小米运动健康（<code>com.mi.health</code>）</sub>
</p>

1. **装 Androws**：Windows 上的安卓虚拟机（[androws.cn](https://www.androws.cn)），装好并让它把 `userdata.img` 落在本机。
2. **在里面装「小米运动健康」**（AndrowsStore 搜名字，或把 APK 拖进 Androws 窗口安装），用**和云端同一个账号**登录，并允许它读取运动与健康权限。
3. 打开 App 的「健康」页，让它同步一次；插件的本机通道只读它的数据库与 GPS 轨迹文件，不会改动 App 任何设置。
4. 在 `config.local.json` 里把 `home` 指到工作区、把 `script` 指到 `scripts/mifit_mcp.py`（见[配置](#配置)）。

> **1 Hz 序列需要 App 里点「记录」**：小米运动健康的逐秒序列不是常开的，要在 App 里手动开始一次「记录」（运动模式下更完整）。想让它常驻，用仓库里的脚本替你点——不抢占鼠标、不联网：
>
> ```powershell
> # 只看计划：
> pwsh -File scripts/mifit_autorecord.ps1 -DryRun -Mode window
> # 每 60 分钟点一次（window 模式不需要 adb）：
> pwsh -File scripts/mifit_autorecord.ps1 -Mode window -IntervalMinutes 60 -TapX 900 -TapY 640
> ```
>
> `-Mode adb` 走 `adb shell input tap`（需先装 platform-tools 并在 Androws 里打开 adb 调试）；`-Mode window` 直接给 Androws 窗口投递鼠标消息，不抢焦点。坐标与窗口标题可写进 `scripts/autorecord.json`。


---

## 特性

- **胶囊 + 抽屉面板**：胶囊显示「本机镜像已连接 · 云端已登录 · 刚刚」；点开是右侧整高抽屉（`min(480px, 100vw)`），六块内容（连接 / 云端数据 / 这一天 / 记录表 / 明细 / 底部操作），头部直接有「同步」「云端全量」与 `✕`。
- **一键同步**：云端全量同步带进度条与耗时；401 时自动用 `passToken` 续票并重试一次，不用重新扫码。
- **逐秒细节**：本机镜像通道给 1 Hz 心率与 GPS，云端通道给 1 分钟心率与全历史聚合，两个粒度在界面上分开标注，不混淆。
- **这一天**：1 分钟心率曲线（面积图）+ 睡眠分期色带（深睡/浅睡/REM/清醒，按真实钟点定位）+ 静息心率 + 当天课次。
- **记录表**：日期 / 类型 / 距离 / 时长 / 配速 / 心率，行可展开看明细；按 30 天 / 90 天 / 全部筛选，另有 **类型筛选**（全部 / 跑步 / 健走 / 骑行 / 其它）；全部在本地过滤，不重复请求。
- **本机记录全量导入（不用逐条点）**：打开面板自动重扫本机镜像（约 0.5 秒），App 同步过的记录一次全部进来；随后后台批量解析每条明细（42 条约 1–2 秒，并发 3），点任意一行秒开。「本机」页会显示「正在后台导入 N/M → 已全部导入」。
- **导出记录表**：把当前筛选结果（日期 / 类型 / 距离 / 时长 / 配速 / 心率）导成 CSV，本地拼装、带 BOM、不上传。
- **效率因子 EF**：`速度(m/min) ÷ 心率(bpm)` 的周中位数折线 + 较 4 周前涨跌；跑量之外的第二条「练到了没有」。
- **训练卡**：本周跑量 / 本周负荷 / 负荷比 ACWR / 强度分布四块瓷砖，加近 8 周跑量柱与比赛预测（Riegel 外推 5K / 10K / 半马）。全部本地计算，口径写在代码注释里。
- **海拔剖面**：本机 GPS 平滑后的逐公里升降台阶图 + 坡度色带，鼠标悬停给数字；有起伏时标题多一行**等效平地配速**（Minetti 曲线折算，平路不显示）。
- **导出 CSV**：「这一天」里一键把 1 分钟心率与睡眠分期导出成一张表（`kind / time / value / unit / extra`），浏览器本地拼装，不经过任何服务器。
- **复制摘要**：底部把当前状态拼成 Markdown（服务状态、云端与镜像条数、当天心率点数与睡眠段数），贴进笔记或聊天即可。
- **暗 / 亮主题**：跟随 DSH 宿主主题（`data-theme` 与 `prefers-color-scheme`），面板与胶囊共用一套 CSS 变量。
- **键盘可达**：`Esc` 关面板，菜单支持 `↑ ↓ Enter`，胶囊与按钮都有 `aria-*`。
- **面板可拖拽改尺寸**：拖左边缘改宽（380–960）、拖下边缘改高、拖左下角同时改，双击复位；尺寸写进 `localStorage`，刷新后保留。
- **松手不闪**：尺寸落 DOM、React 提交、撤拖拽光标、撤合成层分成四步跨两帧，收尾不再整块重排。
- **同步有多快**：254 条记录、30 天窗口下「同步云端」实测 **9.4 秒**（daily 0.6 s + raw 2.2–2.9 s + sport 3.8–4.5 s，串行执行）；数据是增量的，只补上次同步之后的部分。
- **13 类云端明细不缺项**：心率 1 分钟 / 睡眠分期 / 步数 / 卡路里 / 活动强度 / 血氧 / 压力 / 静息心率 / VO2max / 训练负荷 / 活力值 / 有效站立 / 点测心率。心率与睡眠每次同步增量补；其余 11 类每 7 天自动刷新一次（30 天窗口 + 按时间合并，400 天历史不会被截断），`GET /cloud/finest` 的 `others` 块能看到每一类的行数与最后日期。
- **训练负荷**：本周 vs 近四 4 周、负荷比 ACWR、强度分布、近 8 周跑量、**体能与疲劳曲线**（CTL 42 天 / ATL 7 天 / Form，`1−e^(−1/T)` 递推，与 Elevate、GoldenCheetah 同口径）、**状态五档分带与彩带**（−30 / −10 / 5 / 25）、**荷升**（7 天 CTL 变化）、**单调性与压力**（Foster）、有氧效率 EF 趋势、比赛预测（Riegel）、12 周热力格、个人最佳。指标出处见 [`docs/REA-NOTES.md`](docs/REA-NOTES.md)。
- **负荷口径可切换**：训练卡右上角三选一——**小米**（默认，直接用 `train_load`）/ **TRIMP**（Banister：分钟 × ΔHR × 0.64·e^(1.92·ΔHR)）/ **rTSS**（小时 × IF² × 100，阈值配速取近期最快 5km+ 配速）。切换后只重算本地展示与聚合，不改云端数据；缺心率或配速的课次自动退回小米值。
- **有氧解耦（Pa:Hr）**：每公里分段 ≥4 段且带心率的课次，详情里给出「前后半段 心率÷速度 比值差」；>5% 判「高于有氧阈」、3–5% 判「临界」，间歇课或配速缺失不出数（显示为空而不是猜）。
- **提示条（toast）**：没点它 → 3 秒自动消失；点一下 → 固定，直到点别处 / 按 `Esc` / 再点它自身；同步期间显示进度，结果写回面板正文，不会在关面板后补弹。
- **自动更新由你定**：菜单 →「自动更新」里四个独立开关——「面板自动刷新（每 60 秒，默认开）」「自动同步云端（每 10 分钟，默认关）」「自动检查插件更新（每 12 小时，默认开）」「自动安装插件更新（默认关）」。数据自动同步会写云端缓存，所以默认关闭；插件自动安装只对 git 克隆生效（`git pull --ff-only`），npm 安装只提示不擅动。设置存本机浏览器，关掉后只有手动点同步/刷新/检查才会取数。菜单抬头显示「同步于 HH:MM」（最近一次云端同步完成时间），面板抬头显示「读取于 HH:MM」（本面板上次读数时间）——都是数据新鲜度，不是插件版本。
- **零依赖**：Host 半边与浏览器半边只用 Node 内置模块与 DSH 提供的 `react`；不需要 `npm install`。

---

## 架构

<p align="center">
  <img src="./docs/images/architecture.png" alt="dsh-plugin-mifit 架构：DSH 宿主进程（index.js）、浏览器（client.js）、本机 Python 服务（mifit_mcp.py），以及云端与本机两条数据通道" width="100%">
</p>

<p align="center"><sub>矢量版：<a href="./docs/images/architecture.svg">docs/images/architecture.svg</a>（可无限放大，改图直接编辑这个文件）</sub></p>

图里三件事：`index.js` 只管进程与作用域，从不进浏览器；`client.js` 在浏览器里画界面，**直接**打回环 `127.0.0.1:8788`；Python 服务同时握着云端接口与 Androws 的 ext4 镜像，两条通道各自标来源与粒度。

三条判定链：

1. **该不该显示胶囊**：DSH 的插件 bundle 是 profile 级的，所有工作区都会加载。`index.js` 用「会话目录名 = 工作区路径的编码」判断当前会话是否属于本工作区，再把结果给前端。`MIFIT_WORKSPACE` 留空 = 所有会话都显示。
2. **服务是否活着**：`unknown → starting → up / down / port_conflict` 状态机；路由被访问时补一次后台探活，另有 30s 看门狗。端口被别人占了只报告，不抢。
3. **数据从哪来**：面板每个区块都标注来源（`本机镜像` / `hlth.io.mi.com`）与粒度（1 分钟 / 1 秒），避免把聚合值当原始值。

细节见 [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)，接口见 [`docs/API.md`](./docs/API.md)，设计令牌见 [`docs/DESIGN.md`](./docs/DESIGN.md)，发版见 [`docs/PUBLISHING.md`](./docs/PUBLISHING.md)。

---

## 文件说明

仓库里每个文件都是干什么的、为什么在这里：

> 一句话边界：`index.js` 只跟 DSH 宿主和本机 Python 服务打交道，从不碰 React；`client.js` 只跟 `127.0.0.1:8788` 打交道，从不 spawn 进程；`scripts/` 里除 `pull_finest.py`（最细数据补拉，服务会调用）外都是给你手动跑的工具；`test_*.mjs` 只读源码不写文件；`docs/` 全是给人读的，改代码不必同步（除非改了路由/令牌/发布流程）。

| 文件 | 作用 | 说明 |
| --- | --- | --- |
| `index.js` | **Host 半边**：探活本机服务、必要时拉起 Python、30s 看门狗、注册 `GET /api/mifit/scope`、配置解析（env > `config.local.json` > 默认值） | DSH 主进程加载；改完要重载插件或重启 DSH |
| `client.js` | **浏览器半边**：胶囊、菜单、六块面板、图表（心率 / 睡眠 / 海拔 / 逐秒）、同步与续期、导出 CSV、复制摘要、设计令牌与全部 `mf-*` 样式 | 单文件 bundle（约 150KB），只在 web 平台加载 |
| `cordis.patch.yml` | DSH 的插件补丁：声明入口与客户端注入点 | 不要手改，除非要改注入的 UI 包 |
| `package.json` | 包元信息、`exports`、`files`（决定发布内容）、`scripts`（check / selfcheck / test:*）、`dsh.client` 注入声明 | `engines` 写明 Node 与 DSH 版本范围 |
| `config.example.json` | 配置模板（`home` / `script` / `python` / `workspace` / `autostart`） | 复制成 `config.local.json` 再改；后者已被忽略 |
| `config.local.json` | **本机**真实路径（不提交） | 只在你自己的机器上存在 |
| `service/`（5 个 `.py`） | **插件自带的 Python 服务**：`mifit_mcp.py` 起 HTTP 与两条通道，`mifit_local.py` 适配 Androws 镜像，`mifit_cloud.py` 管云端登录续期，`vhd_carve.py` / `ext4_read.py` 解镜像 | 只用标准库；改服务时同步 `<workspace>\scripts` 那份 |
| `install.mjs` | 安装器：建链接（或 `--copy`）、写 `config.local.json`、把 `@local/dsh-plugin-mifit` 注册进 profile 的 `dependencies` 与 `dsh.profile.bundles`、检查 Python 与服务文件 | 改安装流程时同步 `docs/INSTALL-ALL.md` |
| `install.ps1` · `install.sh` | 上面安装器的 Windows / POSIX 包装 | 只做参数透传与 Node 检查 |
| `locale/zh.json` · `locale/en.json` | 界面文案（中文 / 英文） | 新增文案要两边都加，缺键回退中文 |
| `icon.svg` | 插件图标（DSH 插件管理页显示） | 纯矢量，无外部资源 |
| `docs/ARCHITECTURE.md` | 进程模型、状态机、工作区判定三态、数据粒度对照、测试策略 | 改架构时同步更新 |
| `docs/API.md` | `scope` 路由全字段、13 条本机路由、错误约定、同步耗时参考 | 改路由/字段必须同步 |
| `docs/DESIGN.md` | 设计令牌表、组件清单、交互规则（toast 三种停留、菜单 portal 的原因）、可访问性 | 改样式前先看这里 |
| `docs/PUBLISHING.md` | 发版流程：Release（tag + zip + CHANGELOG）、GitHub Packages（scope 包名与 `write:packages` 权限）、版本号约定 | 发新版本照着走 |
| `docs/images/mi-fitness-app.png` | README 用的「小米运动健康」App 图标（从本机桌面图标裁出，等比放大到 160px） | 说明本机通道依赖哪个 App |
| `docs/images/architecture.svg` | README 顶部的架构图（手写 SVG，矢量，可缩放；同目录 `.png` 是 2× 栅格版，给不认 SVG 的阅读器） | 改进程/路由关系时同步重画 |
| `scripts/mifit_autorecord.ps1` | 后台替你在 App 里点「记录」（`-Mode adb` 走 adb tap，`-Mode window` 给 Androws 窗口投鼠标消息，不抢焦点） | 1 Hz 序列只有点过记录才有；`-DryRun` 先看计划 |
| `scripts/autorecord.json` | 上面脚本的配置模板（窗口标题 / 点击坐标 / adb 序列号） | 可选，不写就用参数或默认点 |
| `scripts/pull_finest.py` | 云端「最细」数据补拉：1 分钟心率、睡眠分期（`--incremental` 增量；睡眠按夜合并，不会截断历史） | 插件自动调用时带 `MIFIT_EXPORT`；手动：`python scripts/pull_finest.py --only sleep --days 30 --incremental` |
| `scripts/pull_hr_window.py` | 按时间窗口翻页的公共层（鉴权、限速、去重） | 被 `pull_finest.py` 导入，不单独运行 |
| `CHANGELOG.md` | 每个版本做了什么（Keep a Changelog 格式） | Releases 正文直接抄这里 |
| `selfcheck.mjs` | 端到端自检：路由结构、405/403、`no-store`、工作区编码、服务状态可观测 | 需要 DSH 在跑 |
| `test_profile.mjs` | 海拔剖面模型与渲染（真数据 + 真组件）+ 等效平地配速 + 效率因子卡 | 32 条断言 |
| `test_toast.mjs` | 胶囊/菜单/面板状态机：同步、401 续期、busy 文案、去重、粘贴登录、清除登录态 | 22 条断言 |
| `test_export.mjs` | CSV 拼装（RFC 4180 转义、时不可解析的行、空数据）与导出/复制接线 | 19 条断言 |
| `test_training.mjs` | 训练模型：周量 / 负荷 / ACWR / 强度分布 / 8 周柱 / 比赛预测 / 月年累计 / 边界 | 39 条断言，固定夹具，不碰本机服务 |
| `test_loadmetric.mjs` | 负荷口径（小米 / TRIMP / rTSS）与有氧解耦（Pa:Hr）：公式、回退、边界、截断 | 25 条断言，固定夹具 |
| `test_prefs.mjs` | 「自动更新」二级菜单：默认值、两个开关、偏好持久化、Esc 逐级返回 | 21 条断言，真组件 + jsdom |
| `render_smoke.mjs` · `render_day.mjs` · `render_detail.mjs` | 把面板 / 这一天 / 明细渲染成独立 HTML，供肉眼比对 | 开发期用的视觉冒烟，不进发布包 |
| `README.md` | 这一份：是什么、怎么装、怎么用、API、兼容性、排错 | — |
| `LICENSE` | MIT | 可商用、可改，保留版权声明 |
| `.gitignore` | 排除 `node_modules/`、`config.local.json`、`client.notes.md`、`.data/`、渲染产物 | 个人数据不进仓库 |
| `docs/DATA.md` | 数据字典：云端与镜像两份数据的字段、粒度、单位、缺失含义，以及 1 Hz「记录」的机制 | 想知道某个数字从哪来、为什么是空，看这里 |
| `docs/INSTALL-ALL.md` | **一整套怎么装齐**：插件 / 自带服务 / Python / Androws / App 各由谁提供、三分钟路径、参数表、自检、卸载、常见问题 | 给别人装时照这份走 |
| `.github/workflows/publish.yml` | 打 `v*` tag 时自动把 scoped 包发到 GitHub Packages（`GITHUB_TOKEN`，无需本地 npm 登录） | 改包名或发布方式时同步 `docs/PUBLISHING.md` |

### 改一个文件会牵动什么

| 你改了 | 立刻要跟着改 | 不改的后果 |
| --- | --- | --- |
| `client.js` 里的样式令牌 | `docs/DESIGN.md` 的令牌表 | 文档与界面不一致，别人照着改会错位 |
| `client.js` 的请求路径 | `index.js` 的白名单（若新增路由）、`docs/API.md` | 新路径被 404，或文档缺一条 |
| `index.js` 的 scope 字段 | `client.js` 的判定逻辑、`test_toast.mjs` 的 scope stub | 胶囊在某些会话里不出现/串区 |
| `cordis.patch.yml` 的 bundle 名 | `package.json` 的 `name`（两者必须一致） | 界面整个不渲染（宿主按包名找 bundle，静默跳过） |
| 任何导出/复制逻辑 | `test_export.mjs` 的断言 | 回归没人拦 |
| 版本号 | `CHANGELOG.md` 与 Release 标题 | 发行版与代码对不上号 |

---

## 安装

### 1. 前置条件

| 项 | 要求 | 说明 |
| --- | --- | --- |
| DSH | ≥ `0.2.2-rc.3`、< `0.3.0` | 宿主读取插件的 `dsh.client` 字段挂载浏览器半边 |
| Node.js | ≥ 20 | Host 半边的 `fetch` / `AbortController` |
| Python | 3.10+ | 跑 `scripts/mifit_mcp.py`；只用标准库 |
| 安卓数据（可选） | Windows + Androws 安卓虚拟机 + 小米运动健康 App | 只有「逐秒 + 完整 GPS」需要它；没有也能用云端通道。装法与 1 Hz「记录」的开启见[要装什么](#要装什么两条通道各自的前置条件) |

### 2. 装（推荐：安装器一条命令）

插件**自带 Python 服务**（`service/` 5 个模块，纯标准库），不用 pip、不用另下脚本。安装器会把它放进 `~/.dsh/plugins`、写 `config.local.json`、并在 profile 里注册 bundle：

```powershell
git clone https://github.com/mengxing123456789/dsh-plugin-mifit
cd dsh-plugin-mifit
.\install.ps1 --workspace "<workspace>" --python "python"   # Windows
# ./install.sh --workspace "$HOME/mifit-workspace"                            # macOS / Linux
```

装完**重启 DSH**，然后 `curl http://127.0.0.1:8788/health` 应返回 `ok: true`。

参数、逐项自检、Androws 与本机通道的完整清单见 **[docs/INSTALL-ALL.md](./docs/INSTALL-ALL.md)**。其它三种装法：

```bash
# A. 发行版 zip：Releases 页下载 dsh-plugin-mifit-<version>.zip，解压到 ~/.dsh/plugins/
# B. 直接克隆到插件目录
git clone https://github.com/mengxing123456789/dsh-plugin-mifit.git \
  "$HOME/.dsh/plugins/dsh-plugin-mifit"
# C. GitHub Packages（不需要 clone 仓库，仓库的 Actions 在打 tag 时自动发包）
# C. GitHub Packages（不需要 clone 仓库；包已由 Actions 在打 tag 时自动发布）
#    GitHub 的 npm 源任何包（含 public）都要认证，二选一：
#    C1. 一次性登录：npm login --registry=https://npm.pkg.github.com（用户名 + PAT，勾 read:packages）
#    C2. 写进 ~/.npmrc：//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
npm i @mengxing123456789/dsh-plugin-mifit --registry=https://npm.pkg.github.com
```

目录结构：

```
dsh-plugin-mifit/
├── index.js            Host 半边（进程、作用域、看门狗）
├── client.js           浏览器半边（胶囊 / 菜单 / 面板）
├── service/            自带的 Python 服务（5 个模块，纯标准库）
│   ├── mifit_mcp.py        HTTP 服务与两条数据通道
│   ├── mifit_local.py      Androws 镜像适配与记录解析
│   ├── mifit_cloud.py      hlth.io.mi.com 登录、续期、拉取
│   ├── vhd_carve.py        动态 VHD 解析
│   └── ext4_read.py        ext4 只读
├── install.mjs         安装器（链接/复制、写配置、注册 profile）
├── install.ps1/.sh     两条包装脚本
├── package.json        插件清单（含 dsh 字段）
├── icon.svg            插件图标
├── locale/*.json       中英文文案
├── cordis.patch.yml    挂载补丁
├── docs/               架构 / 接口 / 设计 / 数据字典 / 全套安装 / 发版
└── *.mjs               自检与测试
```

### 3. 配置

两种方式，**环境变量优先级更高**：

- 环境变量：`MIFIT_HOME` / `MIFIT_SCRIPT` / `MIFIT_PYTHON` / `MIFIT_WORKSPACE` / `MIFIT_SESSIONS` / `MIFIT_AUTOSTART`
- 插件目录下的 `config.local.json`（已被 `.gitignore` 排除，放本机特有路径）

最小可用（只走云端，不碰安卓镜像）：

```json
{
  "home": "D:/mifit",
  "script": "D:/mifit/scripts/mifit_mcp.py",
  "python": "python"
}
```

完整字段：

| 键 / 环境变量 | 默认 | 作用 |
| --- | --- | --- |
| `home` / `MIFIT_HOME` | 当前工作目录 | 数据与脚本根目录；Python 侧也读它 |
| `script` / `MIFIT_SCRIPT` | `$MIFIT_HOME/scripts/mifit_mcp.py` | 本机服务脚本 |
| `python` / `MIFIT_PYTHON` | `win32: python`，其它 `python3` | 解释器 |
| `workspace` / `MIFIT_WORKSPACE` | 空 | 只在指定工作区的会话里显示胶囊；留空 = 全局显示 |
| `sessions` / `MIFIT_SESSIONS` | `~/.dsh/sessions` | DSH 会话目录，用于工作区判定 |
| `autostart` / `MIFIT_AUTOSTART` | `1` | `0` = 不自动拉起服务（自己先跑起来） |

---

## 使用

1. 会话输入框上方出现胶囊：`● 小米运动健康 · 刚刚`。
2. 点胶囊 → 菜单：`同步` / `云端全量` / `详情` / `换账号` / `免扫码续期` / `显示本机数据` / `清除登录态`（面板开着时点胶囊 = 关闭抽屉）。
3. `详情` 打开右侧抽屉；点遮罩、按 `Esc`、点右上 `✕` 都能关，主体滚动，滚过 120px 出现「↑ 顶部」。
4. 面板里：连接状态 → 云端数据九宫格 → 「这一天」曲线与睡眠 → 记录表（可展开行）→ 底部同步/校验/导出。
5. `Esc` 关闭面板；`Tab` 在按钮间移动，`Enter` 触发。

---

## 数据与隐私

- 所有请求都走 `127.0.0.1` 回环，插件不上传任何数据，也没有埋点。
- 云端登录态（`serviceToken` / `passToken`）由 Python 服务保存在本机数据目录，插件不复制、不打印。
- `src` 里没有任何第三方 CDN；字体用系统字体栈。
- 「清除登录态」只删本机 token，不会影响你手机上的登录。

---

## HTTP API

插件自己只注册一个路由；其余都在本机服务上，供面板直接调用。

| 方法 | 路径 | 归属 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/mifit/scope` | 插件 | 胶囊可见性：`sessionActive` / `scope` / `service` / `hint` |
| GET | `/api/mifit/update` | 插件 | 查最新 Release：`current` / `latest` / `updateAvailable` / `url` / `strategy`（30 分钟缓存，`?force=1` 强制刷新） |
| POST | `/api/mifit/update/apply` | 插件 | git 快进安装（仅 `.git` 目录），返回 `from` / `to` / `log` |
| GET | `/health` | 本机服务 | 探活；`server.name === 'mifit'`、`records`、`vhd` |
| GET | `/activities` | 本机服务 | 运动记录列表 |
| GET | `/series` | 本机服务 | 逐秒序列（本机镜像） |
| GET | `/local/details` | 本机服务 | 本机全部记录明细一次返回（分段 / 1 分钟心率 / 5 分钟段 / GPS 海拔；服务端缓存 5 分钟） |
| GET | `/cloud/status` | 本机服务 | 云端登录态 |
| GET | `/cloud/summary` | 本机服务 | 云端数据面（13 类 key 的落盘行数） |
| GET | `/cloud/latest` / `/cloud/day` | 本机服务 | 最近一次 / 指定日期 |
| POST | `/cloud/sync` | 本机服务 | 增量或全量同步（`mode`） |
| POST | `/cloud/refresh` | 本机服务 | `passToken` 免扫码续期 |
| POST | `/cloud/login` / `/cloud/logout` | 本机服务 | 扫码登录 / 清除登录态 |
| POST | `/cloud/sms/start` / `/cloud/sms/verify` | 本机服务 | 短信登录两步 |
| GET | `/cloud/check` | 本机服务 | 本机逐秒均值 × 云端聚合值对照 |
| GET | `/cloud/finest` | 本机服务 | 本机「最细」数据补到哪天：`heart_rate.first_date/last_date/days/points/stale_hours` |
| POST | `/cloud/finest` | 本机服务 | 补拉最近 N 天 1 分钟心率（`{"days":14,"incremental":true}`；增量默认开，秒级；`incremental:false` 整段重拉，较慢），返回 `seconds` / `tail` / `coverage` |

返回字段与错误码见 [`docs/API.md`](./docs/API.md)。

---

## 开发

```bash
# 语法
node --check index.js && node --check client.js

# 自检（需要 DSH Web 在跑；MIFIT_WORKSPACE 指到你的工作区）
node selfcheck.mjs http://127.0.0.1:56110

# 浏览器半边的单元测试（依赖已列入 devDependencies，装一次即可）
npm ci            # 只装 react/react-dom/jsdom，共 68 个包，约 6 秒
npm test          # 97 条：22 胶囊/菜单/面板 + 32 海拔剖面/EF + 19 CSV 导出 + 24 训练模型
npm run check     # 只做语法检查
```

不想装依赖时，也可以用 `MIFIT_TEST_DEPS` 指向任意装好这三个包的 `node_modules` 目录。CI 上跑的就是 `npm ci && npm test`。

海拔剖面那套测试默认会去 `127.0.0.1:8788` 取一节真课次（1.5 秒超时）；没有本机服务时自动落到
`testdata/profile-sample.json`（脱敏样例，无经纬度）。想强制离线：`MIFIT_OFFLINE=1 npm test`。

`render_smoke.mjs` / `render_day.mjs` / `render_detail.mjs` 是渲染冒烟脚本，把面板结构打进 HTML 便于肉眼比对。

改完浏览器半边，重载插件或刷新页面即可看到；改 Host 半边需要重启 DSH。

---

## 兼容性

| 能力 | Windows | macOS | Linux |
| --- | --- | --- | --- |
| 云端通道（全历史 / 同步 / 续期） | ✅ | ✅ | ✅ |
| 本机镜像（逐秒 + 完整 GPS） | ✅ Androws 镜像 | ⚠️ 需自行提供 dump | ⚠️ 需自行提供 dump |
| 胶囊 / 面板 UI | ✅ | ✅ | ✅ |

没有安卓镜像时插件的表现：面板里「本机镜像」标注为未连接，逐秒区块自动隐藏，云端区块照常工作——所有本机相关的能力都是可降级的，不会因为缺一块就整个不显示。

---

## 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 胶囊完全不出现 | 当前会话不在 `MIFIT_WORKSPACE` 里 | 把 `workspace` 留空（全局显示）或改成你的工作区路径 |
| 面板显示「服务状态 down（script_missing）」 | `script` 路径不对 | 配 `script` 指到 `mifit_mcp.py` |
| `port_conflict` | 8788 被别的程序占用 | 改 `MIFIT_PORT`（同时给 Python 传 `--http`） |
| `autostart_off` | 设了 `MIFIT_AUTOSTART=0` | 自己跑：`python mifit_mcp.py --http 8788` |
| 同步报 401 且续期失败 | `passToken` 也过期了 | 菜单里「换账号 / 重新登录」 |
| 本机 MP3 被下载管理器抢走 | 浏览器接管了回环请求 | 把 `127.0.0.1` 加进下载管理器的例外列表 |
| 服务接口能用，但界面里没有胶囊 | profile 里的安装名与 `package.json` 的 `name` 不一致（DSH 按**包名**定位客户端 bundle，对不上就静默跳过，不报错） | 两边统一成同一个名字（例如都叫 `dsh-plugin-mifit`），插件的 `cordis.patch.yml` 里 `name:` 也同步，然后重启 DSH |
| 某天开始「这一天没有心率点」 | 本机 `cloud_finest/heart_rate_1min.csv` 停更，不是手环没戴 | 面板里点「补拉最近 14 天」，或 `curl -X POST http://127.0.0.1:8788/cloud/finest -d '{"days":14}'`；覆盖范围看 `GET /cloud/finest` |
| 改了 `client.js` 界面没变化 | 客户端 bundle 在启动时合成 | 先刷新页面；仍无变化就重启 DSH |
| 插件在插件列表可见、后端路由正常，前端就是不渲染 | 同上（包名 / bundle 行名不一致），控制台不会报错 | 见上一条 |

---

## 路线图

- [x] 面板内导出 CSV（心率 + 睡眠，本地生成）
- [ ] 面板内导出 GPX（逐秒 GPS）
- [x] 训练负荷曲线（周 TSS 堆叠）与 ACWR 提示 —— 1.5.0 落地为「训练」卡
- [x] 插件本体更新检查（GitHub Release）与 git 一键快进 —— 1.6.0
- [ ] 多设备来源标注（手环 / 手表 / 手机）
- [ ] 本机镜像的跨平台 dump 适配层

---

## 参考与致谢

训练卡的两个口径不是自创的，来自这些公开定义与同类项目：

| 出处 | 借了什么 |
| --- | --- |
| [ACWR 原始定义](https://pubmed.ncbi.nlm.nih.gov/24844605/)（Gabbett 2016） | 急性（7 天）: 慢性（28 天日均）负荷比的 0.8–1.3 舒适区与 >1.5 风险阈值 |
| [80/20 训练法](https://www.8020endurance.com/) | 低强度 / 高强度的时间配比，用小米五区间折算 |
| [Riegel 公式](https://en.wikipedia.org/wiki/Peter_Riegel) | 比赛预测 `t₂ = t₁ × (d₂/d₁)^1.06` |
| [Minetti 2002](https://pubmed.ncbi.nlm.nih.gov/11932456/) | 等效平地配速的能量代价曲线 `Cr(i)` |
| [mbarberis99/my-week-os](https://github.com/mbarberis99/my-week-os) | 周量 / 负荷 / readiness 的呈现顺序 |
| [GuillermoMorfin/strava-dashboard](https://github.com/GuillermoMorfin/strava-dashboard) | 心率分区与 ACWR 的组合方式、比赛预测的位置 |
| [Konano/mi-fitness-data-viz](https://github.com/Konano/mi-fitness-data-viz) | 小米数据字段到周度汇总的映射 |

只借口径与呈现顺序，不引它们的代码；本项目的实现与 UI 均为独立编写。

---

## 许可

[MIT](./LICENSE) © 2026 mengxing123456789

---

## English quick start

A DSH plugin that surfaces Mi Fitness data inside the chat UI: activity list, 1-second series, sleep stages, GPS tracks and elevation profile. Host half (`index.js`) keeps `mifit_mcp.py` alive and answers `/api/mifit/scope`; browser half (`client.js`) renders the capsule and the panel.

```jsonc
// package.json is already a valid DSH plugin manifest
// configure paths either by env vars or ./config.local.json
{ "home": "D:/mifit", "python": "python" }
```

Requires Node ≥ 20 and Python 3.10+. The cloud channel works everywhere; the local mirror (1 Hz + GPS) needs a Windows host with an Androws VM, and degrades gracefully when absent. Nothing leaves `127.0.0.1`.
