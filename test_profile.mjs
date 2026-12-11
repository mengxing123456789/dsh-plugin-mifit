// 海拔剖面验收：真数据（服务 /activity）+ 真组件（react-dom/server 渲染），不碰桌面。
// 用法：node test_profile.mjs <client.js 路径> [activity.json]
// 依赖：同 test_toast.mjs（npm i react@18 react-dom@18 jsdom@24，或用 MIFIT_TEST_DEPS）。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2]
const payloadPath = process.argv[3]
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
    // 最新一节课不一定带 GPS（官方导出包停更后，新记录没有轨迹段）。
    // 往前翻最多 12 节，取最近一节有 gps.available 的；都没有就用最新那节（会走 fixture 分支失败提醒）。
    for (let back = 1; back <= 12; back += 1) {
      const r = await realFetch('http://127.0.0.1:8788/activity?index=-' + back + '&detail=1', { signal: AbortSignal.timeout(1500) })
      const one = await r.json()
      if (one && one.gps && one.gps.available) { act = one; break }
      if (back === 1) act = one
    }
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

// 等效平地配速：上坡更费、-6% 附近最省、下坡过陡反而更费（Minetti 曲线）
const gapUp = pure.gapModel({ km_profile: [{ km: 1, sec: 360, grade_pct: 10, net_m: 100 }] })
const gapDown = pure.gapModel({ km_profile: [{ km: 1, sec: 360, grade_pct: -6, net_m: -60 }] })
const gapSteepDown = pure.gapModel({ km_profile: [{ km: 1, sec: 360, grade_pct: -20, net_m: -200 }] })
const gapTooSteep = pure.gapModel({ km_profile: [{ km: 1, sec: 360, grade_pct: -30, net_m: -300 }] })
check('gapModel 入口暴露', typeof pure.gapModel === 'function')
check('上坡 10%：等效系数 > 1，GAP 快于实际', gapUp.ok && gapUp.factor > 1.5 && gapUp.gapSec < 360,
  gapUp.ok ? gapUp.factor.toFixed(3) + ' → ' + Math.round(gapUp.gapSec) : 'no')
check('-6% 下坡：系数 < 1（比平路省）', gapDown.ok && gapDown.factor < 1, gapDown.ok ? gapDown.factor.toFixed(3) : 'no')
check('Minetti 曲线的谷底在 −20% 附近', gapSteepDown.ok && gapDown.ok && gapSteepDown.factor < gapDown.factor,
  gapSteepDown.ok && gapDown.ok ? gapSteepDown.factor.toFixed(3) + ' vs ' + gapDown.factor.toFixed(3) : 'no')
check('再陡到 −30% 反而变费（要刹车）', gapTooSteep.ok && gapSteepDown.ok && gapTooSteep.factor > gapSteepDown.factor,
  gapTooSteep.ok && gapSteepDown.ok ? gapTooSteep.factor.toFixed(3) + ' vs ' + gapSteepDown.factor.toFixed(3) : 'no')
check('平路：系数 = 1、GAP = 实际', (() => { const g = pure.gapModel({ km_profile: [{ km: 1, sec: 300, grade_pct: 0 }] }); return g.ok && Math.abs(g.factor - 1) < 1e-9 && Math.round(g.gapSec) === 300 })())
check('无段时不编数', pure.gapModel({}).ok === false && pure.gapModel(null).ok === false)

const gapReal = pure.gapModel(gps)
check('真数据算出 GAP 且与实际配速同量级', gapReal.ok && gapReal.gapSec > 120 && gapReal.gapSec < 900,
  gapReal.ok ? ('GAP ' + Math.round(gapReal.gapSec) + 's/km · 实际 ' + Math.round(gapReal.realSec) + 's/km · ×' + gapReal.factor.toFixed(3)) : 'no')

