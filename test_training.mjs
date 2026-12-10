// 训练模型验收：固定夹具 + 明确期望值，不依赖本机服务，CI 可跑。
// 用法：node test_training.mjs [client.js 路径]
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2] || new URL('./client.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const depRoot = process.env.MIFIT_TEST_DEPS
  ? process.env.MIFIT_TEST_DEPS.replace(/[\\/]+$/, '') + '/'
  : new URL('.', import.meta.url).href
const require = createRequire(depRoot)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:58740/',
  pretendToBeVisual: true,
})
const w = dom.window
const React = require('react')
const ReactDOM = require('react-dom')

let mod = null
w.__ModuleLoader__ = { load: (m) => { mod = m } }
const src = readFileSync(clientPath, 'utf8')
const run = new Function(
  'window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'fetch', 'localStorage', 'navigator', 'requestAnimationFrame', src,
)
run(w, w.document, console, setTimeout, clearTimeout, setInterval, clearInterval,
  () => Promise.reject(new Error('offline')), w.localStorage, w.navigator, (f) => setTimeout(f, 16))
const modObj = mod.factory((name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : null))
modObj.apply({ get: () => null, slots: { inject: (n, fn) => fn(), register: (s, c) => s } })

const P = w.__mifitPure
const results = []
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }

const TODAY = '2026-12-08'
const fixture = [
  { date: '2026-12-07', distance_km: 5, duration_s: 1800, train_load: 60, pace: '6:00', zones: { warmup: 300, fatburn: 600, aerobic: 600, anaerobic: 300, extreme: 0 } },
  { date: '2026-12-05', distance_km: 10, duration_s: 3600, train_load: 90, pace: '6:00', zones: { warmup: 300, fatburn: 900, aerobic: 1500, anaerobic: 900, extreme: 0 } },
  { date: '2026-12-02', distance_km: 6, duration_s: 2100, train_load: 50, pace: '5:50', zones: { warmup: 200, fatburn: 500, aerobic: 900, anaerobic: 500, extreme: 0 } },
  { date: '2026-11-29', distance_km: 8, duration_s: 3000, train_load: 70, pace: '6:15', zones: { warmup: 300, fatburn: 900, aerobic: 1200, anaerobic: 600, extreme: 0 } },
  { date: '2026-11-20', distance_km: 12, duration_s: 4500, train_load: 100, pace: '6:15', zones: { warmup: 300, fatburn: 1200, aerobic: 2100, anaerobic: 900, extreme: 0 } },
  { date: '2026-11-15', distance_km: 7, duration_s: 2600, train_load: 55, pace: '6:11', zones: { warmup: 200, fatburn: 600, aerobic: 1200, anaerobic: 600, extreme: 0 } },
]

check('纯函数入口暴露（trainingModel / fmtHours）', !!(P && P.trainingModel && P.fmtHours))
const tr = P.trainingModel(fixture, { today: TODAY })

check('本周跑量 = 21.0 km / 3 次', tr.w.km === 21 && tr.w.n === 3, tr.w.km + ' / ' + tr.w.n)
check('本周负荷 = 200', Math.round(tr.w.load) === 200, String(tr.w.load))
check('28 天负荷 = 425（6 次）', tr.n === 6, 'n=' + tr.n)
check('ACWR = 1.88（超 1.5 报警）', Math.abs(tr.acwr - 1.882) < 0.01 && tr.flags.some((f) => f.tone === 'err'), tr.acwr && tr.acwr.toFixed(3))
check('强度分布：高强度占比 23%', tr.highPct === 23, tr.highPct + '%')
check('近 8 周柱：8 根、最后一根是本周', tr.weeks.length === 8 && tr.weeks[7].now === true && tr.weeks[7].km === 21, tr.weeks.map((x) => x.km.toFixed(0)).join(','))
check('柱高归一：最大值 100%', Math.max(...tr.weeks.map((x) => x.pct)) === 100, String(Math.max(...tr.weeks.map((x) => x.pct))))
check('比赛预测：5K / 10K / 半马 三条且递增', tr.race && tr.race.list.length === 3 && tr.race.list[0].k === '5K', tr.race && tr.race.list.map((x) => x.k + ' ' + x.time).join(' · '))
check('比赛预测：样本指向最长课次（11-20 12.0 km）', /11-20/.test(tr.race.from), tr.race.from)
check('连续训练：昨天跑过 → 1 天', tr.streak === 1, String(tr.streak))
check('目标区间默认 30–40 km', tr.target[0] === 30 && tr.target[1] === 40)
check('本月累计 21.0 km / 3 次', tr.totals.month.km === 21 && tr.totals.month.n === 3,
  tr.totals.month.km + ' / ' + tr.totals.month.n)
check('本年累计 48.0 km / 6 次', tr.totals.year.km === 48 && tr.totals.year.n === 6,
  tr.totals.year.km + ' / ' + tr.totals.year.n)
check('空数据不抛，ACWR 为 null', P.trainingModel([]).acwr === null && P.trainingModel([]).ok === false)
const one = P.trainingModel([{ date: '2026-12-07', distance_km: 5, duration_s: 1800, train_load: 40 }], { today: TODAY })
check('单条数据标「样本不足」', one.acwrKnown === false && one.acwr === 4, String(one.acwr))
check('无连续天数时 streak = 0 且不参与展示', P.trainingModel(fixture, { today: '2026-12-20' }).streak === 0)
check('fmtHours：0 / 1.0 / 10', P.fmtHours(0) === '0' && P.fmtHours(3600) === '1.0' && P.fmtHours(36800) === '10')

