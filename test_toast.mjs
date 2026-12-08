// 提示条 / 胶囊 / 同步失败路径验收：真 React + 真 DOM（jsdom），跑真组件、真点击、真计时。
// 用法：node test_toast.mjs <client.js 路径>
// MIFIT_TEST_DEPS 指向装好 react@18 react-dom@18 jsdom@24 的 node_modules 目录（file:// URL）
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2]
const depRoot = process.env.MIFIT_TEST_DEPS
  ? process.env.MIFIT_TEST_DEPS.replace(/[\\/]+$/, '') + '/'
  : new URL('.', import.meta.url).href
const require = createRequire(depRoot)
const { JSDOM } = require('jsdom')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:58740/',
  pretendToBeVisual: true,
})
const w = dom.window
globalThis.window = w
globalThis.document = w.document
Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true })
globalThis.HTMLElement = w.HTMLElement
globalThis.Node = w.Node
globalThis.Event = w.Event
globalThis.MouseEvent = w.MouseEvent
globalThis.KeyboardEvent = w.KeyboardEvent
Object.defineProperty(globalThis, 'localStorage', { value: w.localStorage, configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = false
w.IS_REACT_ACT_ENVIRONMENT = false

const realFetch = globalThis.fetch
const mk = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) })

// 场景开关：success（默认）/ slow401（第一次 401，续票后成功）/ hardfail（401 且续票也失败）
let mode = 'success'
let syncCalls = 0
let refreshCalls = 0
const STEP401 = [
  { step: 'sport', rc: 1, tail: ['[session] userId=1234567890'], err: ['urllib.error.HTTPError: HTTP Error 401: Unauthorized'] },
  { step: 'daily', rc: 2, tail: ['[pull] 增量：本地已有 3144 条'], err: ['[err] 日汇总失败：HTTP Error 401: Unauthorized'] },
  { step: 'raw', rc: 2, tail: ['[done] 汇总 → cloud\\_health.md'], err: ['[err] 所有 key 都拉取失败（token 过期或网络不可用）'] },
]
const OKSTEPS = [{ step: 'sport', rc: 0 }, { step: 'daily', rc: 0 }, { step: 'raw', rc: 0 }]

const fetchStub = async (input, init) => {
  const url = typeof input === 'string' ? input : String(input && input.url)
  if (url.startsWith('/api/mifit/scope')) {
    const ws = process.env.MIFIT_WORKSPACE || 'C:\\demo\\mifit-workspace'
    return mk({ ok: true, sameWorkspace: true, workspacePath: ws, home: ws, sessionActive: true, heuristicActive: true, session: 'test' })
  }
  // 更新检查与本用例无关：给个固定「宿主没有这个接口」，免得走真实网络。
  if (url.includes('/api/mifit/update')) return mk({ ok: false, error: '没有这个接口: /api/mifit/update' }, 404)
  if (url.startsWith('https://api.github.com/')) return mk({ message: 'stubbed' }, 403)
  if (url.startsWith('https://raw.githubusercontent.com/')) return mk({ version: '0.0.0' })
  if (url.includes('/cloud/refresh')) {
    refreshCalls += 1
    if (mode === 'hardfail') return mk({ ok: false, message: 'passToken 也过期了，需要重新登录' })
    return mk({ ok: true, message: '免扫码续票成功（serviceToken 已更新）' })
  }
  if (url.includes('/cloud/sync')) {
    syncCalls += 1
    if (mode === 'slow401' && syncCalls === 1) {
      await sleep(1200)
      return mk({ ok: false, message: '同步部分失败：sport, daily, raw', hint: '看 steps 里的 err', steps: STEP401 })
    }
    if (mode === 'hardfail') {
      await sleep(300)
      return mk({ ok: false, message: '同步部分失败：sport, daily, raw', hint: '看 steps 里的 err', steps: STEP401 })
    }
    if (mode === 'slow401') {
      await sleep(600)
      return mk({ ok: true, activities: 251, sleep_nights: 295, refresh: { ok: true, message: '免扫码续票成功（serviceToken 已更新）' }, steps: OKSTEPS })
    }
    return mk({ ok: true, activities: 251, sleep_nights: 295, steps: OKSTEPS })
  }
  return realFetch(url, init)
}
w.fetch = fetchStub
globalThis.fetch = fetchStub

