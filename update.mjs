/**
 * 插件本体更新：版本比较、查询 GitHub 最新 Release、git 拉取安装。
 *
 * 设计约束：
 *  - 只做「查询」与「git 快进拉取」，不覆盖本地改动（--ff-only，冲突即失败并回报）。
 *  - 网络失败一律结构化返回，不抛给宿主；离线时界面显示「检查失败」，不影响其它功能。
 *  - 纯函数可单测：parseVersion / compareVersions / checkPluginUpdate 都可注入 fetch。
 */
import { existsSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'

export const DEFAULT_REPO = 'mengxing123456789/dsh-plugin-mifit'
export const CACHE_TTL_MS = 30 * 60 * 1000

/** "v1.6.0" / "1.6.0-beta.1" → "1.6.0" */
export function parseVersion(value) {
  const raw = String(value == null ? '' : value).trim()
  if (!raw) return ''
  return raw.replace(/^v/i, '').split(/[+\-\s]/)[0]
}

/** 数字段比较：a>b 返回 1，相等 0，a<b 返回 -1；非数字段按字符串比较。 */
export function compareVersions(a, b) {
  const pa = parseVersion(a).split('.')
  const pb = parseVersion(b).split('.')
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] === undefined ? '0' : pa[i]
    const y = pb[i] === undefined ? '0' : pb[i]
    const nx = Number(x)
    const ny = Number(y)
    const bothNumeric = Number.isFinite(nx) && Number.isFinite(ny)
    if (bothNumeric) {
      if (nx !== ny) return nx > ny ? 1 : -1
      continue
    }
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

export function readPackageVersion(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : ''
  } catch {
    return ''
  }
}

/**
 * 查最新 Release。三条通道按顺序降级，任何一条成功就返回：
 *   1. GitHub API（能拿到更新说明；未登录时共享 IP 可能 403 限流）
 *   2. /releases/latest 的 302 Location（不吃 API 配额）
 *   3. raw.githubusercontent 上的 main/package.json（最保底，只给版本号）
 *
 * fetchImpl 可注入（测试用），默认用全局 fetch；token 可选，仅用于提高 API 配额。
 * 返回 { ok, version, tag, url, notes, published_at, source } 或 { ok:false, error }。
 */
export async function fetchLatestRelease(options = {}) {
  const {
    repo = DEFAULT_REPO,
    fetchImpl = globalThis.fetch,
    timeoutMs = 8000,
    token = '',
  } = options
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'no_fetch' }

  const withTimeout = async (fn) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
    try {
      return await fn(controller ? controller.signal : undefined)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const base = 'https://github.com/' + repo
  const headers = { 'user-agent': 'dsh-plugin-mifit', accept: 'application/vnd.github+json' }
  if (token) headers.authorization = 'Bearer ' + token

  // 1) API
  try {
    const res = await withTimeout((signal) => fetchImpl('https://api.github.com/repos/' + repo + '/releases/latest', { headers, signal }))
    if (res && res.ok) {
      const json = await res.json()
      const tag = String(json.tag_name || json.name || '')
      const version = parseVersion(tag)
      if (version) {
        return {
          ok: true,
          version,
          tag,
          url: String(json.html_url || base + '/releases/tag/' + tag),
          notes: String(json.body || '').slice(0, 1400),
          name: String(json.name || ''),
          published_at: json.published_at || null,
          source: 'api',
        }
      }
    }
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')
    if (aborted) return { ok: false, error: 'timeout' }
    // 其它错误继续降级，只有全部通道都失败才回报
  }

  // 2) 302 Location：/releases/latest → /releases/tag/vX.Y.Z
  try {
    const res = await withTimeout((signal) => fetchImpl(base + '/releases/latest', {
      headers: { 'user-agent': 'dsh-plugin-mifit' },
      redirect: 'manual',
      signal,
    }))
    const location = res && res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location')
      : null
    const tag = location ? String(location).split('/').pop() : ''
    const version = parseVersion(tag)
    if (version) {
      return {
        ok: true,
        version,
        tag: 'v' + version,
        url: base + '/releases/tag/' + (tag || 'v' + version),
        notes: '',
        name: '',
        published_at: null,
        source: 'redirect',
      }
    }
  } catch (err) { /* 继续降级 */ }

  // 3) raw package.json
  try {
    const res = await withTimeout((signal) => fetchImpl(
      'https://raw.githubusercontent.com/' + repo + '/main/package.json',
      { headers: { 'user-agent': 'dsh-plugin-mifit' }, signal },
    ))
    if (res && res.ok) {
      const pkg = await res.json()
      const version = parseVersion(pkg.version)
      if (version) {
        return {
          ok: true,
          version,
          tag: 'v' + version,
          url: base + '/releases/tag/v' + version,
          notes: '',
          name: '',
          published_at: null,
          source: 'raw',
        }
      }
    }
  } catch (err) { /* 全部失败，下面统一返回 */ }

  return { ok: false, error: 'unavailable' }
}

/**
 * 带缓存与版本判断的检查。cache 形如 { at, data }。
 * 返回 { ok, current, latest, updateAvailable, url, notes, published_at, checked_at, cached, error? }
 */
export async function checkPluginUpdate(options = {}) {
  const {
    repo = DEFAULT_REPO,
    current = '',
    cache = null,
    now = Date.now(),
    ttlMs = CACHE_TTL_MS,
    force = false,
    fetchImpl,
    token = '',
  } = options

  if (!force && cache && cache.at && now - cache.at < ttlMs && cache.data) {
    return { ...cache.data, current, cached: true }
  }

  const rel = await fetchLatestRelease({ repo, fetchImpl, token })
  const checkedAt = new Date(now).toISOString()
  if (!rel.ok) {
    return {
      ok: false,
      current,
      latest: null,
      updateAvailable: false,
      error: rel.error,
      message: rel.message || null,
      checked_at: checkedAt,
      cached: false,
    }
  }
  return {
    ok: true,
    current,
    latest: rel.version,
    tag: rel.tag,
    updateAvailable: compareVersions(rel.version, current) > 0,
    url: rel.url,
    notes: rel.notes,
    name: rel.name,
    published_at: rel.published_at,
    checked_at: checkedAt,
    cached: false,
  }
}

function runGit(args, cwd, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : 0,
          message: err && err.message ? String(err.message).slice(0, 500) : null,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        })
      },
    )
  })
}

/**
 * 一键更新：只在插件目录是 git 克隆、且能 --ff-only 快进时执行。
 * 返回 { ok, from, to, log } 或 { ok:false, error, detail, log }。
 */
export async function applyGitUpdate(options = {}) {
  const { dir, timeoutMs = 120000 } = options
  if (!dir) return { ok: false, error: 'no_dir' }
  if (!existsSync(join(dir, '.git'))) {
    return {
      ok: false,
      error: 'not_git',
      detail: '这个安装目录不是 git 克隆，无法一键更新；请用 npm 或 git 手动更新',
    }
  }
  const from = readPackageVersion(dir)
  const pull = await runGit(
    ['-c', 'credential.interactive=false', '-c', 'core.quotepath=false', 'pull', '--ff-only'],
    dir,
    timeoutMs,
  )
  const to = readPackageVersion(dir)
  const log = [pull.stdout, pull.stderr].filter(Boolean).join('\n').trim().slice(-1500)
  if (!pull.ok) {
    return {
      ok: false,
      error: 'git_failed',
      detail: pull.message || 'git pull 失败',
      from,
      to,
      log,
    }
  }
  return { ok: true, from, to, changed: from !== to, log }
}