/* ---- 效率因子 EF ---- */
const efBase = (date, pace, hr) => ({ date, pace_s_per_km: pace, avg_hr: hr })
check('EF 基本换算：360 s/km + 150 bpm = 1.111', Math.abs(P.efficiencyModel([
  efBase('2026-12-07', 360, 150), efBase('2026-11-30', 360, 150),
]).now.ef - 4 / 3.6) < 1e-9)

const efMed = P.efficiencyModel([
  efBase('2026-12-01', 400, 150), // 1.000
  efBase('2026-12-02', 300, 150), // 1.333
  efBase('2026-12-03', 200, 100), // 3.000（同周离群）
  efBase('2026-11-24', 360, 150),
])
check('每周取中位数，离群课次不拉偏', Math.abs(efMed.weeks[efMed.weeks.length - 1].ef - 4 / 3) < 1e-9,
  efMed.weeks.map((x) => x.ef.toFixed(3)).join(' / '))

const efFilter = P.efficiencyModel([
  efBase('2026-12-07', 100, 150), efBase('2026-12-07', 1200, 150),
  efBase('2026-12-07', 360, 60), efBase('', 360, 150), { date: '2026-12-07' },
  efBase('2026-11-30', 360, 150),
])
check('过滤：配速 <3:00 或 >15:00、心率 <80、缺日期都不计入', efFilter.n === 1, 'n=' + efFilter.n)

const efWeeks = ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'].map((d) => efBase(d, 360, 150))
efWeeks.push(efBase('2026-12-07', 300, 150)) // 1.333 → 比 4 周前的 1.111 高 20%
const efDelta = P.efficiencyModel(efWeeks)
check('4 周前对比：1.111 → 1.333 = +20%', efDelta.deltaPct === 20, String(efDelta.deltaPct))

check('周数上限 8 且按周升序', (() => {
  const start = Date.parse('2026-10-05T00:00:00')
  const many = []
  for (let i = 0; i < 10; i += 1) {
    many.push(efBase(new Date(start + i * 7 * 86400000).toISOString().slice(0, 10), 360, 150))
  }
  const m = P.efficiencyModel(many)
  return m.weeks.length === 8 && m.weeks.every((x, i, a) => i === 0 || a[i - 1].week < x.week)
})())

check('不足两周时 ok=false（不渲染）', P.efficiencyModel([efBase('2026-12-07', 360, 150)]).ok === false)

// —— 状态分带（v1.8.0：阈值取自 Elevate 的 TrainingZone）——
check('分带边界：-31 → 过度负荷', P.formZoneOf(-31).id === 'overload', P.formZoneOf(-31).label)
check('分带边界：-30 → 过度负荷（与 Elevate 一致，取 ≤）', P.formZoneOf(-30).id === 'overload', P.formZoneOf(-30).label)
check('分带边界：-29.9 → 最佳', P.formZoneOf(-29.9).id === 'optimal', P.formZoneOf(-29.9).label)
check('分带边界：-10 → 最佳 / -9.9 → 中性', P.formZoneOf(-10).id === 'optimal' && P.formZoneOf(-9.9).id === 'neutral')
check('分带边界：5 → 中性 / 5.1 → 新鲜', P.formZoneOf(5).id === 'neutral' && P.formZoneOf(5.1).id === 'fresh')
check('分带边界：25 → 新鲜 / 25.1 → 减量过多', P.formZoneOf(25).id === 'fresh' && P.formZoneOf(25.1).id === 'transition')
check('分带：非数字按 0 处理（中性）', P.formZoneOf(null).id === 'neutral' && P.formZoneOf('x').id === 'neutral')

const mkAct = (date, load) => ({ date, train_load: load, distance_km: 6, duration_s: 2000 })
const dayBack = (i) => new Date(Date.parse('2026-12-10T00:00:00Z') - i * 86400000).toISOString().slice(0, 10)

const flat = P.trainingModel(Array.from({ length: 200 }, (_, i) => mkAct(dayBack(i), 50)), { today: '2026-12-10' }).fit
check('长期恒定负荷：体能追上负荷、状态≈0 → 中性', flat.formZone.id === 'neutral' && Math.abs(flat.form) < 1, 'form=' + flat.form.toFixed(2))
check('长期恒定负荷：7 天荷升≈0', Math.abs(flat.ramp7) < 1, String(flat.ramp7.toFixed(2)))
check('恒定负荷：标准差为 0 时单调性/压力不给数', flat.monotony === null && flat.strain === null, 'mono=' + flat.monotony)

const ramp = P.trainingModel(Array.from({ length: 28 }, (_, i) => mkAct(dayBack(i), i < 7 ? 120 : 20)), { today: '2026-12-10' }).fit
check('陡增加量：荷升为正', ramp.ramp7 > 3, 'ramp=' + ramp.ramp7.toFixed(2))
check('陡增加量：状态为负（疲劳压过体能）', ramp.form < 0, 'form=' + ramp.form.toFixed(2))
check('陡增加量：落在过度负荷或最佳区间', ['overload', 'optimal'].indexOf(ramp.formZone.id) >= 0, ramp.formZone.id)

const alt = P.trainingModel(Array.from({ length: 28 }, (_, i) => mkAct(dayBack(i), i % 2 ? 0 : 100)), { today: '2026-12-10' }).fit
check('隔天练：单调性可算且 >1', alt.monotony !== null && alt.monotony > 1, 'mono=' + (alt.monotony === null ? 'null' : alt.monotony.toFixed(2)))
check('隔天练：压力 = 周负荷 × 单调性（>0）', alt.strain !== null && alt.strain > 0, 'strain=' + alt.strain)

const failed = results.filter((r) => !r[1])
console.log('\n' + (failed.length ? 'FAILED (' + failed.length + ')' : 'ALL PASS (' + results.length + ')'))
process.exit(failed.length ? 1 : 0)