const React = require('react')
const ReactDOM = require('react-dom')
const ReactDOMClient = require('react-dom/client')

let mod = null
w.__ModuleLoader__ = { load: (m) => { mod = m } }
const src = readFileSync(clientPath, 'utf8')
const run = new Function(
  'window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'fetch', 'localStorage', 'navigator', 'requestAnimationFrame', src,
)
run(w, w.document, console, setTimeout, clearTimeout, setInterval, clearInterval, fetchStub, w.localStorage, w.navigator, (f) => setTimeout(f, 16))

const req = (name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : null)
const modObj = mod.factory(req)
let Connector = null
modObj.apply({
  get: () => null,
  slots: { inject: (name, fn) => fn(), register: (spec, comp) => { Connector = comp; return spec } },
})
if (!Connector) { console.log('FAIL 组件没注册'); process.exit(1) }

const container = w.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
root.render(React.createElement(Connector))
await sleep(1200)

const q = (sel) => w.document.querySelector(sel)
const byText = (sel, text) => Array.from(w.document.querySelectorAll(sel)).find((el) => (el.textContent || '').includes(text))
const toastEl = () => w.document.querySelector('[data-mifit-toast="1"]')
const toastText = () => (toastEl() ? toastEl().textContent : '')
const chipEl = () => w.document.querySelector('button[aria-controls="mifit-menu"]')
const chipText = () => { const c = chipEl(); return c ? c.textContent : '' }
const results = []
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }

const chip = chipEl()
check('胶囊渲染', !!chip)
if (!chip) { console.log('渲染树：' + container.innerHTML.slice(0, 400)); process.exit(1) }

// 把胶囊几何钉成「视口 1280x800 里，胶囊占 (600,700)-(980,740)」，
// 提示条应落在 bottom = 800-700+6 = 106、right = 1280-980 = 300。
const CHIP_RECT = { top: 700, bottom: 740, left: 600, right: 980, width: 380, height: 40, x: 600, y: 700 }
const settleGeometry = async () => {
  const c = chipEl()
  if (c) Object.defineProperty(c, 'getBoundingClientRect', { configurable: true, value: () => CHIP_RECT })
  for (const [k, v] of [['innerHeight', 800], ['innerWidth', 1280]]) {
    Object.defineProperty(w, k, { configurable: true, value: v })
  }
  w.dispatchEvent(new w.Event('resize'))
  await sleep(80)
  const el = toastEl()
  return el ? { bottom: parseFloat(el.style.bottom), right: parseFloat(el.style.right) } : null
}

const clickCloudSync = async (expect = '云端同步完成') => {
  chipEl().click()
  await sleep(120)
  const item = byText('#mifit-menu button', '云端全量')
  if (!item) throw new Error('找不到「云端全量」菜单项：' + (q('#mifit-menu') ? q('#mifit-menu').textContent : '无菜单'))
  item.click()
  for (let i = 0; i < 300; i += 1) {
    if (toastText().includes(expect)) return Date.now()
    await sleep(100)
  }
  throw new Error('等不到「' + expect + '」：' + toastText())
}

// 1) 完成提示：3 秒自动消失
const t1 = await clickCloudSync()
check('完成后出现提示', toastText().includes('云端同步完成'), JSON.stringify(toastText()))
const geo = await settleGeometry()
check('提示贴胶囊正上方（不跑到屏幕顶上）', !!geo && geo.bottom === 106 && geo.right === 300, JSON.stringify(geo))
await sleep(1600)
check('1.6 秒时还在', !!toastEl())
const rest = 3600 - (Date.now() - t1)
await sleep(Math.max(0, rest))
check('3.6 秒时已消失', !toastEl())

