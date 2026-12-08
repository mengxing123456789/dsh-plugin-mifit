/**
 * 小米运动健康连接器 — Host 半边。
 *
 * 数据不在云端也不在 App 的导出里：它在 Androws 安卓虚拟机的 userdata 镜像里，
 * 由 mifit_mcp.py 用 ext4 直读解出来，并通过本机 HTTP(127.0.0.1:8788) 暴露。
 * 所以这个插件只做三件事：
 *
 *  1. 保证那条服务活着（不在就 detached 拉起来，失败就记录原因，供面板显示）；
 *  2. 告诉浏览器半边「现在是不是 mifit-workspace 这个工作区」——bundle 是 profile 级的，
 *     但会话目录名里带着工作区路径，所以能用「当前会话属于哪个工作区」判断胶囊该不该出现；
 *  3. 出错能自愈：路由被访问时补一次探活，另有 30s 看门狗；端口被别人占了只报告不抢。
 *
 * 状态机（service.state）：
 *   unknown → starting → up
 *                      ↘ down（script_missing / spawn_failed / spawn_exited / start_timeout）
 *   up → down（探活失败）/ port_conflict（8788 上是别的服务）
 *   port_conflict → up（对方退出后，下一次探活/启动自动恢复）
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_REPO,
  checkPluginUpdate,
  applyGitUpdate,
} from './update.mjs'

const HOST = '127.0.0.1'

/**
 * 所有路径与开关都能用环境变量覆盖——换机器、换目录、换 python 时不用改代码。
 *
 *   MIFIT_HOME        数据/脚本根目录（默认：当前工作目录）
 *   MIFIT_SCRIPT      mifit_mcp.py 的绝对路径（默认：$MIFIT_HOME/scripts/mifit_mcp.py）
 *   MIFIT_PYTHON      python 解释器（默认：win32 → python，其它 → python3）
 *   MIFIT_WORKSPACE   只在这个工作区的会话里显示胶囊；留空 = 所有会话都显示
 *   MIFIT_SESSIONS    DSH 会话目录（默认：~/.dsh/sessions）
 *   MIFIT_AUTOSTART   设 0 时完全不自动拉起本机服务（自己先把服务跑起来再用）
 */
/**
 * 配置优先级：环境变量 > 插件目录下的 config.local.json > 下面的默认值。
 * config.local.json 已被 .gitignore 排除，适合放「这台机器特有」的路径。
 */
function readLocalConfig() {
  try {
    const url = new URL('./config.local.json', import.meta.url)
    return JSON.parse(fs.readFileSync(url, 'utf8'))
  } catch {
    return {}
  }
}
const LOCAL = readLocalConfig()

/** 版本号实时从 package.json 读，避免升级后徽标还停在旧版本。 */
function pluginVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    return null
  }
}

const setting = (key, envKey, fallback) => {
  const fromEnv = process.env[envKey]
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const fromFile = LOCAL[key]
  if (fromFile !== undefined && fromFile !== '') return fromFile
  return fallback
}

const HOME = setting('home', 'MIFIT_HOME', process.cwd())
const PYTHON = setting('python', 'MIFIT_PYTHON', process.platform === 'win32' ? 'python' : 'python3')
/**
 * 服务脚本：优先用插件自带的 service/mifit_mcp.py（装插件即自带，不依赖任何工作区）；
 * 老装法（脚本放在 $MIFIT_HOME/scripts）仍然兼容，只要显式指定 MIFIT_SCRIPT 即可覆盖。
 */
const BUNDLED_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'service', 'mifit_mcp.py')
const SCRIPT = setting(
  'script',
  'MIFIT_SCRIPT',
  fs.existsSync(BUNDLED_SCRIPT) ? BUNDLED_SCRIPT : path.join(HOME, 'scripts', 'mifit_mcp.py'),
)
/** 空字符串 = 全局显示（不限工作区）。 */
const WORKSPACE = String(setting('workspace', 'MIFIT_WORKSPACE', '')).trim()
const AUTOSTART = String(setting('autostart', 'MIFIT_AUTOSTART', '1')) !== '0'
const SESSIONS = setting('sessions', 'MIFIT_SESSIONS', path.join(os.homedir(), '.dsh', 'sessions'))
/** 端口：env MIFIT_PORT > config.local.json 的 port > 8788。 */
const PORT = Number(setting('port', 'MIFIT_PORT', 8788))
const BASE = 'http://' + HOST + ':' + PORT

