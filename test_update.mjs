// 插件本体更新（update.mjs）验收：版本比较、查询、缓存、离线降级、git 策略。
// 用法：node test_update.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_REPO,
  parseVersion,
  compareVersions,
  checkPluginUpdate,
  fetchLatestRelease,
  applyGitUpdate,
  readPackageVersion,
} from './update.mjs'

const results = []
const check = (name, ok, extra) => {
  results.push([name, ok])
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''))
}

const jsonRes = (obj, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => obj,
})
const release = (tag) => ({
  tag_name: tag,
  name: tag,
  html_url: 'https://github.com/' + DEFAULT_REPO + '/releases/tag/' + tag,
  body: 'notes for ' + tag,
  published_at: '2026-12-08T00:00:00Z',
})

// 1) 版本解析与比较
check('parseVersion 去 v 前缀', parseVersion('v1.6.0') === '1.6.0')
check('parseVersion 去预发布后缀', parseVersion('1.6.0-beta.1') === '1.6.0')
check('parseVersion 空值', parseVersion('') === '' && parseVersion(null) === '')
check('1.6.0 > 1.5.5', compareVersions('1.6.0', '1.5.5') === 1)
check('相等', compareVersions('v1.5.5', '1.5.5') === 0)
check('1.10.0 > 1.9.9（按数字段）', compareVersions('1.10.0', '1.9.9') === 1)
check('2.0 = 2.0.0（缺段补 0）', compareVersions('2.0', '2.0.0') === 0)

// 2) 查最新版：有新版本
let calls = 0
const fakeNewer = async () => {
  calls += 1
  return jsonRes(release('v1.6.0'))
}
const r1 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: fakeNewer, now: 1000 })
check('查询成功', r1.ok === true, JSON.stringify({ error: r1.error }))
check('识别到新版本', r1.updateAvailable === true && r1.latest === '1.6.0')
check('带 Release 链接', String(r1.url).includes('/releases/tag/v1.6.0'))
check('带更新说明', String(r1.notes).includes('notes for v1.6.0'))
check('checked_at 是 ISO', new Date(r1.checked_at).getTime() === 1000)
check('没有用缓存', r1.cached === false)

// 3) 已是最新
const r2 = await checkPluginUpdate({ current: '1.6.0', fetchImpl: fakeNewer, now: 2000, force: true })
check('同版本不报更新', r2.ok === true && r2.updateAvailable === false)

// 4) 缓存：TTL 内不再请求
calls = 0
const cache = { at: 5000, data: { ok: true, current: '1.5.5', latest: '1.6.0', updateAvailable: true } }
const r3 = await checkPluginUpdate({ current: '1.5.5', cache, now: 5000 + 60_000, fetchImpl: fakeNewer })
check('命中缓存不请求', calls === 0 && r3.cached === true && r3.latest === '1.6.0')
const r4 = await checkPluginUpdate({ current: '1.5.5', cache, now: 5000 + 60_000, force: true, fetchImpl: fakeNewer })
check('force 绕过缓存', calls === 1 && r4.cached === false)
const r5 = await checkPluginUpdate({ current: '1.5.5', cache, now: 5000 + 31 * 60_000, fetchImpl: fakeNewer })
check('超过 TTL 重新请求', calls === 2 && r5.cached === false)

// 5) 失败降级：三条通道都不可用才报 unavailable；超时直接报 timeout
const boom = async () => { throw new Error('ECONNREFUSED') }
const r6 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: boom })
check('全通道异常 → unavailable', r6.ok === false && r6.error === 'unavailable', r6.error)
const r7 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: async () => jsonRes({}, 404) })
check('全部 404 → unavailable', r7.ok === false && r7.error === 'unavailable', r7.error)
const aborted = async () => {
  const e = new Error('aborted')
  e.name = 'AbortError'
  throw e
}
const r8 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: aborted })
check('超时 → timeout', r8.ok === false && r8.error === 'timeout', r8.error)
const r9 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: async () => jsonRes({ tag_name: '' }) })
check('缺版本号且无降级 → unavailable', r9.ok === false && r9.error === 'unavailable', r9.error)
check('失败时仍回传 current', r6.current === '1.5.5')
check('失败不抛异常', typeof r6.checked_at === 'string')

// 5b) API 限流 → 302 降级
const limitedThenRedirect = async (url) => {
  if (url.startsWith('https://api.github.com/')) return jsonRes({ message: 'rate limited' }, 403)
  if (url.includes('/releases/latest')) {
    return {
      ok: false,
      status: 302,
      headers: { get: (k) => (k.toLowerCase() === 'location'
        ? 'https://github.com/' + DEFAULT_REPO + '/releases/tag/v2.0.0'
        : null) },
      json: async () => ({}),
    }
  }
  return jsonRes({}, 404)
}
const r10 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: limitedThenRedirect })
check('403 限流 → 走 302 拿到版本', r10.ok === true && r10.latest === '2.0.0', JSON.stringify({ ok: r10.ok, latest: r10.latest, error: r10.error }))
check('降级结果带 release 链接', String(r10.url).includes('/releases/tag/v2.0.0'))

// 5c) API 与 302 都挂 → raw package.json 兜底
const rawFallback = async (url) => {
  if (url.startsWith('https://api.github.com/')) return jsonRes({}, 403)
  if (url.includes('/releases/latest')) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) }
  if (url.includes('raw.githubusercontent.com')) return jsonRes({ name: 'dsh-plugin-mifit', version: '3.1.4' })
  return jsonRes({}, 404)
}
const r11 = await checkPluginUpdate({ current: '1.5.5', fetchImpl: rawFallback })
check('API + 302 都挂 → raw 兜底', r11.ok === true && r11.latest === '3.1.4', JSON.stringify({ ok: r11.ok, latest: r11.latest }))

// 6) fetchLatestRelease 独立可用（不传 fetchImpl 时用全局 fetch，这里注入假的）
const rel = await fetchLatestRelease({ fetchImpl: async () => jsonRes(release('v2.3.4')) })
check('fetchLatestRelease 解析 tag', rel.ok === true && rel.version === '2.3.4' && rel.tag === 'v2.3.4')

// 7) 一键更新：非 git 目录明确拒绝，不误伤
const dir = mkdtempSync(join(tmpdir(), 'mifit-upd-'))
try {
  const out = await applyGitUpdate({ dir })
  check('非 git 目录 → not_git', out.ok === false && out.error === 'not_git', out.error)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
const noDir = await applyGitUpdate({})
check('缺参数 → no_dir', noDir.ok === false && noDir.error === 'no_dir')

// 8) 本仓库自身
const ver = readPackageVersion(process.cwd())
check('能读到 package.json 版本', /^\d+\.\d+\.\d+/.test(ver), ver)

const failed = results.filter((r) => !r[1])
console.log('\n' + (failed.length ? 'SOME FAILED (' + failed.length + ')' : 'ALL PASS (' + results.length + ')'))
process.exit(failed.length ? 1 : 0)