// 2) 点一下固定：超过 3 秒仍在，点别处才消失
await clickCloudSync()
await sleep(300)
const t2 = toastEl()
check('点之前有提示', !!t2)
t2.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }))
t2.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
await sleep(150)
check('点击后固定（出现关闭按钮）', !!w.document.querySelector('.mf-toast__close'), JSON.stringify(toastText()))
await sleep(4200)
check('固定后 4.5 秒仍在', !!toastEl())
w.document.body.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }))
await sleep(120)
check('点别处后消失', !toastEl())

// 3) Esc 关闭固定态
await clickCloudSync()
const t3 = toastEl()
if (t3) { t3.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await sleep(100) }
w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
await sleep(120)
check('Esc 关闭固定态', !toastEl())

// 4) 打开面板时提示让位
await clickCloudSync()
chipEl().click()
await sleep(150)
const detail = byText('#mifit-menu button', '详情')
if (detail) { detail.click(); await sleep(200) }
check('面板打开时提示不压在面板上', !toastEl() || !q('[role="dialog"]'))
// 后面几条从「什么都没开」开始：Esc 先收菜单、再收面板
for (let i = 0; i < 5 && q('[role="dialog"]'); i += 1) {
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(150)
}
check('面板已收起（后面几条的前提）', !q('[role="dialog"]'))


// 5) 同步进行中：进度只在提示条上，胶囊不再重复刷一遍（用户 2026-12-06 提的「两个显示」）
mode = 'slow401'; syncCalls = 0; refreshCalls = 0
const busyP = clickCloudSync('云端同步完成')
await sleep(400)
const busyToast = toastText()
const busyChip = chipText()
check('忙时提示条报进度', /云端全量同步/.test(busyToast) && /已用/.test(busyToast), JSON.stringify(busyToast))
check('忙时胶囊不再重复标签和秒数', !/云端全量/.test(busyChip), JSON.stringify(busyChip))
check('忙时胶囊状态点亮起（不重复文案）', (() => {
  const el = document.querySelector('.mf-chip[aria-busy="true"] .mf-chip__dot[data-state="busy"]')
  const legacy = document.querySelector('.mifit-spin')
  return !!el || !!legacy || /◌/.test(busyChip)
})(), JSON.stringify(busyChip))
await busyP
check('401 后自动续票并重跑同步', refreshCalls === 1 && syncCalls === 2, 'refresh=' + refreshCalls + ' sync=' + syncCalls)
check('成功提示写明 token 已自动续期', toastText().includes('（token 已自动续期）'), JSON.stringify(toastText()))
await sleep(3800)

// 6) 续票也失败：必须报真原因，不能再显示「未知」
mode = 'hardfail'; syncCalls = 0; refreshCalls = 0
await clickCloudSync('云端同步失败')
const failToast = toastText()
const failT0 = Date.now()
check('失败提示不含「未知」', !/未知/.test(failToast), JSON.stringify(failToast))
check('失败提示带服务端 message', /同步部分失败/.test(failToast), JSON.stringify(failToast))
check('失败提示带 stderr 原文线索', /401|Unauthorized/.test(failToast), JSON.stringify(failToast))
check('续票失败时不再重跑同步', syncCalls === 1 && refreshCalls === 1, 'refresh=' + refreshCalls + ' sync=' + syncCalls)
check('失败提示也在 3 秒后消失', (await (async () => { await sleep(Math.max(0, 3800 - (Date.now() - failT0))); return !toastEl() })()))

const failed = results.filter((r) => !r[1])
console.log('\n' + (failed.length ? 'FAILED ' + failed.map((r) => r[0]).join(' / ') : 'ALL PASS (' + results.length + ')'))
process.exit(failed.length ? 2 : 0)
