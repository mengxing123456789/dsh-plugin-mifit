# 一份完整的安装清单（别人拿到仓库也能装齐）

这个仓库给的是**插件 + 自带服务**。它跑起来还需要三样东西，但都不在你的仓库里：DSH 本体、Python 运行时、以及「本机 1 Hz」通道才需要的 Androws 与小米运动健康 App。下面按「谁提供、必需不必需」讲清楚，然后给一条能走完的路径。

## 一、一共几块

| 组件 | 谁提供 | 必需 | 说明 |
|---|---|---|---|
| DSH（DeepSeek Harness） | 你自己的 DSH 安装 | ✅ | 插件是 DSH 的 bundle，没有 DSH 无处可挂 |
| 本插件 `dsh-plugin-mifit` | 本仓库 | ✅ | `index.js`（宿主半边）+ `client.js`（界面） |
| Python 服务 `service/*.py` | **本仓库自带**（5 个模块，纯标准库） | ✅ | 不用 pip 装任何东西；`index.js` 默认就用仓库里的这份 |
| Python 运行时 3.9+ | 系统 | ✅ | 只用来跑上面那 5 个文件 |
| Node.js ≥ 20 | 系统 | ✅ | DSH 与安装器都要 |
| Androws（安卓虚拟机） | 第三方（官网下载） | ⭕ 仅本机通道 | 小米运动健康的数据库在它的 userdata 镜像里 |
| 小米运动健康 App | 官方应用商店 / 官网 | ⭕ 仅本机通道 | 必须在 Androws 里登录你本人账号 |

> **为什么仓库里不带 APK / 不带 Androws 安装包**：它们是第三方分发的二进制，版本更新由厂商掌握，仓库里塞一份既会过期也会让仓库变几十上百 MB。仓库负责**脚本与指引**，二进制请从官方渠道装（下面给了链接与步骤），这样任何人 clone 下来都能复现同一套流程。

## 二、三分钟路径（Windows）

```powershell
git clone https://github.com/mengxing123456789/dsh-plugin-mifit
cd dsh-plugin-mifit

# 装插件 + 写配置 + 注册到 desktop profile（默认建 junction 链接，改代码即时生效）
.\install.ps1 --workspace "<workspace>" --python "python"

# 重启 DSH，然后验证服务
curl http://127.0.0.1:8788/health
```

macOS / Linux：

```bash
git clone https://github.com/mengxing123456789/dsh-plugin-mifit
cd dsh-plugin-mifit
./install.sh --workspace "$HOME/mifit-workspace"
```

安装器做四件事：① 把插件放到 `~/.dsh/plugins/dsh-plugin-mifit`（或建链接）；② 写 `config.local.json`（工作区、Python、端口、是否自动拉起）；③ 在 `~/.dsh/profiles/<profile>/package.json` 里加 `@local/dsh-plugin-mifit` 依赖与 bundle；④ 检查 Node / Python / 自带服务文件是否齐。

## 三、安装器参数

| 参数 | 作用 | 默认 |
|---|---|---|
| `--workspace <路径>` | 胶囊只在哪个工作区显示；也作为服务的工作目录 | 当前目录 |
| `--port <端口>` | 本机服务的端口（写进 `config.local.json`，等价于 `MIFIT_PORT`） | `8788` |
| `--python <路径>` | 用哪个解释器跑服务 | Windows `python`，其它 `python3` |
| `--copy` | 复制而不是建链接（链接模式下改仓库代码即时生效） | 链接 |
| `--profile <名字>` / `all` | 注册到哪个 DSH profile | `desktop`（没有则 `web`） |
| `--no-autostart` | 不自动拉起服务（`autostart: "0"`） | 自动 |
| `--uninstall` | 摘掉 profile 注册并删除装好的目录 | — |
| `--dry-run` | 只打印计划，不落盘 | — |

装完**必须重启 DSH**：bundle 是在启动时合成的，热改 `package.json` 不会生效。

