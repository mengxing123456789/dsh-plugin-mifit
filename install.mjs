#!/usr/bin/env node
/**
 * dsh-plugin-mifit 安装器 —— 把插件、服务、配置一次装齐。
 *
 * 用法（Windows / macOS / Linux 通用，只依赖 Node ≥ 20）：
 *
 *   node install.mjs                     # 装到 ~/.dsh/plugins，注册到默认 profile
 *   node install.mjs --workspace <workspace> --port 8788 --python python
 *   node install.mjs --copy              # 复制而不是建链接（链接模式改动即时生效）
 *   node install.mjs --profile web       # 装到指定 profile；--profile all 装到所有
 *   node install.mjs --uninstall         # 撤销注册并删掉装好的目录
 *   node install.mjs --dry-run           # 只打印计划，不落盘
 *
 * 装完要重启 DSH（bundle 在启动时合成）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO = path.dirname(fileURLToPath(import.meta.url))
const PKG = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'))
const BUNDLE_KEY = '@local/dsh-plugin-mifit'
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const PLUGINS_DIR = path.join(DSH_HOME, 'plugins')
const TARGET = path.join(PLUGINS_DIR, PKG.name.replace(/^@[^/]+\//, ''))

/** ---------- 参数 ---------- */
const argv = process.argv.slice(2)
const flags = { workspace: '', port: '', python: '', profile: '', copy: false, noAutostart: false, uninstall: false, dry: false }
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  const next = () => {
    const v = argv[++i]
    if (v === undefined || v.startsWith('--')) die2(`参数 ${a} 需要一个值`)
    return v
  }
  if (a === '--workspace' || a === '-w') flags.workspace = next()
  else if (a === '--port' || a === '-p') flags.port = next()
  else if (a === '--python') flags.python = next()
  else if (a === '--profile') flags.profile = next()
  else if (a === '--copy') flags.copy = true
  else if (a === '--no-autostart') flags.noAutostart = true
  else if (a === '--uninstall') flags.uninstall = true
  else if (a === '--dry-run') flags.dry = true
  else if (a === '--help' || a === '-h') usage(0)
  else die2(`不认识的参数：${a}（--help 看用法）`)
}

function usage(code) {
  const text = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
  const doc = text.split('* 装完要重启 DSH')[0].replace(/^\/\*\*?/, '').replace(/^ \* ?/gm, '')
  console.log(doc.trim())
  process.exit(code)
}
function die2(msg) {
  console.error('✗ ' + msg)
  process.exit(2)
}
function say(msg) { console.log(msg) }
function plan(msg) { console.log((flags.dry ? '· ' : '✓ ') + msg) }

/** ---------- 1. 基础环境 ---------- */
say(`dsh-plugin-mifit ${PKG.version} 安装器`)
say(`  仓库      ${REPO}`)
say(`  DSH 目录  ${DSH_HOME}`)
say('')

if (Number(process.versions.node.split('.')[0]) < 20) die2(`Node 版本太低（当前 ${process.version}），需要 ≥ 20`)

const python = flags.python || process.env.MIFIT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const probe = spawnSync(python, ['-c', 'import sys; print(sys.version.split()[0])'], { encoding: 'utf8' })
if (probe.error || probe.status !== 0) {
  say(`! 找不到可用的 Python（试过：${python}）`)
  say('  云端通道与面板仍然可用，但「拉起服务」会失败；装好 Python 3.9+ 后重跑本脚本，或加 --python <路径>。')
} else {
  plan(`Python ${probe.stdout.trim()}（${python}）`)
}
for (const f of ['mifit_mcp.py', 'mifit_local.py', 'mifit_cloud.py', 'vhd_carve.py', 'ext4_read.py']) {
  const p = path.join(REPO, 'service', f)
  if (!fs.existsSync(p)) die2(`插件自带的服务文件缺失：service/${f}`)
}
plan('自带服务文件齐全（service/ 5 个模块，纯标准库）')

/** ---------- 2. 装插件本体 ---------- */
/** 删除路径：目录链接（含 Windows junction，Node 里同样算 symlink）只摘链接，不碰目标。 */
function removePath(p) {
  let st
  try { st = fs.lstatSync(p) } catch { return }
  if (st.isSymbolicLink()) fs.unlinkSync(p)
  else if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true })
  else fs.unlinkSync(p)
}

