#!/usr/bin/env node
/**
 * 自检脚本（纯 Node 内置模块，无第三方依赖）。
 *
 * 用法：
 *   node selfcheck.mjs
 *   node selfcheck.mjs http://127.0.0.1:56110
 *   MIFIT_WORKSPACE=/path/to/workspace node selfcheck.mjs
 *
 * 检查项：
 *   1. encodeWorkspace(WORKSPACE) 与 DSH 会话目录名一致（含非 ASCII 的 ~XXXX 转义）
 *   2. /health 返回 ok:true，且 server.name === 'mifit'
 *   3. /api/mifit/scope?session=<本工作区会话> → sessionActive:true + 结构齐全
 *   4. /api/mifit/scope?session=<其它工作区会话> → sessionActive:false
 *   5. 响应头 Cache-Control: no-store
 *   6. 非 GET → 405；跨站 Origin → 403（路由安全）
 *   7. 响应里 service.up / service.state 可观测（服务未启动时能看到原因）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { encodeWorkspace, fetchJson } from './index.js'

const WORKSPACE = process.env.MIFIT_WORKSPACE || process.cwd()
const EXPECTED_DIR = encodeWorkspace(WORKSPACE)
const SESSIONS = path.join(os.homedir(), '.dsh', 'sessions')
const BASE = (process.argv[2] || process.env.DSH_WEB_URL || 'http://127.0.0.1:56110').replace(/\/+$/, '')
const SCOPE = BASE + '/api/mifit/scope'
const HEALTH = 'http://127.0.0.1:8788/health'

const results = []
function assert(cond, message) {
  if (!cond) throw new Error(message)
}
async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ ok: true, name, detail: detail || '' })
  } catch (err) {
    results.push({ ok: false, name, detail: err && err.message ? err.message : String(err) })
  }
}

/** 某个会话父目录下最新的会话 id（去掉 session- 前缀）。 */
function latestSessionId(parentDir) {
  const full = path.join(SESSIONS, parentDir)
  let entries = []
  try { entries = fs.readdirSync(full, { withFileTypes: true }) } catch { return null }
  let best = null
  let bestAt = 0
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = path.join(full, entry.name, 'session.v4.jsonl.zstd')
    try {
      const at = fs.statSync(file).mtimeMs
      if (at > bestAt) { bestAt = at; best = entry.name }
    } catch { /* 没有会话文件 */ }
  }
  return best ? best.replace(/^session-/, '') : null
}

function otherWorkspaceSessionId() {
  let dirs = []
  try { dirs = fs.readdirSync(SESSIONS, { withFileTypes: true }) } catch { return null }
  for (const dir of dirs) {
    if (!dir.isDirectory() || dir.name === EXPECTED_DIR) continue
    const sid = latestSessionId(dir.name)
    if (sid) return { sid, dir: dir.name }
  }
  return null
}

const sessionSelf = latestSessionId(EXPECTED_DIR)
const sessionOther = otherWorkspaceSessionId()

function scopeShape(body) {
  for (const key of ['home', 'sessionActive', 'heuristicActive', 'service']) {
    assert(Object.prototype.hasOwnProperty.call(body, key), '缺少字段 ' + key)
  }
  assert(typeof body.home === 'string' && body.home.length > 0, 'home 不是字符串')
  assert(typeof body.heuristicActive === 'boolean', 'heuristicActive 不是布尔')
  assert(body.sessionActive === true || body.sessionActive === false || body.sessionActive === null, 'sessionActive 取值不对')
  assert(body.service && typeof body.service.up === 'boolean', 'service.up 不是布尔')
}