/** 插件安装目录（含 package.json / .git），用于「检查/安装插件更新」。 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
/** 公开仓库：可用 config.local.json 的 repo 或 MIFIT_REPO 覆盖（私有镜像、fork 都能用）。 */
const REPO = String(setting('repo', 'MIFIT_REPO', DEFAULT_REPO)).trim()
/** 可选 GitHub Token（提高 API 配额）；不填时走无鉴权 + 302/raw 降级通道。 */
const GH_TOKEN = String(setting('github_token', 'MIFIT_GITHUB_TOKEN', '')).trim()
/** 更新检查缓存：30 分钟，避免每次开菜单都打 GitHub API。 */
let updateCache = { at: 0, data: null }
/** 一键更新的互斥：同时只允许一个 git pull。 */
let updateInFlight = null

/** mifit_mcp.py 在 /health 回包里的 server.name。 */
const SERVER_NAME = 'mifit'
/** 单次探活 / 单次 fetch 的超时（需求：1.5s）。 */
const PROBE_TIMEOUT = 1500
/** 启动后最多等这么久（每 250ms 轮询一次）。 */
const START_TIMEOUT = 8000
const POLL_INTERVAL = 250
/** 服务已 up 时，健康状态缓存这么久，避免每个 2s 轮询都去撞上游。 */
const HEALTH_TTL = 2500
/** 两次拉起尝试之间的最短间隔，防止路由高频轮询把进程打爆。 */
const SPAWN_COOLDOWN = 3000
/** 路由触发补探活的最小间隔。 */
const KICK_COOLDOWN = 5000
/** 看门狗周期。 */
const WATCHDOG_INTERVAL = 30000
/** 允许的 GUI 主机名（Origin/Referer 白名单）。 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

const service = {
  state: 'unknown',
  up: false,
  reason: null,
  detail: null,
  pid: null,
  since: null,
  checkedAt: null,
  attempts: 0,
  health: null,
  foreign: null,
}

let activeLog = null
let inFlight = null
let lastSpawnAt = 0
let lastKickAt = 0
let lastUpCheck = 0
let lastLoggedKey = ''

function logOf(ctx) {
  const logger = ctx && ctx.logger
  if (logger && typeof logger.info === 'function' && typeof logger.warn === 'function') return logger
  return null
}

function logInfo(log, ...args) {
  if (log && typeof log.info === 'function') log.info(...args)
}

function logWarn(log, ...args) {
  if (log && typeof log.warn === 'function') log.warn(...args)
}

function setState(state, patch = {}) {
  const changed = state !== service.state
  service.state = state
  service.up = state === 'up'
  if (changed) service.since = new Date().toISOString()
  Object.assign(service, patch)
  service.checkedAt = new Date().toISOString()
  const key = state + '|' + (service.reason || '')
  if (key !== lastLoggedKey) {
    lastLoggedKey = key
    const detail = service.detail ? '：' + service.detail : ''
    if (service.up) logInfo(activeLog, '[mifit] 服务已就绪 %s:%d%s', HOST, PORT, detail)
    else logWarn(activeLog, '[mifit] 服务状态 %s (%s)%s', state, service.reason || '-', detail)
  }
}

/** 会话目录名 = "--" + 路径（'\\'→'-'，':'丢弃，非 ASCII 字符→'~' + 大写十六进制）+ "--"。 */
export function encodeWorkspace(p) {
  let out = ''
  for (const ch of p) {
    const cp = ch.codePointAt(0)
    if (ch === '\\' || ch === '/') out += '-'
    else if (ch === ':') continue
    else if (cp > 0x7e) out += '~' + cp.toString(16).toUpperCase().padStart(4, '0')
    else out += ch
  }
  return '--' + out + '--'
}

