// 海拔剖面验收：真数据（服务 /activity）+ 真组件（react-dom/server 渲染），不碰桌面。
// 用法：node test_profile.mjs <client.js 路径> [activity.json]
// 依赖：同 test_toast.mjs（npm i react@18 react-dom@18 jsdom@24，或用 MIFIT_TEST_DEPS）。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2]
const payloadPath = process.argv[3]
const depRoot = process.env.MIFIT_TEST_DEPS || new URL('.', import.meta.url).href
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

const React = require('react')
const ReactDOM = require('react-dom')
const { renderToStaticMarkup } = require('react-dom/server')

// 组件只用到 useState/useRef/useEffect 之外的纯渲染，直接加载模块即可。
const realFetch = globalThis.fetch
const fetchStub = async (input, init) => realFetch(input, init)
w.fetch = fetchStub
globalThis.fetch = fetchStub

let mod = null
w.__ModuleLoader__ = { load: (m) => { mod = m } }
const src = readFileSync(clientPath, 'utf8')
const run = new Function(
  'window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'fetch', 'localStorage', 'navigator', 'requestAnimationFrame', src,
)
run(w, w.document, console, setTimeout, clearTimeout, setInterval, clearInterval, fetchStub, w.localStorage, w.navigator, (f) => setTimeout(f, 16))

const modObj = mod.factory((name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : null))
modObj.apply({ get: () => null, slots: { inject: (n, fn) => fn(), register: (s, c) => s } })

const pure = w.__mifitPure
const comps = w.__mifitComponents
const results = []
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }

check('纯函数入口暴露（kmProfileModel / gradeTone）', !!(pure && pure.kmProfileModel && pure.gradeTone))
check('组件入口暴露（KmProfile）', !!(comps && comps.KmProfile))

// 真数据：优先用传进来的 JSON，否则从本机服务取最近一节课。
// 数据来源优先级：显式传入的 JSON > 本机服务（1.5s 超时）> 仓库内的脱敏样例。
// CI 设 MIFIT_OFFLINE=1 直接用样例，结果就与开发机的服务状态无关。
const offline = process.env.MIFIT_OFFLINE === '1'
let act = null
let dataSrc = ''
if (payloadPath) {
  act = JSON.parse(readFileSync(payloadPath, 'utf8'))
  dataSrc = 'payload ' + payloadPath
} else if (!offline) {
  try {
    const r = await realFetch('http://127.0.0.1:8788/activity?index=-1&detail=1', { signal: AbortSignal.timeout(1500) })
    act = await r.json()
    dataSrc = 'live 127.0.0.1:8788'
  } catch (e) {
    console.log('live service unavailable (' + ((e.cause && e.cause.code) || e.name) + '), fallback to testdata/profile-sample.json')
  }
}
if (!act) {
  act = JSON.parse(readFileSync(new URL('./testdata/profile-sample.json', import.meta.url), 'utf8'))
  dataSrc = 'fixture testdata/profile-sample.json'
}
console.log('数据来源:', dataSrc)
const gps = act && act.gps
check('取到 gps 段', !!(gps && gps.available), gps ? ('points=' + gps.points + ' km=' + gps.gps_km) : 'no gps')
if (!gps || !gps.available) { console.log('FAILED 没有可用于渲染的 gps'); process.exit(2) }

const m = pure.kmProfileModel(gps)
const n = (gps.km_profile || []).length
check('模型 ok', m.ok === true)
check('段数与数据一致', m.n === n, m.n + ' vs ' + n)
check('色带每段一块', m.bars.length === n)
check('轮廓是一条封闭路径', /^M[\d.]+ [\d.]+( L[\d.]+ [\d.]+)+ Z$/.test(m.area), m.area.slice(0, 40) + '…')
check('刻度有起点和终点', m.ticks.length >= 2 && m.ticks[m.ticks.length - 1].km === n)
check('海拔上下界取自数据', m.lo <= m.hi && m.lo >= Math.min(gps.alt_min, gps.alt_max) - 0.01, m.lo + '~' + m.hi)
check('最高/最低坡度有值', m.maxGrade !== null && m.minGrade !== null && m.maxGrade >= m.minGrade,
  m.maxGrade + ' / ' + m.minGrade)
check('坡度配色分档', pure.gradeTone(7) === '#dc2626' && pure.gradeTone(0) === '#22c55e'
  && pure.gradeTone(-8) === '#2563eb' && pure.gradeTone(null) === '#6b7280')
check('空数据给理由不给图', pure.kmProfileModel({}).ok === false && pure.kmProfileModel(null).ok === false)

const html = renderToStaticMarkup(React.createElement(comps.KmProfile, { gps }))
check('渲染出两块 svg', (html.match(/<svg/g) || []).length === 2)
check('坡度 rect 数量等于段数', (html.match(/<rect/g) || []).length === n)
check('每块色带带 title 数值', (html.match(/<title>/g) || []).length >= n)
check('标题报累计爬升/下降', html.includes('累计爬升') && html.includes(String(gps.climb_m)))
check('标注了海拔口径与平滑说明', html.includes('接缝取两侧均值') && html.includes('中位平滑'))
check('aria-label 可读', /aria-label="海拔剖面，\d+ 公里段/.test(html))
check('无 gps 时不渲染', comps.KmProfile({ gps: null }) === null)

const failed = results.filter((r) => !r[1])
console.log('\n' + (failed.length ? 'FAILED ' + failed.map((r) => r[0]).join(' / ') : 'ALL PASS (' + results.length + ')'))
process.exit(failed.length ? 2 : 0)
