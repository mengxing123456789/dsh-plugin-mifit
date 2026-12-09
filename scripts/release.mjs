#!/usr/bin/env node
/**
 * 建/更新 GitHub Release 并上传 zip 资产（只用 REST，不依赖 gh）。
 *
 *   node scripts/release.mjs v1.7.0 --notes notes.md [--zip dist/x.zip] [--no-proxy]
 *
 * - Token：GITHUB_TOKEN / GH_TOKEN → 否则问 git credential-manager
 * - 代理：HTTPS_PROXY / GIT_HTTP_PROXY，默认 http://127.0.0.1:7890；--no-proxy 直连
 * - 走系统 curl（Node 自带 fetch 不读代理环境变量），临时文件放 os.tmpdir()
 * - 幂等：同名 Release 存在就 PATCH 正文；同名资产先删再传
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const [owner, repo] = (pkg.repository.url.match(/github\.com[/:]([^/]+)\/([^/.]+)/) || []).slice(1)
if (!owner || !repo) { console.error('package.json 的 repository 不是 GitHub 地址'); process.exit(2) }

const argv = process.argv.slice(2)
const tag = argv[0]
if (!tag) { console.error('用法：node scripts/release.mjs vX.Y.Z [--notes file] [--zip file] [--no-proxy]'); process.exit(2) }
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d }
const notesFile = argOf('--notes', '')
const zipFile = path.resolve(root, argOf('--zip', path.join('dist', `dsh-plugin-mifit-${pkg.version}.zip`)))
const useProxy = !argv.includes('--no-proxy')
const proxy = process.env.HTTPS_PROXY || process.env.GIT_HTTP_PROXY || 'http://127.0.0.1:7890'
const body = notesFile ? fs.readFileSync(path.resolve(root, notesFile), 'utf8') : `Release ${tag}`

function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN
  const out = execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' })
  const m = out.match(/password=(.+)/)
  return m ? m[1].trim() : ''
}
const tok = token()
if (!tok) { console.error('没有 GitHub token（设 GITHUB_TOKEN，或先 git push 让凭据管理器存一份）'); process.exit(2) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mifit-rel-'))
function curl(method, url, { json, file, contentType } = {}) {
  const args = ['-sS', '--max-time', '180', '-X', method, '-H', `Authorization: Bearer ${tok}`, '-H', 'Accept: application/vnd.github+json', '-H', 'User-Agent: dsh-plugin-mifit-release']
  if (useProxy) args.push('-x', proxy)
  if (json !== undefined) {
    const f = path.join(tmp, `body-${Date.now()}.json`)
    fs.writeFileSync(f, JSON.stringify(json), 'utf8')
    args.push('-H', 'Content-Type: application/json', '--data-binary', `@${f}`)
  } else if (file) {
    args.push('-H', `Content-Type: ${contentType || 'application/octet-stream'}`, '--data-binary', `@${file}`)
  }
  args.push('-w', '\n%{http_code}', url)
  const r = spawnSync('curl', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const out = (r.stdout || '').trim()
  const nl = out.lastIndexOf('\n')
  const status = Number(out.slice(nl + 1))
  const text = out.slice(0, nl)
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (r.status !== 0) throw new Error(`curl 失败：${r.stderr || r.status}`)
  if (status < 200 || status >= 300) throw new Error(`${method} ${url} → ${status} ${String(text).slice(0, 300)}`)
  return data
}

const base = `https://api.github.com/repos/${owner}/${repo}`
let rel = null
try {
  rel = curl('GET', `${base}/releases/tags/${tag}`)
  rel = curl('PATCH', `${base}/releases/${rel.id}`, { json: { body, draft: false, prerelease: false } })
  console.log(`· 已存在 Release ${tag}，更新正文（id=${rel.id}）`)
} catch {
  rel = curl('POST', `${base}/releases`, { json: { tag_name: tag, name: `${pkg.name} ${tag}`, body, draft: false, prerelease: false } })
  console.log(`· 新建 Release ${tag}（id=${rel.id}）`)
}

if (!fs.existsSync(zipFile)) { console.error(`找不到资产：${zipFile}`); process.exit(2) }
for (const a of rel.assets || []) curl('DELETE', `${base}/releases/assets/${a.id}`)
const name = path.basename(zipFile)
const up = curl('POST', `https://uploads.github.com/repos/${owner}/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, {
  file: zipFile,
  contentType: 'application/zip',
})
console.log(`✓ ${rel.html_url}`)
console.log(`✓ ${name}  ${Number(up.size || 0).toLocaleString()} B  id=${up.id}`)
fs.rmSync(tmp, { recursive: true, force: true })
