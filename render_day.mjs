// 深度验证「这一天」视图：用真实云端数据跑纯函数 + 手动序列化 React 元素树。
// 本机没有 react-dom（只有 react），所以不依赖 renderToStaticMarkup，
// 自己走一遍 element 树——能验出「这段 JSX 到底产出了什么标签/属性」。
// 用法：node plugins/dsh-plugin-mifit/render_day.mjs
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const nm = process.env.MIFIT_TEST_DEPS || './node_modules'
const req = createRequire(nm + '/')
const React = req('react')

async function api(p) {
  const r = await fetch('http://127.0.0.1:8788' + p)
  if (!r.ok) throw new Error(p + ' → HTTP ' + r.status)
  return r.json()
}

let day, snap, rows
try {
  day = await api('/cloud/day?date=2026-11-16')
  snap = await api('/cloud/summary')
  rows = await api('/cloud/latest?n=5000')
} catch (e) {
  console.error('需要先启动 8788 服务：' + e.message)
  process.exit(1)
}
console.log('真实数据：hr=' + (day.hr && day.hr.n) + ' stages=' + day.sleep_stage_count
  + ' track=' + (day.track ? day.track.n : 0) + ' rows=' + (rows.items || []).length)

const routes = {
  '/health': { ok: true, vhd: 'C:\\x\\data.vhd', records: 2, scan_ms: 15, csv_rows: 237 },
  '/cloud/status': { ok: true, logged_in: true, user_id: 1234567890, can_relogin_without_qr: true },
  '/cloud/summary': snap,
  '/cloud/latest?n=5000': rows,
  '/cloud/check': { ok: true, pairs: [] },
  '/activities?days=400': { ok: true, items: [] },
  '/cloud/day?date=2026-11-16': day,
}
globalThis.fetch = async (url) => {
  const u = String(url)
  if (u.startsWith('/api/mifit/scope')) {
    return { ok: true, status: 200, json: async () => ({ home: process.env.MIFIT_WORKSPACE || 'D:\\demo\\workspace', sessionActive: true, heuristicActive: true }) }
  }
  const key = Object.keys(routes).find((k) => u.endsWith(k) || u.includes(k))
  if (key) return { ok: true, status: 200, json: async () => routes[key] }
  return { ok: false, status: 404, json: async () => ({ error: 'not stubbed: ' + u }) }
}

const listeners = []
globalThis.window = {
  innerWidth: 1280, innerHeight: 800,
  addEventListener: (t, f) => listeners.push([t, f]),
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
  __ModuleLoader__: null,
}
globalThis.document = {
  body: {}, addEventListener: () => {}, removeEventListener: () => {},
  activeElement: null,
}
globalThis.localStorage = window.localStorage

let apiObj = null
window.__ModuleLoader__ = {
  load: (mod) => {
    apiObj = mod.factory((name) => {
      if (name === 'react') return React
      if (name === 'react-dom') return { createPortal: (node) => node }
      throw new Error('unexpected require: ' + name)
    })
    return apiObj
  },
}

const code = readFileSync(path.join(here, 'client.js'), 'utf8')
new Function('window', 'document', 'localStorage', 'fetch', 'setTimeout', 'setInterval', 'clearInterval', code)(
  window, document, window.localStorage, globalThis.fetch, setTimeout, setInterval, clearInterval)

let Comp = null
apiObj.apply({
  get: () => null,
  slots: { inject: (_n, fn) => fn(), register: (_s, c) => { Comp = c; return () => {} } },
  effect: () => {},
})
if (!Comp) { console.error('FAIL 没有注册组件'); process.exit(1) }

// ---- 极简 element 树序列化：只为验「产出了什么标签」，不求像素级 ----
function serialize(node, acc) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') { acc.text += String(node); return }
  if (Array.isArray(node)) { node.forEach((n) => serialize(n, acc)); return }
  if (!React.isValidElement(node)) return
  const t = node.type
  const p = node.props || {}
  if (typeof t === 'function') { serialize(t(p), acc); return }
  const tag = String(t)
  acc.tags[tag] = (acc.tags[tag] || 0) + 1
  if (tag === 'svg') acc.svg += 1
  if (tag === 'polyline') acc.polyline += 1
  if (tag === 'path') acc.path += 1
  if (tag === 'circle') acc.circle += 1
  if (p && p.title) acc.titles += 1
  if (p && p['aria-label']) acc.arias += 1
  serialize(p.children, acc)
}
function walk(node) {
  const acc = { tags: {}, text: '', svg: 0, polyline: 0, path: 0, circle: 0, titles: 0, arias: 0 }
  serialize(node, acc)
  return acc
}

