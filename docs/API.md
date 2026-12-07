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
  "home": "E:\\mifit-workspace",          // 数据根目录
  "workspace": "E:\\mifit-workspace",      // null = 未限制工作区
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
| 405 | `method_not_allowed` | 非 GET（响应带 `allow: GET`） |
| 200 | `internal` | 内部异常；为了不让前端只看到 500，降级成 200 + 结构化错误 |

---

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