## 四、云端通道（只要一个账号）

1. 打开会话里输入框上方的胶囊 →「登录」。
2. 手机号 + 短信验证码（小米官方 `hlth.io.mi.com` 接口，不扫码、不导出）。
3. 登录后 `serviceToken` 过期时会用 `passToken` 自动续，不需要反复登录。
4. 面板「云端数据 → 全量同步」拉运动 / 睡眠 / 静息心率 / 步数。

## 五、本机通道（1 Hz 逐秒、GPS、海拔剖面）

1. **装 Androws**：官网下载安装（Windows 上的安卓虚拟机，自带应用商店）。装完先启动一次，让它把 `userdata` 镜像生成出来。
2. **在 Androws 里装小米运动健康**：应用商店搜「小米运动健康」安装；没有商店就在浏览器里开官网下载 APK 再装。登录**你本人**的小米账号。
3. **让它产生 1 Hz 数据**：App 里开始一次运动并点「记录」（不点记录只有 1 分钟粒度的云端数据）。
4. 回到插件面板：「本机镜像」显示记录数即通；打开某次记录能看到逐秒曲线与 GPS 轨迹。

> 没有 Androws 也能用：云端通道（1 分钟心率、睡眠分期、运动汇总）照常；只是没有逐秒序列和轨迹。

### 可选：让它自己点「记录」

`scripts/mifit_autorecord.ps1 -DryRun` 先看计划，然后 `-Mode adb`（有 adb 时最稳）或 `-Mode window`（给 Androws 窗口投鼠标消息，不抢焦点）。配置写在 `scripts/autorecord.json`。

## 六、装完自检

```powershell
curl http://127.0.0.1:8788/health          # ok=true, server=mifit
curl http://127.0.0.1:8788/api/mifit/scope # 宿主路由：scope 判定与 service 状态
node selfcheck.mjs                         # 端到端自检（需要 DSH 在跑）
```

面板上应该看到：胶囊（本工作区）→ 菜单（总览 / 云端 / 这一天 / 训练负荷 / 设置）→ 六块面板。

## 七、用 GitHub Packages 装（不 clone 仓库）

GitHub 的 npm 源对任何包（包括 public）都要认证。先给一个 PAT（勾 `read:packages`），再二选一：

```powershell
# C1. 一次性登录
npm login --registry=https://npm.pkg.github.com

# C2. 或写进 ~/.npmrc（GitHub Actions 里就是这种）
#    //npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

然后安装（插件已由 Actions 在打 `v*` tag 时自动发布，当前 1.3.3）：

```powershell
npm install @mengxing123456789/dsh-plugin-mifit --registry=https://npm.pkg.github.com
```

装完把 `node_modules/@mengxing123456789/dsh-plugin-mifit` 作为 `@local/dsh-plugin-mifit` 的 `link:` 目标写进 profile（或直接用安装器 `--copy` 指向解压后的目录）。这种方式同样自带 `service/`，不需要额外下载 Python 脚本。

## 八、卸载

```powershell
.\install.ps1 --uninstall
```

摘掉 profile 里的依赖与 bundle 条目，并删除 `~/.dsh/plugins/dsh-plugin-mifit`（链接模式下只摘链接，不动仓库）。

## 九、常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 面板「服务：未运行 / script_missing」 | 既没 `service/` 也没 `MIFIT_SCRIPT` 指定 | 用安装器装（自带 service），或 `--python` 指对解释器 |
| `port_conflict` | 8788 被别的进程占了 | 换端口：`--port 8790`，或在配置里改 `port` |
| 本机记录数是 0 | Androws 没起 / App 没点记录 | 先起 Androws，App 里点「记录」再来一次 |
| 胶囊在别的会话也显示 | `workspace` 留空 = 全局 | 用 `--workspace` 指定，或改 `config.local.json` |
| 云端同步 401 | token 过期且续签失败 | 面板「连接 → 重新登录」；服务会自动用 passToken 重试一次 |