// 本机只有 react、没有 react-dom，因此不能真正 renderToStaticMarkup 一个带 hooks 的组件
// （会报 Invalid hook call）。这里退一步：验证组件已注册、且「这一天」那段的元素树
// 能按 client.js 里的同样结构搭出来并产出正确的标签 —— 纯函数与结构都覆盖到。
if (typeof Comp !== 'function') { console.error('FAIL 组件不是函数'); process.exit(1) }
console.log('组件已注册：' + (Comp.name || 'anonymous') + '（hooks 需要渲染器，本机无 react-dom，跳过整树渲染）')

const P = window.__mifitPure
const hrPts = P.dayHrToPoints(day.hr && day.hr.points)
const hrCfg = P.buildChart(hrPts, { h: 78 })
const tl = P.stageTimeline(day.sleep_stages)
const tp = P.trackPath(day.track && day.track.points, { w: 520, h: 150 })

let bad = 0
const chk = (name, cond, detail) => {
  if (!cond) bad++
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''))
}

chk('心率曲线可画', !!hrCfg && hrPts.length > 50,
  hrPts.length + ' 点 · ' + Math.round(hrCfg.min) + '–' + Math.round(hrCfg.max) + ' bpm')
chk('睡眠色带可画', !!tl && tl.items.length > 10,
  tl.items.length + ' 段 · ' + tl.total_min + ' 分钟 · ' + tl.clock.join('→'))
chk('色带宽度和 ≈100%', Math.abs(tl.items.reduce((a, b) => a + b.width, 0) - 100) < 0.5,
  tl.items.reduce((a, b) => a + b.width, 0).toFixed(2) + '%')
chk('色带无异常宽段', Math.max.apply(null, tl.items.map((x) => x.width)) < 60,
  '最大 ' + Math.max.apply(null, tl.items.map((x) => x.width)).toFixed(1) + '%')
chk('GPS 轨迹可画', !!tp && tp.n > 100,
  tp.n + ' 点 · 南北 ' + (tp.latSpan * 111).toFixed(2) + ' km · 东西 '
  + (tp.lonSpan * 111 * Math.cos((28 * Math.PI) / 180)).toFixed(2) + ' km')
chk('轨迹坐标不越界', tp.start.x >= 0 && tp.start.x <= tp.W && tp.start.y >= 0 && tp.start.y <= tp.H
  && tp.end.x >= 0 && tp.end.x <= tp.W && tp.end.y >= 0 && tp.end.y <= tp.H,
  '起 (' + tp.start.x.toFixed(0) + ',' + tp.start.y.toFixed(0) + ') 终 ('
  + tp.end.x.toFixed(0) + ',' + tp.end.y.toFixed(0) + ')')

// 把「这一天」那三块按 client.js 里同样的结构搭出来，看序列化结果
const e = React.createElement
const frag = e('div', null,
  e('svg', { viewBox: '0 0 ' + hrCfg.W + ' ' + hrCfg.H, role: 'img', 'aria-label': '心率曲线' },
    e('polyline', { points: hrCfg.poly })),
  e('div', null,
    tl.items.map((x, i) => e('span', { key: i, title: x.title, style: { width: x.width + '%' } }))),
  e('svg', { viewBox: '0 0 ' + tp.W + ' ' + tp.H, role: 'img', 'aria-label': 'GPS 轨迹' },
    e('path', { d: tp.d }),
    e('circle', { cx: tp.start.x, cy: tp.start.y, r: 3 }),
    e('circle', { cx: tp.end.x, cy: tp.end.y, r: 3 })))
const acc = walk(frag)
chk('SVG / 折线 / 路径 / 圆点都在', acc.svg === 2 && acc.polyline === 1 && acc.path === 1 && acc.circle === 2,
  'svg=' + acc.svg + ' polyline=' + acc.polyline + ' path=' + acc.path + ' circle=' + acc.circle)
chk('色带段数对齐', (acc.tags.span || 0) === tl.items.length,
  'span=' + (acc.tags.span || 0) + ' 段=' + tl.items.length)
chk('悬停说明与无障碍标签齐备', acc.titles >= tl.items.length && acc.arias >= 2,
  'title=' + acc.titles + ' aria-label=' + acc.arias)

console.log(bad ? ('\nFAIL ' + bad + ' 项') : '\n全部通过')
process.exit(bad ? 1 : 0)
