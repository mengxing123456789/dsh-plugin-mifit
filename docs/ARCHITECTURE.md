# 架构

三块代码，两条数据通道，一个判定链。

```
DSH 宿主进程
├── index.js           Host 半边（ESM，Node ≥20，无第三方依赖）
│   ├── ensureService()      探活 → 必要时 spawn python → 等 /health 就绪
│   ├── watchdog             30s 一次，服务掉了自己爬起来
│   ├── createScopeHandler() GET /api/mifit/scope
│   └── encodeWorkspace()    工作区 → DSH 会话目录名
└── client.js          浏览器半边（React，web 平台）
    ├── Connector()          胶囊 + 菜单（挂在会话输入框上方）
    ├── Panel                六块内容
    └── 直接 fetch 127.0.0.1:8788/*
```

## 1. Host 半边为什么需要端口与看门狗

`mifit_mcp.py` 是一个长期存活的 Python 进程，云端的 `serviceToken` 与安卓镜像的 `ext4` 句柄都在它手里。放给浏览器半边即用即起是不行的（启动要 6–8s、要扫镜像）。所以：

- 插件加载时 `kickEnsure()` 直接拉起，**不 await**，不阻塞宿主启动；
- 路由被访问时如果健康缓存过期（`HEALTH_TTL = 2500ms`），后台补一次探活，**响应不等它**——面板拿到的是上一次的状态，下一次就新了；
- `SPAWN_COOLDOWN = 3000ms` 防止前端 2s 轮询把进程打爆；
- 端口被别的进程占着时只置 `port_conflict` 并**不做任何进程操作**（不杀别人）。

状态机：

```
unknown ──ensure──> starting ──/health ok──> up
                        │                     │
                        │ 8s 超时             │ 探活失败
                        ▼                     ▼
                      down <────────────── down
                        ▲
                        │ spawn 报错 / 脚本缺失 / autostart 关闭
```

`down.reason` 的取值：`script_missing`、`spawn_failed`、`start_timeout`、`autostart_off`、`port_conflict`。面板把这些原样显示，用户不需要翻日志。

### 为什么 spawn 用 `stdio: 'ignore'`

父进程退出时管道读端关闭，子进程下一次写 stdout 会 `EPIPE` 直接死。这条踩过，注释留在代码里（`index.js` spawn 处）。日志改由 Python 自己写文件。

## 2. 工作区判定

DSH 的客户端 bundle 是 **profile 级**的：装了插件，所有工作区的会话都会加载 `client.js`。但用户只想在自己的训练工作区看到胶囊。

`index.js` 的做法：DSH 的会话目录名由工作区路径编码而来（`\` → `-`、去掉 `:`、非 ASCII → `~` + 大写十六进制）：

```
<workspace>  →  --E-~8FD0~52A8~8BAD~7EC3--
```

前端把 `session` 参数带上来，`findDirForSession()` 找到该会话属于哪个目录，再和 `encodeWorkspace(WORKSPACE)` 比。判定结果有三态：

| `sessionActive` | 含义 | 前端行为 |
| --- | --- | --- |
| `true` | 当前会话就在这个工作区 | 显示胶囊 |
| `false` | 在别的工作区 | 不显示 |
| `null` | 拿不到 session id | 退回 `heuristicActive`（全局最近会话），再不行就不显示 |

`MIFIT_WORKSPACE` 留空 = 全局显示，此时 `scope: 'global'`、`sessionActive: true`。

## 3. 浏览器半边

- 用 DSH 提供的 `react`（`import('react')`），不打包第三方依赖。
- 胶囊挂在 `@deepseek-ai/dsh-client-ui-conversation` 的输入框上方；面板是同一棵树里的浮层，`Esc` 关闭。
- 所有样式走 CSS 变量（`--mf-*`），主题来自宿主 `<html data-theme>` 与 `prefers-color-scheme`，用 `MutationObserver` 跟随，不写死颜色。
- 所有请求都带 `AbortController` 超时；失败走结构化 `{ ok:false, error }`，界面上表现为一行 `mf-err`，不弹 alert。

### 数据粒度不混淆

面板每个数字都带来源与粒度标签：

| 区块 | 来源 | 粒度 |
| --- | --- | --- |
| 连接状态 | `127.0.0.1:8788/health` | 实时 |
| 云端数据九宫格 | `/cloud/summary` | 全历史聚合 |
| 这一天 · 心率曲线 | `/cloud/day` | 1 分钟 |
| 这一天 · 睡眠分期 | `/cloud/day` | 分期（按真实钟点） |
| 记录表 | `/cloud/latest` 或本机 `/activities` | 每次课 |
| 明细 · 逐秒 | 本机 `/series` | 1 秒 |
| 海拔剖面 | 本机 GPS 平滑 + 逐公里切分 | 每公里 |

## 4. 测试策略

| 脚本 | 覆盖 | 依赖 |
| --- | --- | --- |
| `selfcheck.mjs` | 路由结构、工作区编码、405/403、`no-store` | 只需 DSH 在跑 |
| `test_profile.mjs` | 海拔剖面模型（平滑、升降、坡度色带、空数据） | 无 |
| `test_toast.mjs` | 胶囊/菜单/面板状态机：同步、401 续期、busy 文案、去重、粘贴登录、清除登录态 | `react@18`、`react-dom@18`、`jsdom@24`（用 `MIFIT_TEST_DEPS` 指向 `node_modules`） |
| `render_*.mjs` | 结构冒烟：把面板 DOM 打进 HTML 供肉眼比对 | 同 `test_toast` |

测试用 `jsdom` + 假 `fetch`，不触网、不碰真实服务，可以在任意机器跑。