const html = renderToStaticMarkup(React.createElement(comps.KmProfile, { gps }))
check('渲染出两块 svg', (html.match(/<svg/g) || []).length === 2)
check('坡度 rect 数量等于段数', (html.match(/<rect/g) || []).length === n)
check('每块色带带 title 数值', (html.match(/<title>/g) || []).length >= n)
check('标题报累计爬升/下降', html.includes('累计爬升') && html.includes(String(gps.climb_m)))
check('标注了海拔口径与平滑说明', html.includes('接缝取两侧均值') && html.includes('中位平滑'))
check('aria-label 可读', /aria-label="海拔剖面，\d+ 公里段/.test(html))
check('无 gps 时不渲染', comps.KmProfile({ gps: null }) === null)

// 有起伏的合成课次：标题里要出现「等效平地配速」，平路则不该出现（避免刷一条无信息的行）
const hilly = {
  available: true, climb_m: 320, drop_m: 150, alt_max: 210, alt_min: 60,
  km_profile: [
    { km: 1, sec: 330, ele_start: 60, ele_end: 110, net_m: 50, grade_pct: 5.0 },
    { km: 2, sec: 360, ele_start: 110, ele_end: 180, net_m: 70, grade_pct: 7.0 },
    { km: 3, sec: 390, ele_start: 180, ele_end: 210, net_m: 30, grade_pct: 3.0 },
    { km: 4, sec: 300, ele_start: 210, ele_end: 160, net_m: -50, grade_pct: -5.0 },
    { km: 5, sec: 290, ele_start: 160, ele_end: 120, net_m: -40, grade_pct: -4.0 },
  ],
}
const hillyHtml = renderToStaticMarkup(React.createElement(comps.KmProfile, { gps: hilly }))
check('有起伏时渲染出等效平地配速', /等效平地配速 \d+:\d\d\/km（实际 \d+:\d\d\/km，地形折算 ×1\.\d{3}）/.test(hillyHtml),
  (hillyHtml.match(/等效平地配速[^<]*/) || ['(none)'])[0])
const flatHtml = renderToStaticMarkup(React.createElement(comps.KmProfile, {
  gps: { available: true, climb_m: 3, drop_m: 3, alt_max: 40, alt_min: 38,
    km_profile: [{ km: 1, sec: 300, ele_start: 38, ele_end: 40, net_m: 2, grade_pct: 0.2 },
      { km: 2, sec: 310, ele_start: 40, ele_end: 38, net_m: -2, grade_pct: -0.2 }] },
}))
check('平路不刷等效配速（GAP≈实际）', !flatHtml.includes('等效平地配速'))

/* ---- 效率因子卡（训练卡里那一段，抽成组件后可单独渲染验收）---- */
check('组件入口暴露 EfCard', !!(comps && comps.EfCard))
const efFixture = {
  ok: true,
  weeks: [
    { week: '2026-11-30', ef: 1.2, n: 3, pct: 0 },
    { week: '2026-12-07', ef: 1.25, n: 4, pct: 1 },
  ],
  now: { week: '2026-12-07', ef: 1.25, n: 4 },
  ref: { week: '2026-11-30', ef: 1.2, n: 3 },
  deltaPct: 4.2, min: 1.2, max: 1.25, n: 7,
}
const efHtml = renderToStaticMarkup(React.createElement(comps.EfCard, { eff: efFixture }))
check('EF 卡渲染数值、涨跌与样本量', efHtml.includes('效率因子 EF') && efHtml.includes('1.25')
  && efHtml.includes('+4.2%') && efHtml.includes('样本 7 次'))
check('EF 卡样本不足时返回 null', comps.EfCard({ eff: { ok: false } }) === null)

/* ---- 体能与疲劳（Strava Fitness & Freshness 口径：CTL 42 天 / ATL 7 天）---- */
const fitActs = []
for (let i = 0; i < 84; i++) {
  const d = new Date(Date.parse('2026-12-09T00:00:00Z') - i * 86400000).toISOString().slice(0, 10)
  if (i % 7 !== 6) fitActs.push({ date: d, distance_km: 6, duration_s: 2100, train_load: 40 })
}
const trFit = pure.trainingModel(fitActs, { today: '2026-12-09' })
check('训练模型带出体能/疲劳序列（窗口=有记录以来，28–84 天）',
  !!(trFit.fit && trFit.fit.ctl.length === trFit.fit.span && trFit.fit.atl.length === trFit.fit.span
    && trFit.fit.span >= 28 && trFit.fit.span <= 84),
  trFit.fit ? trFit.fit.ctl.length + '/' + trFit.fit.atl.length + ' span=' + trFit.fit.span : 'no fit')
check('稳态下疲劳高于体能（ATL 7 天收敛更快）', trFit.fit.atlNow > trFit.fit.ctlNow,
  trFit.fit.ctlNow.toFixed(1) + ' vs ' + trFit.fit.atlNow.toFixed(1))
check('两条曲线都朝日均负荷 40 收敛', trFit.fit.ctlNow > 20 && trFit.fit.ctlNow < 40
  && trFit.fit.atlNow > 25 && trFit.fit.atlNow <= 41, trFit.fit.ctlNow.toFixed(1) + ' / ' + trFit.fit.atlNow.toFixed(1))
check('状态 = 体能 − 疲劳', Math.abs(trFit.fit.form - (trFit.fit.ctlNow - trFit.fit.atlNow)) < 1e-9,
  trFit.fit.form.toFixed(1))
check('体能曲线是缓升的（不是一条直线）',
  trFit.fit.ctl[0] < trFit.fit.ctl[trFit.fit.ctl.length - 1] - 1,
  trFit.fit.ctl[0].toFixed(1) + ' → ' + trFit.fit.ctl[trFit.fit.ctl.length - 1].toFixed(1))
const fitHtml = renderToStaticMarkup(pure.dualTrend(trFit.fit.ctl, trFit.fit.atl, { aria: 'x' }))
check('双曲线渲染出两条 polyline', (fitHtml.match(/<polyline/g) || []).length === 2)
check('疲劳那条是虚线（stroke-dasharray）', fitHtml.includes('stroke-dasharray'))
check('序列不足两个月时不出图', pure.dualTrend([1], [1]) === null)
const fmt = pure.fmtDur(90)
check('fmtDur 仍然可用', fmt === '1:30', fmt)

const failed = results.filter((r) => !r[1])
console.log('\n' + (failed.length ? 'FAILED ' + failed.map((r) => r[0]).join(' / ') : 'ALL PASS (' + results.length + ')'))
process.exit(failed.length ? 2 : 0)
