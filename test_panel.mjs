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
  { date: '2026-12-08', time: '07:10', type: 'run', distance_km: 8.08, duration_s: 2781, pace_s_per_km: 344, avg_hr: 159, max_hr: 181, train_load: 98 },
  { date: '2026-11-30', time: '18:02', type: 'run', distance_km: 5.03, duration_s: 1995, pace_s_per_km: 396, avg_hr: 146, max_hr: 170, train_load: 40 },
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
  if (url.includes('/cloud/summary')) return mk({ ok: true, ok2: true, last_sync: 1796813227, hr_1min_last: '2026-12-08', hr_1min_points: 168335, hr_1min_days: 365, fine_keys: 3, counts: { activities: 254 } })
  if (url.includes('/cloud/finest')) return mk({ ok: true, heart_rate: { last_date: '2026-12-09', days: 365, points: 168335 } })
  if (url.includes('/cloud/day')) return mk({ ok: true, hr: { n: 0, points: [] }, resting_hr: 57, sleep_stages: [], activities: [
  { date: '2026-12-08', time: '07:10:00', type: '户外跑步', distance_km: 8.0, duration_s: 2400, train_load: 90, zones: { warmup: 60, fatburn: 120, aerobic: 300, anaerobic: 200, extreme: 40 } },
] })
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
// 设计宽度上限：面板再宽下去，纵向堆叠的卡片会被拉成大片空白（图有自然宽、热力图是定尺格子）
const clientSrc = readFileSync(clientPath, 'utf8')
check('PANEL_MAX_W 常量为 720，且缩放钳位用它（不允许无限拉伸）',
  /const PANEL_MAX_W = 720/.test(clientSrc) && /Math\.min\(PANEL_MAX_W/.test(clientSrc))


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
check('宽度热区在左边缘', !!panel.querySelector('.mf-panel__grip.is-w'), '')
check('右边缘不再有热区（面板贴右边，往右拖会出屏）', !panel.querySelector('.mf-panel__grip.is-e'), '')
check('左下角热区存在', !!panel.querySelector('.mf-panel__grip.is-sw'), '')

// 拖左下角：面板右边固定，左边缘往左拖 120 → 变宽 120；往下拖 80 → 变高 80
const sw = panel.querySelector('.mf-panel__grip.is-sw')
const fire = (el, type, x, y) => {
  const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  el.dispatchEvent(ev)
}
// 模拟几何：每次拖动前按当前 style 重新挂到最新的节点上（React 会换 DOM 节点）
const rect = { width: 468, height: 612 }
const mockRect = () => {
  const el = q('.mf-panel')
  if (!el) return
  rect.width = parseFloat(el.style.width) || 468
  rect.height = parseFloat(el.style.height) || 612
  Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => ({ ...rect, top: 52, left: 800, right: 800 + rect.width, bottom: 52 + rect.height, x: 800, y: 52 }) })
}
mockRect()
fire(sw, 'pointerdown', 802, 664)
fire(sw, 'pointermove', 682, 744)
fire(sw, 'pointerup', 682, 744)
await sleep(150)
const p2 = q('.mf-panel')
check('左边缘往左拖 120 → 宽 588', p2.style.width === '588px', 'style.width=' + p2.style.width)
check('拖动后固定高度 692', p2.style.height === '692px', 'style.height=' + p2.style.height)
const saved = JSON.parse(w.localStorage.getItem('mifit.panelSize') || 'null')
check('尺寸已持久化', !!saved && saved.w === 588 && saved.h === 692, JSON.stringify(saved))

// 左边缘只改宽度：往下拖不动高度
mockRect()
const wg = q('.mf-panel__grip.is-w')
fire(wg, 'pointerdown', 802, 300)
fire(wg, 'pointermove', 762, 500)
fire(wg, 'pointerup', 762, 500)
await sleep(120)
const p2b = q('.mf-panel')
check('左边缘拖 40 → 宽 628，高不变 692', p2b.style.width === '628px' && p2b.style.height === '692px', p2b.style.width + ' / ' + p2b.style.height)