function newestSessionDir() {
  let best = null
  let bestAt = 0
  let dirs = []
  try { dirs = fs.readdirSync(SESSIONS, { withFileTypes: true }) } catch { return null }
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    const full = path.join(SESSIONS, d.name)
    let sub = []
    try { sub = fs.readdirSync(full, { withFileTypes: true }) } catch { continue }
    for (const s of sub) {
      if (!s.isDirectory()) continue
      const file = path.join(full, s.name, 'session.v4.jsonl.zstd')
      try {
        const at = fs.statSync(file).mtimeMs
        if (at > bestAt) { bestAt = at; best = d.name }
      } catch { /* 没有这个文件就跳过 */ }
    }
  }
  return best
}

function findDirForSession(sid) {
  if (!sid) return null
  let dirs = []
  try { dirs = fs.readdirSync(SESSIONS, { withFileTypes: true }) } catch { return null }
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    const full = path.join(SESSIONS, d.name)
    let sub = []
    try { sub = fs.readdirSync(full, { withFileTypes: true }) } catch { continue }
    if (sub.some((s) => s.isDirectory() && (s.name === 'session-' + sid || s.name === sid))) return d.name
  }
  return null
}

/* ------------------------------------------------------------------ */
/* 本机服务：探活 / 启动 / 状态                                          */
/* ------------------------------------------------------------------ */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isMifitHealth(json) {
  if (!json || typeof json !== 'object') return false
  if (json.server && json.server.name === SERVER_NAME) return true
  // 老版本 /health 没有 server 字段时的兜底特征。
  return typeof json.ok === 'boolean' && typeof json.vhd === 'string' && 'records' in json
}

function healthSummary(json) {
  if (!json || typeof json !== 'object') return null
  return {
    ok: json.ok === true,
    error: json.error || null,
    records: Number.isFinite(json.records) ? json.records : null,
    scan_ms: Number.isFinite(json.scan_ms) ? json.scan_ms : null,
    vhd: json.vhd || null,
    vhd_exists: json.vhd_exists === true,
    csv_exists: json.csv_exists === true,
    server: json.server || null,
  }
}

function foreignSummary(json) {
  if (!json || typeof json !== 'object') return null
  return {
    ok: typeof json.ok === 'boolean' ? json.ok : null,
    server: json.server || null,
    keys: Object.keys(json).slice(0, 12),
  }
}

/**
 * 带超时的 JSON fetch。超时/网络错误都返回结构化结果，不抛。
 * 返回 { ok, status, json, text, error, message }。
 */
