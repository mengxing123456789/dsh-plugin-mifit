#!/usr/bin/env node
/**
 * 打发布包：把 package.json 的 files 白名单（外加 README/CHANGELOG/LICENSE）
 * 复制到一个干净目录，用系统 tar 打成 zip，输出到 dist/。
 *
 *   node scripts/pack.mjs            # → dist/dsh-plugin-mifit-<version>.zip
 *   node scripts/pack.mjs --out x.zip
 *
 * 不依赖任何第三方包；Windows 自带 bsdtar 支持 -a 按扩展名选格式。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const argv = process.argv.slice(2)
const outArg = argv.indexOf('--out')
const outName = outArg >= 0 ? argv[outArg + 1] : `dsh-plugin-mifit-${pkg.version}.zip`
const outFile = path.resolve(root, 'dist', outName)

const extra = ['README.md', 'CHANGELOG.md', 'LICENSE']
const patterns = [...pkg.files.filter((f) => !f.startsWith('!')), ...extra]

function walk(from, rel, into) {
  const abs = path.join(from, rel)
  if (!fs.existsSync(abs)) return
  const st = fs.statSync(abs)
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs)) walk(from, path.join(rel, name), into)
    return
  }
  const dest = path.join(into, rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(abs, dest)
}

// 简单的 glob 支持：`locale/*.json`
function expand(p) {
  if (!p.includes('*')) return [p]
  const dir = path.dirname(p)
  const re = new RegExp('^' + path.basename(p).replace(/\./g, '\\.').replace(/\*/g, '[^/\\\\]+') + '$')
  const abs = path.join(root, dir)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs).filter((n) => re.test(n)).map((n) => path.join(dir, n))
}

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'mifit-pack-'))
try {
  let count = 0
  for (const p of patterns) {
    for (const rel of expand(p)) {
      if (rel.includes('__pycache__')) continue
      walk(root, rel, stage)
      count += 1
    }
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  if (fs.existsSync(outFile)) fs.rmSync(outFile)
  execFileSync('tar', ['-a', '-c', '-f', outFile, '-C', stage, '.'], { stdio: 'inherit' })
  const size = fs.statSync(outFile).size
  const entries = fs.readdirSync(stage, { recursive: true }).length
  console.log(`✓ ${path.relative(root, outFile)}  ${size.toLocaleString()} B  (${entries} entries, ${count} patterns)`)
} finally {
  fs.rmSync(stage, { recursive: true, force: true })
}