function installPlugin() {
  fs.mkdirSync(PLUGINS_DIR, { recursive: true })
  if (flags.copy) {
    if (!flags.dry) {
      removePath(TARGET)
      fs.cpSync(REPO, TARGET, {
        recursive: true,
        filter: (src) => !/[\\/](\.git|node_modules|\.data)([\\/]|$)/.test(src) && !/config\.local\.json$/.test(src),
      })
    }
    plan(`${flags.dry ? '将' : '已'}复制插件到 ${TARGET}`)
  } else {
    if (!flags.dry) {
      removePath(TARGET)
      fs.symlinkSync(REPO, TARGET, process.platform === 'win32' ? 'junction' : 'dir')
    }
    plan(`${flags.dry ? '将' : '已'}链接 ${TARGET} → ${REPO}（改仓库代码即时生效）`)
  }
}

/** ---------- 3. 写 config.local.json ---------- */
function writeConfig() {
  const cfg = {}
  const workspace = flags.workspace || ''
  cfg.home = workspace || REPO
  // 目录必须真的存在：拼错/编码坏掉（中文路径被按 ANSI 读）会让服务把数据写到别处，
  // 表现成「同步成功但表格空」或仓库里冒出一个 athlete/ 目录。
  if (!fs.existsSync(cfg.home)) {
    die2(`--workspace 指向的目录不存在：${cfg.home}\n换一个真实存在的目录，例如 --workspace "${process.cwd()}"`)
  }
  if (workspace) cfg.workspace = workspace
  if (flags.python) cfg.python = flags.python
  if (flags.port) cfg.port = Number(flags.port)
  if (flags.noAutostart) cfg.autostart = '0'
  const file = path.join(flags.copy ? TARGET : REPO, 'config.local.json')
  if (!flags.dry) fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
  plan(`${flags.dry ? '将' : '已'}写 ${file}：${JSON.stringify(cfg)}`)
}

/** ---------- 4. 注册到 profile ---------- */
function profiles() {
  const dir = path.join(DSH_HOME, 'profiles')
  if (!fs.existsSync(dir)) return []
  const names = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'package.json')))
  if (!names.length) return []
  if (flags.profile === 'all') return names
  if (flags.profile) {
    if (!names.includes(flags.profile)) die2(`没有这个 profile：${flags.profile}（有：${names.join(', ')}）`)
    return [flags.profile]
  }
  return [names.includes('desktop') ? 'desktop' : names.includes('web') ? 'web' : names[0]]
}

function linkSpec() {
  return 'link:' + TARGET.replace(/\\/g, '/')
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function register() {
  const list = profiles()
  if (!list.length) {
    say('! 没找到 ~/.dsh/profiles/*/package.json —— 装好 DSH 并跑过一次后再执行本脚本，或手工把下面两行加进 profile：')
    say(`    dependencies["${BUNDLE_KEY}"] = "${linkSpec()}"`)
    say(`    dsh.profile.bundles 追加 "${BUNDLE_KEY}"`)
    return
  }
  for (const name of list) {
    const file = path.join(DSH_HOME, 'profiles', name, 'package.json')
    const json = readJson(file)
    json.dependencies = json.dependencies || {}
    json.dsh = json.dsh || {}
    json.dsh.profile = json.dsh.profile || {}
    json.dsh.profile.bundles = json.dsh.profile.bundles || []
    const before = JSON.stringify(json)
    json.dependencies[BUNDLE_KEY] = linkSpec()
    if (flags.uninstall) {
      delete json.dependencies[BUNDLE_KEY]
      json.dsh.profile.bundles = json.dsh.profile.bundles.filter((b) => b !== BUNDLE_KEY)
    } else if (!json.dsh.profile.bundles.includes(BUNDLE_KEY)) {
      json.dsh.profile.bundles.push(BUNDLE_KEY)
    }
    const changed = JSON.stringify(json) !== before
    if (changed && !flags.dry) fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n', 'utf8')
    plan(`${name}：${flags.uninstall ? '已摘除' : changed ? '已注册' : '已存在（未改动）'}`)
  }
}

/** ---------- 5. 执行 ---------- */
if (flags.uninstall) {
  register()
  if (!flags.dry) removePath(TARGET)
  plan(`已删除 ${TARGET}`)
  say('\n完成。重启 DSH 后胶囊消失。')
  process.exit(0)
}

installPlugin()
writeConfig()
register()

say('')
say('下一步：')
say('  1) 重启 DSH（bundle 在启动时合成）')
say('  2) 打开 设置 → 插件，确认 dsh-plugin-mifit 在列且已启用')
say(`  3) 验证服务：curl http://127.0.0.1:${flags.port || 8788}/health`)
say('  4) 云端数据要先登录：面板「连接 → 登录」，手机号 + 短信码；本机 1 Hz 序列还需要 Androws + 小米运动健康 App（见 docs/INSTALL-ALL.md）')
if (flags.dry) say('\n（--dry-run：只打印计划，没有落盘）')