export async function fetchJson(url, options = {}) {
  const timeout = Number(options.timeout || PROBE_TIMEOUT)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers: options.headers,
      signal: controller.signal,
      cache: 'no-store',
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    return {
      ok: res.ok,
      status: res.status,
      json,
      text,
      headers: res.headers,
      error: res.ok ? null : 'http_' + res.status,
    }
  } catch (err) {
    const aborted = !!(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'))
    return {
      ok: false,
      status: 0,
      json: null,
      text: '',
      error: aborted ? 'timeout' : 'network',
      message: err && err.message ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 8788 上是否有东西在监听（用来区分「没进程」和「端口被别的程序占了」）。 */
function portOpen(timeout = 400) {
  return new Promise((resolve) => {
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      try { socket.destroy() } catch { /* 已经关了 */ }
      resolve(value)
    }
    const socket = net.connect({ host: HOST, port: PORT })
    socket.setTimeout(timeout, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function probeHealth(timeout = PROBE_TIMEOUT) {
  const res = await fetchJson(BASE + '/health', { timeout })
  const ours = res.ok && isMifitHealth(res.json)
  const listening = res.status > 0 ? true : await portOpen()
  return {
    up: ours,
    ours,
    listening,
    status: res.status,
    json: res.json,
    error: ours ? null : (res.error || 'foreign_service'),
    message: res.message || null,
  }
}

/** 对外的只读状态快照（路由与 selfcheck 共用）。 */
export function serviceView() {
  return {
    up: service.up,
    state: service.state,
    reason: service.reason,
    detail: service.detail,
    port: PORT,
    pid: service.pid,
    since: service.since,
    checkedAt: service.checkedAt,
    attempts: service.attempts,
    health: service.health,
    foreign: service.foreign,
  }
}

/**
 * 探活失败 → 拉起 → 最多等 8s（每 250ms 探一次）。
 * 同一时刻只跑一个；端口被非本服务占用时只报告 port_conflict，不 spawn、不杀进程。
 */
export function ensureService(log, options = {}) {
  if (log) activeLog = log
  if (inFlight) return inFlight
  inFlight = runEnsure(options).finally(() => { inFlight = null })
  return inFlight
}

async function runEnsure(options = {}) {
  const force = options.force === true
  const now = Date.now()

  // 刚确认过是 up，就别再打上游了（看门狗/路由轮询都会走到这里）。
  if (!force && service.up && lastUpCheck && now - lastUpCheck < HEALTH_TTL) return serviceView()

  const probe = await probeHealth(PROBE_TIMEOUT)

  if (probe.up) {
    lastUpCheck = Date.now()
    setState('up', {
      reason: null,
      detail: null,
      pid: service.pid,
      health: healthSummary(probe.json),
      foreign: null,
    })
    return serviceView()
  }

  if (probe.listening) {
    lastUpCheck = 0
    setState('port_conflict', {
      reason: 'port_conflict',
      detail: HOST + ':' + PORT + ' 已被其它程序占用（/health 不是 mifit 的响应），未做任何进程操作',
      pid: null,
      health: null,
      foreign: foreignSummary(probe.json),
    })
    return serviceView()
  }

  lastUpCheck = 0
  if (!AUTOSTART) {
    setState('down', {
      reason: 'autostart_off',
      detail: 'MIFIT_AUTOSTART=0：不自动拉起，请自行运行 python mifit_mcp.py --http ' + PORT,
      pid: null,
      health: null,
      foreign: null,
    })
    return serviceView()
  }
  if (!fs.existsSync(SCRIPT)) {
    setState('down', {
      reason: 'script_missing',
      detail: '找不到 ' + SCRIPT,
      pid: null,
      health: null,
      foreign: null,
    })
    return serviceView()
  }
  if (!force && lastSpawnAt && Date.now() - lastSpawnAt < SPAWN_COOLDOWN) {
    // 刚试过，别连打；把上次的结论原样返回。
    return serviceView()
  }

  lastSpawnAt = Date.now()
  service.attempts += 1
  setState('starting', { reason: 'starting', detail: '正在拉起本机服务', pid: null, health: null, foreign: null })

  let spawnIssue = null
  let child = null
  try {
    child = spawn(PYTHON, ['-X', 'utf8', SCRIPT, '--http', String(PORT)], {
      cwd: fs.existsSync(HOME) ? HOME : path.dirname(SCRIPT),
      detached: true,
      windowsHide: true,
      // 故意用 ignore，不要改成 pipe：父进程（DSH）退出时管道读端关闭，
      // 子进程下一次写 stdout/stderr 会 EPIPE 直接退出——这是踩过的坑。
      stdio: 'ignore',
      // 服务端几个模块用 MIFIT_HOME 找 athlete/ 数据目录；cwd 已经是 HOME，这里显式再给一份，
      // 别人把它挂到别的工作区时也不会写错地方。
      env: Object.assign({}, process.env, { MIFIT_HOME: HOME, PYTHONIOENCODING: 'utf-8' }),
    })
    child.on('error', (err) => {
      spawnIssue = { kind: 'error', code: err && err.code, message: err && err.message }
    })
    child.on('exit', (code, signal) => {
      spawnIssue = spawnIssue || { kind: 'exit', code, signal }
    })
    child.unref()
  } catch (err) {
    spawnIssue = { kind: 'spawn', message: err && err.message ? err.message : String(err) }
  }

  const startedAt = Date.now()
  let last = null
  while (Date.now() - startedAt < START_TIMEOUT) {
    await sleep(POLL_INTERVAL)
    last = await probeHealth(900)
    if (last.up) {
      lastUpCheck = Date.now()
      setState('up', {
        reason: null,
        detail: null,
        pid: child && child.pid ? child.pid : null,
        health: healthSummary(last.json),
        foreign: null,
      })
      return serviceView()
    }
    if (last.listening && !last.up) {
      setState('port_conflict', {
        reason: 'port_conflict',
        detail: HOST + ':' + PORT + ' 在启动过程中被其它程序占用，未做任何进程操作',
        pid: null,
        health: null,
        foreign: foreignSummary(last.json),
      })
      return serviceView()
    }
  }

  const stillOpen = await portOpen()
  if (stillOpen) {
    setState('port_conflict', {
      reason: 'port_conflict',
      detail: HOST + ':' + PORT + ' 端口有监听但没有 mifit 的健康响应',
      pid: null,
      health: null,
      foreign: null,
    })
    return serviceView()
  }

  const reason = spawnIssue && spawnIssue.kind === 'error' ? 'spawn_failed' : 'start_timeout'
  const detail = spawnIssue
    ? 'spawn ' + (spawnIssue.kind === 'exit'
      ? '退出 code=' + spawnIssue.code + (spawnIssue.signal ? ' signal=' + spawnIssue.signal : '')
      : (spawnIssue.code ? spawnIssue.code + ' ' : '') + (spawnIssue.message || ''))
    : '8s 内 /health 未就绪'
  setState('down', {
    reason,
    detail,
    pid: null,
    health: null,
    foreign: null,
  })
  return serviceView()
}

/** 路由访问时的后台补探活：不阻塞响应，失败不外抛。 */
function kickEnsure(log) {
  const now = Date.now()
  if (inFlight) return inFlight
  if (now - lastKickAt < KICK_COOLDOWN) return null
  lastKickAt = now
  const p = ensureService(log)
  if (p && typeof p.catch === 'function') p.catch(() => { /* runEnsure 内部已兜底 */ })
  return p
}

/* ------------------------------------------------------------------ */
/* 工作区作用域                                                        */
/* ------------------------------------------------------------------ */

export function scopeView(sessionId = '') {
  const scoped = WORKSPACE.length > 0
  const want = scoped ? encodeWorkspace(WORKSPACE) : null
  const bySession = findDirForSession(sessionId)
  const now = newestSessionDir()
  const svc = serviceView()
  const baseHint = !scoped
    ? '未限制工作区（所有会话都显示）'
    : bySession
      ? (bySession === want ? '当前会话属于本工作区' : '当前会话属于 ' + bySession)
      : (now === null ? '找不到会话目录（首次启动？）' : '拿不到 session id')
  const hint = svc.up
    ? baseHint
    : baseHint + '；本机服务未启动（' + (svc.detail || svc.reason || svc.state) + '）'
  return {
    ok: true,
    version: pluginVersion(),
    repo: REPO,
    home: HOME,
    workspace: scoped ? WORKSPACE : null,
    scope: scoped ? 'workspace' : 'global',
    script: SCRIPT,
    autostart: AUTOSTART,
    session: sessionId || null,
    sessionDir: bySession,
    expectedDir: want,
    activeSessionDir: now,
    // 精确判定：会话目录名就是工作区路径的编码。未限制工作区时恒为 true。
    sessionActive: !scoped ? true : (bySession === null ? null : bySession === want),
    // 兜底判定（全局最近会话，不可靠，只在拿不到 session id 时用）。
    heuristicActive: !scoped ? true : now === want,
    hint,
    service: svc,
    health: svc.health,
    serverTime: new Date().toISOString(),
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 路由                                                           */
/* ------------------------------------------------------------------ */

function sendJson(res, status, body) {
  if (res.headersSent) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(text)
}

function isLocalHostname(hostname) {
  return LOCAL_HOSTS.has(String(hostname || '').toLowerCase())
}

function isLocalUrl(value) {
  try { return isLocalHostname(new URL(value).hostname) } catch { return false }
}

/** Origin / Referer 白名单：只认本机 GUI。无这两个头（curl、同源导航）放行。 */
function originGate(req) {
  const origin = req.headers.origin || ''
  const referer = req.headers.referer || ''
  const problems = []
  if (origin && !isLocalUrl(origin)) problems.push('origin')
  if (referer && !isLocalUrl(referer)) problems.push('referer')
  return {
    ok: problems.length === 0,
    origin: origin || null,
    referer: referer || null,
    problems,
  }
}

export function createScopeHandler(log) {
  return async function scopeHandler(req, res) {
    const startedAt = Date.now()
    try {
      const url = new URL(req.url || '/', BASE)
      const p = url.pathname
      const isScope = p === '/api/mifit/scope' || p.startsWith('/api/mifit/scope/')
      const isCheck = p === '/api/mifit/update'
      const isApply = p === '/api/mifit/update/apply'
      if (!isScope && !isCheck && !isApply) {
        return sendJson(res, 404, { ok: false, error: 'not_found', path: p })
      }
      const allow = isApply ? 'POST' : 'GET'
      if (req.method !== allow) {
        res.setHeader('allow', allow)
        return sendJson(res, 405, {
          ok: false,
          error: 'method_not_allowed',
          method: req.method || null,
          allow,
        })
      }
      const gate = originGate(req)
      if (!gate.ok) {
        return sendJson(res, 403, {
          ok: false,
          error: 'cross_origin',
          origin: gate.origin,
          referer: gate.referer,
          detail: '只允许本机 GUI（127.0.0.1 / localhost / ::1）调用',
          service: serviceView(),
        })
      }

      // —— 插件本体更新：查最新版本 ——
      if (isCheck) {
        const force = url.searchParams.get('force') === '1'
        const data = await checkPluginUpdate({
          repo: REPO,
          current: pluginVersion() || '',
          cache: updateCache,
          force,
          token: GH_TOKEN,
        })
        updateCache = { at: Date.now(), data }
        return sendJson(res, 200, {
          ...data,
          repo: REPO,
          strategy: fs.existsSync(path.join(HERE, '.git')) ? 'git' : 'manual',
          tookMs: Date.now() - startedAt,
        })
      }

      // —— 插件本体更新：git 快进安装 ——
      if (isApply) {
        if (updateInFlight) {
          return sendJson(res, 200, { ok: false, error: 'busy', detail: '已经在更新中，请稍候' })
        }
        updateInFlight = applyGitUpdate({ dir: HERE })
        let out
        try {
          out = await updateInFlight
        } finally {
          updateInFlight = null
        }
        updateCache = { at: 0, data: null }
        return sendJson(res, 200, { ...out, current: pluginVersion() || out.to || '', tookMs: Date.now() - startedAt })
      }

      const sid = (url.searchParams.get('session') || '').trim().slice(0, 200)
      // 状态可能是陈旧的（服务被外部杀掉）：超过健康缓存就让后台补一次探活，
      // 响应不等它，避免 8s 启动把路由拖死；探活结果会进下一次响应的 service 字段。
      if (service.state !== 'starting' && (!service.up || Date.now() - lastUpCheck > HEALTH_TTL)) {
        kickEnsure(log)
      }

      const body = scopeView(sid)
      body.tookMs = Date.now() - startedAt
      return sendJson(res, 200, body)
    } catch (err) {
      // 任何内部异常都降级成 200 + 结构化 JSON，别让前端只看到 500。
      const message = err && err.message ? err.message : String(err)
      logWarn(log, '[mifit] scope 路由异常：%s', message)
      return sendJson(res, 200, {
        ok: false,
        error: 'internal',
        message,
        home: HOME,
        workspace: HOME,
        sessionActive: null,
        heuristicActive: false,
        hint: 'scope 接口异常：' + message,
        service: serviceView(),
      })
    }
  }
}

export const name = 'mifit-connector'

export function apply(ctx) {
  const log = logOf(ctx)
  if (log) activeLog = log

  // 启动即探一次（不 await，不阻塞宿主启动）。
  kickEnsure(log)

  // 看门狗：服务掉了自己爬起来；端口冲突时只重复探活，不 spawn。
  if (ctx && typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const timer = setInterval(() => {
        if (!inFlight) ensureService(log)
      }, WATCHDOG_INTERVAL)
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    }, 'mifit: service watchdog')
  }

  // 只有这个工作区该看到胶囊：把判定结果作为一个小接口给浏览器半边。
  // 挂在 /api/mifit 这一层而不是 /api/mifit/scope：
  // 前缀路由只会收到「以该前缀开头」的请求，/api/mifit/update 以前根本没到过这里，
  // 直接被网关的 catch-all 接走回 401，界面就显示成「检查更新失败」。
  if (ctx && typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scoped) => {
      const server = scoped.webServer
      const handler = createScopeHandler(log)
      scoped.effect(
        () => server.register({ kind: 'prefix', path: '/api/mifit', handler }),
        'mifit: scope route',
      )
      logInfo(log, '[mifit] API mounted at /api/mifit (scope / update / update/apply)')
    })
  }
}