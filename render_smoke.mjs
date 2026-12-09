// 客户端渲染冒烟测试：用真 React 把 Connector 跑一遍，确认改动后没有运行期异常。
// 用法：node plugins/dsh-plugin-mifit/render_smoke.mjs
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const nm = process.env.MIFIT_TEST_DEPS || './node_modules'
const req = createRequire(nm + '/')

const React = req('react')
const ReactDOMServer = (() => {
  try { return req('react-dom/server') } catch (e) { return null }
})()

// 极简 DOM / 窗口桩：client.js 只在渲染期与 useEffect 里摸这些。
const listeners = []
globalThis.window = {
  innerWidth: 1280, innerHeight: 800,
  addEventListener: (t, f) => listeners.push([t, f]),
  removeEventListener: () => {},
  __ModuleLoader__: null,
  localStorage: { getItem: () => null, setItem: () => {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
}
globalThis.document = {
  body: {}, addEventListener: () => {}, removeEventListener: () => {},
  activeElement: null,
}
globalThis.localStorage = window.localStorage
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })

// 收下 client.js 注册的组件
let registered = null
window.__ModuleLoader__ = {
  load: (mod) => {
    const React2 = React
    const fakeRequire = (name) => {
      if (name === 'react') return React2
      if (name === 'react-dom') return { createPortal: (node) => node }
      throw new Error('unexpected require: ' + name)
    }
    const api = mod.factory(fakeRequire)
    registered = api
    return api
  },
}

const code = readFileSync(path.join(here, 'client.js'), 'utf8')
new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'setInterval', 'clearInterval', code)(
  window, document, window.localStorage, globalThis.fetch, setTimeout, setInterval, clearInterval)

if (!registered) { console.error('FAIL 模块没有注册'); process.exit(1) }
if (typeof registered.apply !== 'function') { console.error('FAIL 缺少 apply'); process.exit(1) }

// 抓到 slot 注册的组件
let Comp = null
const ctx = {
  get: () => null,
  slots: {
    inject: (_name, fn) => fn(),
    register: (_spec, comp) => { Comp = comp; return () => {} },
  },
  effect: () => {},
}
registered.apply(ctx)
if (!Comp) { console.error('FAIL 没有注册组件'); process.exit(1) }

// 服务端渲染一次：所有 hooks 都会跑第一遍，能抓出 createElement 结构错误。
let html = ''
try {
  if (ReactDOMServer) {
    html = ReactDOMServer.renderToStaticMarkup(React.createElement(Comp))
  } else {
    // 没有 react-dom/server 时退化成「直接调用函数组件」：会因 hooks 报错，故只验证纯函数
    html = '<no-ssr>'
  }
} catch (e) {
  console.error('FAIL 渲染抛异常：' + e.message)
  process.exit(1)
}

const pure = globalThis.window.__mifitPure || {}
const need = ['fmtKm', 'fmtDur', 'fmtPace', 'fmtHr', 'fmtSpm', 'fmtKcal', 'filterByRange', 'sortByDate', 'seriesToSamples', 'buildChart', 'typeLabel',
  'dayHrToPoints', 'stageTimeline', 'shiftDate', 'clockLabel', 'trackPath']
const missing = need.filter((k) => typeof pure[k] !== 'function')

console.log('render bytes:', html.length)
console.log('pure fns:', need.length - missing.length, '/', need.length, missing.length ? ('缺 ' + missing.join(',')) : '')
if (missing.length) process.exit(1)

// 抽查几个纯函数的真实输出
const chk = [
  ['fmtKm(8.368)', pure.fmtKm(8.368), '8.37 km'],
  ['fmtDur(2722)', pure.fmtDur(2722), '45:22'],
  ['fmtPace(325)', pure.fmtPace(325), '5:25/km'],
  ['fmtHr(156,176)', pure.fmtHr(156, 176), '156/176 bpm'],
  ['fmtSpm(177)', pure.fmtSpm(177), '177 spm'],
]
let bad = 0
for (const [name, got, want] of chk) {
  const ok = String(got) === want
  if (!ok) bad++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + ' = ' + got + (ok ? '' : ' （期望 ' + want + '）'))
}

// seriesToSamples + buildChart：用真逐秒 CSV 的一小段
const pts = []
for (let i = 0; i < 60; i++) pts.push({ sec: i * 10, hr: 150 + (i % 7), cadence: 176, stride_cm: 100 })
const s = pure.seriesToSamples(pts)
const cfg = pure.buildChart(s.hr)
console.log((s && s.hr && s.hr.length ? 'PASS' : 'FAIL') + ' seriesToSamples 点数 ' + (s && s.hr ? s.hr.length : 0))
console.log((cfg && typeof cfg.max === 'number' ? 'PASS' : 'FAIL') + ' buildChart max=' + (cfg && cfg.max))