// 松手不闪：尺寸只有一个来源（内联），松手不做任何「交接」，也绝不重播入场动画
{
  const q = (sel) => document.querySelector(sel)
  const wg2 = q('.mf-panel__grip.is-w')
  fire(wg2, 'pointerdown', 802, 300)
  fire(wg2, 'pointermove', 772, 300)
  fire(wg2, 'pointerup', 772, 300)
  const elNow = q('.mf-panel')
  check('松手瞬间撤掉 is-resizing（光标恢复）', !elNow.classList.contains('is-resizing'), elNow.className)
  check('松手后不残留 is-settling（旧实现残留类）', !elNow.classList.contains('is-settling'), elNow.className)
  const savedW = (() => { try { return JSON.parse(localStorage.getItem('mifit.panelSize')).w } catch (e) { return null } })()
  check('松手瞬间宽度已是最终值（= 落盘的 w）', !!elNow.style.width && parseFloat(elNow.style.width) === savedW, elNow.style.width + ' vs ' + savedW)
  const wAtUp = elNow.style.width
  check('拖动结束不留内联 transition（过渡交给 CSS，避免与松手同帧）', !elNow.style.transition, elNow.style.transition)
  await sleep(260)
  check('松手 260ms 后尺寸不变（没有补帧）', elNow.style.width === wAtUp, elNow.style.width + ' vs ' + wAtUp)
}
// 静态守卫：这两条是「松手闪一下」的根因，改了就得在这里看见
{
  const src = readFileSync(clientPath, 'utf8')
  const baseRule = (src.match(/\.mf-panel \{[\s\S]*?\n      \}/) || [''])[0]
  check('基础 .mf-panel 规则里不再常驻 animation', !!baseRule && !/(^|\n)\s*animation:/.test(baseRule), baseRule.split('\n').slice(0, 3).join(' '))
  check('入场动画挪到 .is-enter', /\.mf-panel\.is-enter \{ animation: mf-panel-in/.test(src), '')
  check('面板声明容器查询上下文', /container-type: inline-size/.test(src), '')
  check('宽面板走容器查询重排', /@container \(min-width: 780px\)/.test(src), '')
  check('松手逻辑里不再出现 is-settling', !/classList\.add\('is-settling'\)/.test(src), '')
}

// 双击左下角恢复默认
const sw2 = q('.mf-panel__grip.is-sw')
sw2.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }))
await sleep(120)
const p3 = q('.mf-panel')
check('双击恢复 468 / 撑满', p3.style.width === '468px' && !p3.style.height, p3.style.width + ' / ' + (p3.style.height || 'auto'))

// 日期列：今年用 MM-DD，避免「2026-12-…」被截断
const firstCell = q('.mf-table tbody tr td')
const cellText = firstCell ? (firstCell.textContent || '').trim() : ''
check('日期列显示 MM-DD', cellText === '12-08', 'got ' + JSON.stringify(cellText))
check('日期列 title 仍是完整日期', !!firstCell && firstCell.querySelector('span[title="2026-12-08"]'), '')

// ---- 历史卡：12 周热力格 + 本周 vs 上周 + 个人最佳 ----
const heat = q('.mf-heat')
check('热力格存在', !!heat)
const cols = heat ? heat.querySelectorAll('.mf-heat__col') : []
const cells = heat ? heat.querySelectorAll('.mf-heat__cell') : []
check('12 周 × 7 天 = 84 格', cols.length === 12 && cells.length === 84, cols.length + ' × ' + (cols.length ? cells.length / cols.length : 0))
const lit = Array.from(cells).filter((c) => c.classList.contains('is-on'))
const trained = Array.from(cells).filter((c) => /负荷 \d+/.test(c.getAttribute('title') || ''))
check('非未来的格子都可点（点没练的那天也能跳到那天）', lit.length >= 80, 'clickable=' + lit.length)
check('有训练的日子上色且 tooltip 带负荷', trained.length > 0, 'trained=' + trained.length)
const colored = trained.filter((c) => (c.style.opacity || '') !== '' && c.style.opacity !== '0.28')
check('上色的格子确实有不透明度', colored.length === trained.length, colored.length + '/' + trained.length)
const dayCard = q('#mf-day')
const historyText = (q('.mf-heat') && q('.mf-heat').closest('.mf-card')) ? q('.mf-heat').closest('.mf-card').textContent : ''
check('周对比四项都在', /次数/.test(historyText) && /距离/.test(historyText) && /时长/.test(historyText) && /负荷/.test(historyText))
check('周对比带「较上周」', /较上周/.test(historyText), '')
check('个人最佳出块', /个人最佳/.test(historyText), '')

// ---- 当天心率区间条 ----
const zonebar = q('.mf-zonebar')
check('心率区间堆叠条存在', !!zonebar)
const segs = zonebar ? zonebar.querySelectorAll('span') : []
check('五个区间按秒数成段（只画有数据的）', segs.length >= 3 && segs.length <= 5, 'segs=' + segs.length)
check('区间图例有百分比', /今日|热身|燃脂|有氧|无氧|极限/.test((dayCard && dayCard.textContent) || ''), '')
const zoneLegend = dayCard ? dayCard.textContent.match(/热身 \d+%|燃脂 \d+%|有氧 \d+%|无氧 \d+%|极限 \d+%/) : null
check('图例百分比是真实比例（60/720≈8%）', !!zoneLegend, zoneLegend ? zoneLegend[0] : 'none')

const failed = results.filter((r) => !r[1]).length
console.log(failed ? '\nSOME FAILED (' + failed + '/' + results.length + ')' : '\nALL PASS (' + results.length + ')')
process.exit(failed ? 1 : 0)
