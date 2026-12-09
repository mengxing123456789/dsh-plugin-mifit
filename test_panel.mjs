// 面板验收：结构 + 拖拽缩放 + 日期列宽度。
// 用法：node test_panel.mjs <client.js 路径>
// MIFIT_TEST_DEPS 指向装好 react@18 react-dom@18 jsdom@24 的 node_modules 目录。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2] || './client.js'
const depRoot = process.env.MIFIT_TEST_DEPS
  ? process.env.MIFIT_TEST_DEPS.replace(/[\\/]+$/, '') + '/'
  : new URL('.', import.meta.url).href
const require = createRequire(depRoot)
const { JSDOM } = require('jsdom')
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:58740/', pretendToBeVisual: true,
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

const mk = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) })
const ROWS = [
  { date: '2026-12-08', time: '07:10', type: 'run', distance_km: 8.08, duration_s: 2781, pace_s_per_km: 344, avg_hr: 159, max_hr: 181 },
  { date: '2026-11-30', time: '18:02', type: 'run', distance_km: 5.03, duration_s: 1995, pace_s_per_km: 396, avg_hr: 146, max_hr: 170 },
]
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : String(input && input.url)
  if (url.includes('/api/mifit/scope')) {
    return mk({ ok: true, sameWorkspace: true, sessionActive: true, heuristicActive: true, workspacePath: 'C:\\demo\\mifit-workspace', workspace: 'C:\\demo\\mifit-workspace', home: 'C:\\demo\\mifit-workspace', version: '1.6.3', script: 'x' })
  }
  if (url.includes('/api/mifit/')) return mk({ ok: false, error: 'stub' }, 404)
  if (url.includes('/activities')) return mk({ ok: true, rows: ROWS, items: ROWS, total: ROWS.length, source: 'cloud' })
  if (url.includes('/cloud/latest')) return mk({ ok: true, items: ROWS, total: ROWS.length })
  if (url.includes('/cloud/status')) return mk({ ok: true, logged_in: true, user_id: 1 })
  if (url.includes('/cloud/summary')) return mk({ ok: true, ok2: true, last_sync: 1796813227, fine_keys: 3, counts: { activities: 254 } })
  if (url.includes('/cloud/finest')) return mk({ ok: true, heart_rate: { last_date: '2026-12-09', days: 365, points: 168335 } })
  if (url.includes('/cloud/day')) return mk({ ok: true, hr: { n: 0, points: [] }, resting_hr: 57, sleep_stages: [], activities: [] })
  if (url.includes('/series')) return mk({ ok: true, points: [] })
  if (url.includes('api.github.com')) return mk({ message: 'stub' }, 403)
  if (url.includes('raw.githubusercontent.com')) return mk({ version: '0.0.0' })
  return mk({ ok: true })
}

// 装载 client.js（与 test_toast.mjs 同一套 loader 约定）
const ReactDOM = require('react-dom')
w.fetch = globalThis.fetch
let mod = null
w.__ModuleLoader__ = { load: (m) => { mod = m } }
const src = readFileSync(clientPath, 'utf8')
const run = new Function(
  'window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'fetch', 'localStorage', 'navigator', 'requestAnimationFrame', src,
)
run(w, w.document, console, setTimeout, clearTimeout, setInterval, clearInterval, globalThis.fetch, w.localStorage, w.navigator, (f) => setTimeout(f, 16))
const req = (name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : null)
const modObj = mod.factory(req)
let Connector = null
modObj.apply({
  get: () => null,
  slots: { inject: (name, fn) => fn(), register: (spec, comp) => { Connector = comp; return spec } },
  effect: () => {},
})
if (!Connector) { console.log('FAIL 组件没注册'); process.exit(1) }

const container = w.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
root.render(React.createElement(Connector))
await sleep(900)

const q = (sel) => w.document.querySelector(sel)
const results = []
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }

const chip = q('button[aria-controls="mifit-menu"]')
check('胶囊渲染', !!chip)
if (!chip) { console.log(container.innerHTML.slice(0, 500)); process.exit(1) }

// 打开面板：胶囊 →「详情」
chip.click()
await sleep(120)
const openItem = Array.from(w.document.querySelectorAll('#mifit-menu button')).find((el) => (el.textContent || '').includes('详情'))
check('菜单里有「详情」', !!openItem)
if (openItem) openItem.click()
await sleep(600)

const panel = q('.mf-panel')
check('面板已打开', !!panel)
if (!panel) { console.log(container.innerHTML.slice(0, 800)); process.exit(1) }

check('默认宽 468', panel.style.width === '468px', 'style.width=' + panel.style.width)
check('默认高度不固定（撑满）', !panel.style.height, 'style.height=' + panel.style.height)
const grips = panel.querySelectorAll('.mf-panel__grip')
check('三个缩放热区', grips.length === 3, 'got ' + grips.length)
check('右下角热区存在', !!panel.querySelector('.mf-panel__grip.is-se'))

// 拖右下角：宽 +120、高 +80
const se = panel.querySelector('.mf-panel__grip.is-se')
const fire = (el, type, x, y) => {
  const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  el.dispatchEvent(ev)
}
const rect = { width: 468, height: 612 }
Object.defineProperty(panel, 'getBoundingClientRect', { configurable: true, value: () => ({ ...rect, top: 52, left: 800, right: 800 + rect.width, bottom: 52 + rect.height, x: 800, y: 52 }) })
fire(se, 'pointerdown', 1268, 664)
fire(se, 'pointermove', 1388, 744)
fire(se, 'pointerup', 1388, 744)
await sleep(150)
const p2 = q('.mf-panel')
check('拖动后变宽到 588', p2.style.width === '588px', 'style.width=' + p2.style.width)
check('拖动后固定高度', /^\d+px$/.test(p2.style.height), 'style.height=' + p2.style.height)
const saved = JSON.parse(w.localStorage.getItem('mifit.panelSize') || 'null')
check('尺寸已持久化', !!saved && saved.w === 588, JSON.stringify(saved))

// 双击右下角恢复默认
const se2 = q('.mf-panel__grip.is-se')
se2.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }))
await sleep(120)
const p3 = q('.mf-panel')
check('双击恢复 468 / 撑满', p3.style.width === '468px' && !p3.style.height, p3.style.width + ' / ' + (p3.style.height || 'auto'))

// 日期列：今年用 MM-DD，避免「2026-12-…」被截断
const firstCell = q('.mf-table tbody tr td')
const cellText = firstCell ? (firstCell.textContent || '').trim() : ''
check('日期列显示 MM-DD', cellText === '12-08', 'got ' + JSON.stringify(cellText))
check('日期列 title 仍是完整日期', !!firstCell && firstCell.querySelector('span[title="2026-12-08"]'), '')

const failed = results.filter((r) => !r[1]).length
console.log(failed ? '\nSOME FAILED (' + failed + '/' + results.length + ')' : '\nALL PASS (' + results.length + ')')
process.exit(failed ? 1 : 0)