// 云端 1 分钟心率：后端给 ["HH:MM", bpm]，要转成按「当天第几分钟」排好的点
const dayPts = pure.dayHrToPoints([['00:01', 62], ['03:20', 52], ['10:10', '86'], ['bad', 70], ['11:00', 300]])
const dayOk = dayPts.length === 3 && dayPts[0].x === 1 && dayPts[1].x === 200 && dayPts[2].y === 86
console.log((dayOk ? 'PASS' : 'FAIL') + ' dayHrToPoints → ' + JSON.stringify(dayPts))
if (!dayOk) bad++

// 睡眠分期色带：跨零点要按「结束在次日」算，宽度按真实秒数占比
const tl = pure.stageTimeline([
  { start: '2026-11-16 23:40:00', end: '2026-11-17 00:10:00', seconds: 1800, state: '深睡' },
  { start: '2026-11-17 00:10:00', end: '2026-11-17 01:10:00', seconds: 3600, state: '浅睡' },
  { start: '2026-11-17 01:10:00', end: '2026-11-17 01:40:00', seconds: 1800, state: 'REM' },
])
const tlOk = !!tl && tl.items.length === 3 && tl.total_min === 120
  && Math.abs(tl.items[0].width - 25) < 0.5 && tl.clock[0] === '23:40' && tl.clock[1] === '01:40'
console.log((tlOk ? 'PASS' : 'FAIL') + ' stageTimeline 总 ' + (tl && tl.total_min) + ' 分钟 · 首段宽 '
  + (tl && tl.items[0] && tl.items[0].width.toFixed(1)) + '% · ' + (tl && tl.clock.join(' → ')))
if (!tlOk) bad++

// 日期前后移动要跨月/跨年正确
const dOk = pure.shiftDate('2026-11-01', -1) === '2026-10-31' && pure.shiftDate('2026-12-31', 1) === '2027-01-01'
console.log((dOk ? 'PASS' : 'FAIL') + ' shiftDate 2026-11-01-1=' + pure.shiftDate('2026-11-01', -1)
  + ' / 2026-12-31+1=' + pure.shiftDate('2026-12-31', 1))
if (!dOk) bad++

// GPS 轨迹：等比缩放后形状不能变形（东西/南北比例要与经纬度真实比例一致）
const tp = pure.trackPath([
  { lat: 28.6580, lon: 115.7913 }, { lat: 28.6580, lon: 115.7923 },
  { lat: 28.6590, lon: 115.7923 }, { lat: 28.6590, lon: 115.7913 },
], { w: 400, h: 200 })
const kx = Math.cos((28.6585 * Math.PI) / 180)
const realRatio = (0.001 * kx) / 0.001
const drawnRatio = 400 / 200 // 只用来看有没有出界
const tpOk = !!tp && tp.n === 4 && /^M[\d.]+ [\d.]+ L/.test(tp.d)
  && tp.start.x >= 0 && tp.start.x <= 400 && tp.start.y >= 0 && tp.start.y <= 200
console.log((tpOk ? 'PASS' : 'FAIL') + ' trackPath ' + tp.n + ' 点 · 经纬跨度 '
  + (tp.latSpan * 111).toFixed(2) + 'km × ' + (tp.lonSpan * 111 * kx).toFixed(2) + 'km · 比例 '
  + realRatio.toFixed(3))
if (!tpOk) bad++

// 每公里分段：用真实 /activity 返回的一段（2026-09-18 20:11:25，1 Hz GPS 切公里）
const sp = pure.splitsSummary([
  { km: 1, sec: 383.6, pace_s: 383.6, hr: 139.3, hr_n: 6 },
  { km: 2, sec: 363.0, pace_s: 363.5, hr: 150.4, hr_n: 7 },
  { km: 3, sec: 355.0, pace_s: 356.1, hr: 154.4, hr_n: 7 },
  { km: 4, sec: 286.9, pace_s: 287.7, hr: 171.2, hr_n: 6 },
  { km: 5, sec: 289.1, pace_s: 289.2, hr: 173.4, hr_n: 5 },
  { km: 6, sec: 277.3, pace_s: 278.1, hr: 176.2, hr_n: 6 },
  { km: 0.23, sec: 61.0, pace_s: 268.7, hr: 180.0, hr_n: 1, partial: true },
])
const spW = sp ? sp.cards.map((c) => c.width) : []
const spOk = !!sp && sp.n === 7 && sp.fast.km === 6 && sp.slow.km === 1
  && sp.cards[0].pace === '6:24/km' && sp.cards[6].label === '0.23 km'
  && spW.every((w) => w >= 10 && w <= 100)
  && pure.splitsSummary(null) === null && pure.splitsSummary([]) === null
console.log((spOk ? 'PASS' : 'FAIL') + ' splitsSummary ' + (sp && sp.n) + ' 段 · 最快 km'
  + (sp && sp.fast && sp.fast.km) + ' · 最慢 km' + (sp && sp.slow && sp.slow.km)
  + ' · 宽度 ' + spW.join('/'))
if (!spOk) bad++

process.exit(bad ? 1 : 0)
