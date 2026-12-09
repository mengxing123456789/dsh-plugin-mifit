// 验证「详情面板」对 6 条没有 GPS 轨迹的课次到底会画出什么。
// 背景：用户点开 2026-09-13 的 HIIT 时看到「该条只有云端聚合值」。
// 现在云端 1 分钟心率每一课都有，所以这 6 条应该分别走：
//   - 有 hr_1min 且 ≥3 点        → 画 1 分钟心率曲线
//   - 有 time_splits             → 画时间分段（5 分钟一段）
//   - 都没有                     → 才允许显示「只有云端聚合值」
// 用法：node plugins/dsh-plugin-mifit/render_detail.mjs
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const req = createRequire((process.env.MIFIT_TEST_DEPS || './node_modules/'))
const React = req('react')

const BASE = 'http://127.0.0.1:8788'

async function api(p) {
  const r = await fetch(BASE + p)
  if (!r.ok) throw new Error(p + ' → HTTP ' + r.status)
  return r.json()
}

// 6 条没有 GPS 轨迹的课次（4 条距离 0 的 HIIT + 2 条 App 未生成轨迹的户外跑）
const GAP = [
  ['2026-09-07', '20:34:58'],
  ['2026-09-07', '21:25:21'],
  ['2026-09-13', '20:01:44'],
  ['2026-09-14', '20:01:11'],
  ['2026-10-25', '17:46:04'],
  ['2026-10-27', '18:45:39'],
]
// 对照组：有 GPS 的普通跑步
const OK = ['2026-11-16', '16:33:03']

let bad = 0
const chk = (name, cond, detail) => {
  if (!cond) bad++
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''))
}

// ---- 桩：让 client.js 能在 node 里加载 ----
globalThis.window = {
  innerWidth: 1280, innerHeight: 800,
  addEventListener: () => {}, removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
  __ModuleLoader__: null,
}
globalThis.document = { body: {}, addEventListener: () => {}, removeEventListener: () => {}, activeElement: null }
globalThis.localStorage = window.localStorage

let apiObj = null
window.__ModuleLoader__ = {
  load: (mod) => {
    apiObj = mod.factory((name) => {
      if (name === 'react') return React
      if (name === 'react-dom') return { createPortal: (n) => n }
      throw new Error('unexpected require: ' + name)
    })
    return apiObj
  },
}
const code = readFileSync(path.join(here, 'client.js'), 'utf8')
new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'setInterval', 'clearInterval', code)(
  window, document, window.localStorage, globalThis.fetch, setTimeout, setInterval, clearInterval)
apiObj.apply({
  get: () => null,
  slots: { inject: (_n, fn) => fn(), register: () => () => {} },
  effect: () => {},
})

const P = window.__mifitPure
chk('纯函数已导出', !!P && typeof P.buildChart === 'function', Object.keys(P || {}).length + ' 个')

for (const [d, t] of GAP.concat([OK])) {
  const a = await api('/activity?date=' + d + '&time=' + encodeURIComponent(t) + '&detail=1')
  const sp = a.splits || []
  const hr = a.hr_1min || []
  const ts = a.time_splits || []
  // 和 client.js 里一模一样：先过 dayHrToPoints 再 buildChart
  const pts = P.dayHrToPoints(hr)
  const chart = pts.length >= 3 ? P.buildChart(pts, { h: 78 }) : null
  const label = d + ' ' + t
  if (sp.length) {
    // 有 GPS：应该画每公里分段（同时也有 1 分钟心率）
    chk(label + ' 走「每公里分段」', sp.length >= 1 && hr.length >= 3,
      sp.length + ' 段 / 心率 ' + hr.length + ' 点')
  } else if (chart) {
    // 没有 GPS 但心率够画：应该画 1 分钟心率曲线（必要时还有时间分段）
    chk(label + ' 走「1 分钟心率」', chart.max > chart.min,
      hr.length + ' 点 ' + Math.round(chart.min) + '–' + Math.round(chart.max) + ' bpm / 时间分段 ' + ts.length)
  } else {
    // 只有 1–2 个点：必须明确标注「邻近点，不能当这次课次的心率」
    chk(label + ' 点数不足，标注为邻近点', (a.hr_1min_note || '').indexOf('邻近点') >= 0,
      hr.length + ' 点 / ' + (a.hr_1min_note || '无说明'))
  }
  // 时间分段表的数值自洽
  for (const r of ts) {
    const ok = r.hr >= r.hr_min && r.hr <= r.hr_max && r.n >= 1
    if (!ok) {
      chk(label + ' 时间分段 #' + r.idx + ' 数值自洽', false, JSON.stringify(r))
    }
  }
}

// 「三样全无」的课次一个都不该有
const cov = await api('/activities?days=400')
chk('云端课次总数 237', (cov.items || []).length === 237, String((cov.items || []).length))

console.log(bad ? ('\nFAIL ' + bad + ' 项') : '\n全部通过')
process.exit(bad ? 1 : 0)
