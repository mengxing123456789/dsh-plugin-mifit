# HTTP API

两个服务：

- **插件路由**：挂在 DSH 的 Web 服务上，路径前缀 `/api/mifit/`，只有 `/api/mifit/scope` 一个。
- **本机服务**：`mifit_mcp.py` 在 `127.0.0.1:8788`（可用 `MIFIT_PORT` 改），全部 GET/POST 走 JSON。

所有响应都带 `cache-control: no-store`。

---

## 插件路由

### `GET /api/mifit/scope?session=<会话 id>`

胶囊可见性与服务状态。`session` 可以为空（此时 `sessionActive: null`）。

```jsonc
{
  "ok": true,
  "home": "<你的数据目录>",          // 数据根目录
  "workspace": "<你的数据目录>",      // null = 未限制工作区
  "scope": "workspace",            // "workspace" | "global"
  "script": "E:\\…\\mifit_mcp.py",
  "autostart": true,
  "session": "session-478c…",      // 原样回显
  "sessionDir": "--E-~8FD0~52A8~8BAD~7EC3--",
  "expectedDir": "--E-~8FD0~52A8~8BAD~7EC3--",
  "activeSessionDir": "--E-~8FD0~52A8~8BAD~7EC3--",
  "sessionActive": true,            // 三态：true / false / null
  "heuristicActive": true,          // 拿不到 session 时的兜底
  "hint": "当前会话属于本工作区",
  "service": {
    "up": true,
    "state": "up",                  // unknown|starting|up|down|port_conflict
    "reason": null,                 // script_missing|spawn_failed|start_timeout|autostart_off|port_conflict
    "detail": null,
    "port": 8788,
    "pid": 12345,
    "since": "2026-12-06T14:02:11.000Z",
    "checkedAt": "2026-12-06T14:02:40.000Z",
    "attempts": 1,
    "health": { "ok": true, "records": 252, "scan_ms": 41, "vhd": "…", "server": { "name": "mifit" } }
  },
  "health": { /* 同 service.health */ },
  "tookMs": 2,
  "serverTime": "2026-12-06T14:02:40.000Z"
}
```

错误：

| 状态 | `error` | 场景 |
| --- | --- | --- |
| 403 | `cross_origin` | `Origin` / `Referer` 不是本机（`127.0.0.1` / `localhost` / `::1`） |
| 404 | `not_found` | 路径不匹配 |
| 405 | `method_not_allowed` | 方法不允许（响应带 `allow`） |
| 200 | `internal` | 内部异常；为了不让前端只看到 500，降级成 200 + 结构化错误 |

---

### `GET /api/mifit/update?force=1`

检查插件本体是否有新版本。30 分钟缓存，`force=1` 强制刷新。

| 字段 | 说明 |
| --- | --- |
| `current` | 本机 package.json 的版本 |
| `latest` / `tag` | 最新 Release 的版本与 tag |
| `updateAvailable` | `latest > current` 时为 true |
| `url` | Release 页面地址（无网络时为 null） |
| `notes` | Release 说明前 1400 字符（走 API 通道时才有） |
| `strategy` | `git`（目录有 .git，可一键更新）/ `manual` |
| `checked_at` / `cached` | 检查时间与是否命中缓存 |
| `error` | `timeout` / `unavailable` 等；失败时其余字段仍返回 |

三条通道按顺序降级：GitHub API → `/releases/latest` 的 302 Location → raw `main/package.json`。
所以即使 API 被限流（未登录共享 IP 常见 403）也能拿到版本号，只是没有更新说明。

### `POST /api/mifit/update/apply`

一键更新：只在插件目录是 git 克隆时执行 `git pull --ff-only`（有本地改动会失败并回报，不覆盖任何文件）。

返回 `{ ok, from, to, changed, log }`；失败时 `{ ok: false, error: "not_git" | "git_failed" | "busy", detail }`。
装完需要重载插件（GUI「插件」页关→开，或重启 DSH）才生效。

## 本机服务

基址 `http://127.0.0.1:8788`。

### 探活

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | `{ ok, records, scan_ms, vhd, vhd_exists, csv_exists, server: { name: "mifit", version } }` |

插件用 `server.name === 'mifit'` 判断「这个端口上的是不是我们要的服务」，不是就算 `port_conflict`。

### 本机镜像（逐秒 / GPS）

| 方法 | 路径 | 查询 | 返回 |
| --- | --- | --- | --- |
| GET | `/activities` | `limit?` | 运动记录列表（`date`、`kind`、`distance_km`、`duration`、`pace`、`hr_avg`、`hr_max`） |
| GET | `/series` | `date=YYYY-MM-DD&kind=outdoor` | 逐秒序列：`t`（秒偏移）、`hr`、`lat`、`lon`、`alt`、`speed` |

### 云端

| 方法 | 路径 | 体 / 查询 | 说明 |
| --- | --- | --- | --- |
| GET | `/cloud/status` | — | `{ ok, loggedIn, account, expiresAt, device }` |
| GET | `/cloud/summary` | — | `{ ok, rows: { sport: n, daily: n, sleep: n, heart: n, … }, fine_keys: [...] }` |
| GET | `/cloud/latest` | — | 最近一次运动 + 当天聚合 |
| GET | `/cloud/day` | `date=YYYY-MM-DD` | `{ ok, heart: [[min, bpm]], sleep: { stages: [[startMin, endMin, stage]], totals }, restingHr, sessions }` |
| GET | `/cloud/check` | — | 本机逐秒均值 × 云端聚合值对照（一致性校验） |
| GET | `/cloud/finest` | — | 最细数据覆盖：`{ heart_rate: { last_date, points }, sleep: { last_night, nights }, others: { steps: { rows, last_date, stale_hours }, … } }`（others 覆盖 11 类明细） |
| POST | `/cloud/finest` | `{ days, only, incremental }` | 补拉最细数据；`only` 支持逗号多选（如 `steps,spo2`），`--all` 对应全部 13 个 key |
| POST | `/cloud/sync` | `{ mode: "auto" \| "full" }` | 同步；返回 `{ ok, steps: [{ step, rc }], seconds, msg }` |
| POST | `/cloud/refresh` | — | 用 `passToken` 换 `serviceToken`；`{ ok, message }` |
| POST | `/cloud/login` | `{ url }` / 粘贴回调 | 扫码登录 |
| POST | `/cloud/logout` | — | 清除本机登录态 |
| POST | `/cloud/sms/start` | `{ phone }` | 短信登录第一步 |
| POST | `/cloud/sms/verify` | `{ code }` | 短信登录第二步 |
| GET | `/cloud/captcha` | — | 登录验证码图片（base64） |

### 错误约定

```jsonc
{ "ok": false, "error": "http_401", "message": "serviceToken 过期", "needRefresh": true }
```

面板据此决定：`needRefresh` → 自动调一次 `/cloud/refresh` 再重试同步；再失败就把 `message` 显示在「连接」卡片里，并提示「换账号 / 重新登录」。

### 同步耗时参考

一次增量同步（`mode: "auto"`）在本机约 **14–17s**，全量（`mode: "full"`）取决于云端历史条数，常见 40–60s。面板在同步期间显示进度条与 `已用 Ns`，并在头部胶囊上同步状态，避免以为卡死。
