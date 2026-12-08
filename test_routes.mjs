/**
 * 路由回归：/api/mifit/update 必须由插件自己的 handler 服务。
 *
 * 背景（1.6.2 的真实 bug）：路由注册成 prefix '/api/mifit/scope'，前缀只匹配
 * 以它开头的请求，于是 /api/mifit/update 根本到不了 handler，被网关 catch-all
 * 回 401，界面就显示「检查更新失败」。
 *
 * 用法：node test_routes.mjs [index.js 路径]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = path.resolve(process.argv[2] || path.join(DIR, 'index.js'))

let pass = 0
let fail = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  ok   ' + name) } else {
    fail += 1
    console.log('  FAIL ' + name + (extra ? '  [' + extra + ']' : ''))
  }
}

const src = fs.readFileSync(ENTRY, 'utf8')

console.log('\n[1] 路由注册')
{
  const m = src.match(/server\.register\(\{\s*kind:\s*'prefix',\s*path:\s*'([^']+)'/m)
  ok('注册了 prefix 路由', !!m)
  const registered = m ? m[1] : ''
  ok('前缀覆盖 /api/mifit/update', registered === '/api/mifit', '实际: ' + registered)
  ok('前缀覆盖 /api/mifit/scope', '/api/mifit/scope' === registered || '/api/mifit/scope'.startsWith(registered + '/'))
  ok('前缀覆盖 /api/mifit/update/apply', '/api/mifit/update/apply'.startsWith(registered + '/'))
}

console.log('\n[2] handler 真的能服务三条路由')
const mod = await import('file:///' + ENTRY.replace(/\\/g, '/'))
ok('导出了 createScopeHandler', typeof mod.createScopeHandler === 'function')

const call = async (pathname, method = 'GET') => {
  const handler = mod.createScopeHandler(() => {})
  const req = { url: pathname, method, headers: { host: '127.0.0.1:1' } }
  const out = { status: 0, body: null, headers: {} }
  const res = {
    headersSent: false,
    setHeader(k, v) { out.headers[k.toLowerCase()] = v },
    writeHead(status) { out.status = status; this.headersSent = true },
    end(text) { out.body = JSON.parse(text) },
  }
  await handler(req, res)
  return out
}

const r1 = await call('/api/mifit/scope')
ok('/scope → 200 且 ok', r1.status === 200 && r1.body && r1.body.ok === true, 'status=' + r1.status)

const r2 = await call('/api/mifit/update')
ok('/update → 200（不再是 404/401）', r2.status === 200, 'status=' + r2.status + ' body=' + JSON.stringify(r2.body).slice(0, 120))
ok('/update 带版本信息', !!(r2.body && (r2.body.current || r2.body.ok === true || r2.body.latest !== undefined)),
  JSON.stringify(r2.body).slice(0, 160))

const r3 = await call('/api/mifit/update/apply', 'POST')
ok('/update/apply POST → 除了 404/405，其它状态都说明到了 handler',
  r3.status !== 404 && r3.status !== 405, 'status=' + r3.status)

const r4 = await call('/api/mifit/nonexistent')
ok('未知子路径 → 404 且带 path 字段（说明是插件回的，不是网关）',
  r4.status === 404 && r4.body && r4.body.path === '/api/mifit/nonexistent', 'status=' + r4.status)

console.log('\n' + (fail ? 'SOME FAILED' : 'ALL PASS') + ' (' + pass + ')' + (fail ? '  fail=' + fail : ''))
process.exit(fail ? 1 : 0)