async function main() {
  console.log('[selfcheck] GUI ' + BASE)
  console.log('[selfcheck] 本工作区会话：' + (sessionSelf || '(无)') + '；其它工作区会话：' + (sessionOther ? sessionOther.sid + ' @ ' + sessionOther.dir : '(无)'))

  await check('encodeWorkspace 与 DSH 会话目录编码一致', () => {
    const got = encodeWorkspace(WORKSPACE)
    assert(got === EXPECTED_DIR, '得到 ' + got + '，期望 ' + EXPECTED_DIR)
    return got
  })

  await check('/health 探活（1.5s 超时）', async () => {
    const res = await fetchJson(HEALTH, { timeout: 1500 })
    assert(res.json, '无 JSON 响应（status=' + res.status + ' error=' + (res.error || '-') + '）')
    assert(res.json.ok === true, 'ok 不是 true：' + JSON.stringify(res.json.error))
    assert(res.json.server && res.json.server.name === 'mifit', 'server.name 不是 mifit')
    return 'records=' + res.json.records + ' scan_ms=' + res.json.scan_ms
  })

  if (sessionSelf) {
    await check('/api/mifit/scope 本工作区会话 → sessionActive:true', async () => {
      const res = await fetchJson(SCOPE + '?session=' + encodeURIComponent(sessionSelf), { timeout: 1500 })
      assert(res.ok && res.json, 'HTTP ' + res.status + ' error=' + (res.error || '-'))
      scopeShape(res.json)
      assert(res.json.sessionActive === true, 'sessionActive=' + JSON.stringify(res.json.sessionActive))
      assert(res.json.sessionDir === EXPECTED_DIR, 'sessionDir=' + JSON.stringify(res.json.sessionDir))
      return 'service=' + res.json.service.state + ' up=' + res.json.service.up
    })
  } else {
    await check('/api/mifit/scope 本工作区会话 → sessionActive:true', () => {
      throw new Error('在 ' + SESSIONS + ' 下找不到 ' + EXPECTED_DIR + ' 的会话，无法验证')
    })
  }

  if (sessionOther) {
    await check('/api/mifit/scope 其它工作区会话 → sessionActive:false', async () => {
      const res = await fetchJson(SCOPE + '?session=' + encodeURIComponent(sessionOther.sid), { timeout: 1500 })
      assert(res.ok && res.json, 'HTTP ' + res.status + ' error=' + (res.error || '-'))
      scopeShape(res.json)
      assert(res.json.sessionActive === false, 'sessionActive=' + JSON.stringify(res.json.sessionActive))
      return sessionOther.sid + ' → ' + JSON.stringify(res.json.sessionDir)
    })
  } else {
    await check('/api/mifit/scope 其它工作区会话 → sessionActive:false', () => {
      throw new Error('找不到其它工作区的会话，无法验证负例')
    })
  }

  await check('scope 响应带 Cache-Control: no-store', async () => {
    const res = await fetchJson(SCOPE, { timeout: 1500 })
    assert(res.headers, '没有响应头')
    const cache = res.headers.get('cache-control') || ''
    assert(/no-store/i.test(cache), 'cache-control=' + JSON.stringify(cache))
    return cache
  })

  await check('非 GET 请求被拒绝（405）', async () => {
    const res = await fetchJson(SCOPE, { method: 'POST', timeout: 1500 })
    assert(res.status === 405, 'status=' + res.status)
    assert(res.json && res.json.error === 'method_not_allowed', 'error=' + JSON.stringify(res.json && res.json.error))
    return '405 ' + res.json.error
  })

  await check('跨站 Origin 被拒绝（403）', async () => {
    const res = await fetchJson(SCOPE, { timeout: 1500, headers: { origin: 'http://evil.example' } })
    assert(res.status === 403, 'status=' + res.status)
    assert(res.json && res.json.error === 'cross_origin', 'error=' + JSON.stringify(res.json && res.json.error))
    return '403 ' + res.json.error
  })

  await check('service 状态可观测（up / state / reason）', async () => {
    const res = await fetchJson(SCOPE, { timeout: 1500 })
    const svc = res.json && res.json.service
    assert(svc, '响应里没有 service')
    for (const key of ['up', 'state', 'reason', 'detail', 'port', 'checkedAt']) {
      assert(Object.prototype.hasOwnProperty.call(svc, key), 'service 缺少字段 ' + key)
    }
    return 'state=' + svc.state + ' up=' + svc.up + ' reason=' + (svc.reason || '-')
  })

  for (const r of results) {
    console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  — ' + r.detail : ''))
  }
  const failed = results.filter((r) => !r.ok).length
  console.log('\n' + (results.length - failed) + '/' + results.length + ' PASS' + (failed ? '，' + failed + ' FAIL' : '，全部通过'))
  if (failed) {
    console.log('提示：若「service 状态可观测」失败且 GUI 里是旧响应，说明宿主插件还没重载；' +
      '到 GUI「插件」页把 mifit-connector 关→开，或重启 DSH Desktop 后再跑。')
  }
  process.exitCode = failed ? 1 : 0
}

main()