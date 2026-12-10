// 负荷口径（小米 / TRIMP / rTSS）与有氧解耦（Pa:Hr）的纯函数验收。
// 固定夹具，不碰本机服务；用法：node test_loadmetric.mjs [client.js 路径]
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2] || new URL('./client.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const depRoot = process.env.MIFIT_TEST_DEPS
  ? process.env.MIFIT_TEST_DEPS.replace(/[\\/]+$/, '') + '/'
  : new URL('.', import.meta.url).href
const require = createRequire(depRoot)
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:58740/', pretendToBeVisual: true,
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
const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol

check('纯函数入口：loadOf / withLoadMetric / decouplingOf',
  !!(P && P.loadOf && P.withLoadMetric && P.decouplingOf && P.loadProfileOf && P.LOAD_METRICS))
check('三种口径 id', P.LOAD_METRICS.map((m) => m.id).join(',') === 'mi,trimp,rtss', P.LOAD_METRICS.map((m) => m.id).join(','))

const rows = [
  { date: '2026-12-09', distance_km: 8.078, duration_s: 2781, pace_s_per_km: 344, avg_hr: 159, max_hr: 181, train_load: 96 },
  { date: '2026-12-06', distance_km: 5.01, duration_s: 1560, pace_s_per_km: 311, avg_hr: 168, max_hr: 190, train_load: 78 },
  { date: '2026-12-03', distance_km: 10.2, duration_s: 3600, pace_s_per_km: 353, avg_hr: 152, max_hr: 175, train_load: 110 },
]

check('mi 口径原样返回', P.withLoadMetric(rows, 'mi')[0].train_load === 96 && P.withLoadMetric(rows, 'mi')[0].load_kind === undefined)
check('未知口径退回 mi', P.withLoadMetric(rows, 'nope')[0].train_load === 96)

const prof = P.loadProfileOf(rows)
check('HRmax 取历史最大', prof.hrMax === 190, String(prof.hrMax))
check('HRrest 默认 55', prof.hrRest === 55)
check('阈值配速取 ≥5km 最快', prof.thresholdPace === 311, String(prof.thresholdPace))
check('空数据兜底 190 / 300', P.loadProfileOf([]).hrMax === 190 && P.loadProfileOf([]).thresholdPace === 300)

const dhr = (159 - 55) / (190 - 55)
const wantTrimp = Math.round((2781 / 60) * dhr * 0.64 * Math.exp(1.92 * dhr))
check('TRIMP 公式', P.loadOf(rows[0], 'trimp', prof) === wantTrimp, String(P.loadOf(rows[0], 'trimp', prof)) + ' / ' + wantTrimp)
check('TRIMP 每分钟强度随心率单调增',
  P.loadOf(rows[1], 'trimp', prof) / 26 > P.loadOf(rows[2], 'trimp', prof) / 60,
  (P.loadOf(rows[1], 'trimp', prof) / 26).toFixed(2) + ' vs ' + (P.loadOf(rows[2], 'trimp', prof) / 60).toFixed(2))
check('TRIMP 缺心率退回小米值', P.loadOf({ train_load: 42, duration_s: 600 }, 'trimp', prof) === 42)

const IF = 311 / 344
check('rTSS 公式', P.loadOf(rows[0], 'rtss', prof) === Math.round((2781 / 3600) * IF * IF * 100), String(P.loadOf(rows[0], 'rtss', prof)))
check('配速快于阈值 → IF>1', P.loadOf({ duration_s: 3600, pace_s_per_km: 280, train_load: 1 }, 'rtss', prof) > 100)
check('rTSS 缺配速退回小米值', P.loadOf({ train_load: 42, duration_s: 600 }, 'rtss', prof) === 42)

const out = P.withLoadMetric(rows, 'trimp', prof)
check('withLoadMetric 返回新数组且不污染原数据', out.length === 3 && rows[0].train_load === 96 && out[0].load_kind === 'trimp')
check('withLoadMetric 全为零输入不产生 NaN', P.withLoadMetric([{ train_load: 0 }], 'trimp', prof).every((r) => Number.isFinite(r.train_load)))

const flat = [
  { km: 1, sec: 330, avg_hr: 150 }, { km: 2, sec: 332, avg_hr: 151 },
  { km: 3, sec: 331, avg_hr: 150 }, { km: 4, sec: 329, avg_hr: 151 },
]
const decFlat = P.decouplingOf(flat)
check('稳态课解耦接近 0', near(decFlat.pct, 0, 0.6), String(decFlat.pct))
check('稳态课判「有氧内」且 tone=ok', decFlat.verdict === '有氧内' && decFlat.tone === 'ok')

const drift = [
  { km: 1, sec: 330, avg_hr: 145 }, { km: 2, sec: 335, avg_hr: 150 },
  { km: 3, sec: 345, avg_hr: 162 }, { km: 4, sec: 350, avg_hr: 168 },
]
const decDrift = P.decouplingOf(drift)
check('心率漂移判「高于有氧阈」', decDrift.verdict === '高于有氧阈' && decDrift.tone === 'warn', String(decDrift.pct))
check('漂移幅度 > 5%', decDrift.pct > 5)

const neg = [
  { km: 1, sec: 340, avg_hr: 160 }, { km: 2, sec: 338, avg_hr: 158 },
  { km: 3, sec: 330, avg_hr: 150 }, { km: 4, sec: 328, avg_hr: 148 },
]
check('负解耦为负值', P.decouplingOf(neg).pct < 0, String(P.decouplingOf(neg).pct))
check('段数不足返回 null', P.decouplingOf([{ sec: 300, avg_hr: 140 }, { sec: 300, avg_hr: 142 }]) === null)
check('缺心率段被过滤后返回 null', P.decouplingOf([{ sec: 300, avg_hr: 140 }, { sec: 0, avg_hr: 0 }, { sec: 300 }, { sec: 300 }]) === null)
check('空输入返回 null', P.decouplingOf(null) === null)
check('幅度截到 ±30', P.decouplingOf([
  { km: 1, sec: 300, avg_hr: 100 }, { km: 2, sec: 300, avg_hr: 100 },
  { km: 3, sec: 900, avg_hr: 200 }, { km: 4, sec: 900, avg_hr: 200 },
]).pct <= 30)

const bad = results.filter(([, ok]) => !ok).length
console.log(bad ? 'SOME FAILED (' + (results.length - bad) + ' ok, ' + bad + ' bad)' : 'ALL PASS (' + results.length + ')')
process.exit(bad ? 1 : 0)
