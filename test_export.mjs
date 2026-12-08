// 导出功能验收：CSV 拼装（纯函数）+ 面板里的导出按钮是否出现。
// 用法：node test_export.mjs <client.js 路径>
// 依赖：同 test_profile.mjs（react@18 / react-dom@18 / jsdom@24，或用 MIFIT_TEST_DEPS 指向 node_modules）。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2] || './client.js'
const depRoot = process.env.MIFIT_TEST_DEPS
  ? process.env.MIFIT_TEST_DEPS.replace(/[\\/]+$/, '') + '/'
  : new URL('.', import.meta.url).href
const require = createRequire(depRoot)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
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

const React = require('react')
const ReactDOM = require('react-dom')
const { renderToStaticMarkup } = require('react-dom/server')

w.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ ok: true }), text: async () => '{}' })
globalThis.fetch = w.fetch

let mod = null
w.__ModuleLoader__ = { load: (m) => { mod = m } }
const src = readFileSync(clientPath, 'utf8')
const run = new Function(
  'window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'fetch', 'localStorage', 'navigator', 'requestAnimationFrame', src,
)
run(w, w.document, console, setTimeout, clearTimeout, setInterval, clearInterval,
  w.fetch, w.localStorage, w.navigator, (f) => setTimeout(f, 16))

const modObj = mod.factory((name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : null))
modObj.apply({ get: () => null, slots: { inject: (n, fn) => fn(), register: (s, c) => s } })

const pure = w.__mifitPure || {}
const results = []
const check = (name, ok, extra) => {
  results.push([name, ok])
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''))
}

check('纯函数入口暴露 toCsv / dayCsv', typeof pure.toCsv === 'function' && typeof pure.dayCsv === 'function')

// ---- toCsv ----
const csv1 = pure.toCsv([['a', 'b'], [1, 2]])
check('简单表用 CRLF 分行、逗号分列', csv1 === 'a,b\r\n1,2', JSON.stringify(csv1))

const csv2 = pure.toCsv([['x'], ['含,逗号'], ['含"引号"'], ['含\n换行']])
check('逗号字段加引号', csv2.includes('"含,逗号"'))
check('引号按 RFC4180 双写', csv2.includes('"含""引号"""'))
check('换行字段加引号', csv2.includes('"含\n换行"'))

const csv3 = pure.toCsv([[null, undefined, 0, '']])
check('null/undefined 落成空串、0 保留', csv3 === ',,0,', JSON.stringify(csv3))
check('空数组返回空串', pure.toCsv([]) === '')

// ---- dayCsv ----
const day = {
  hr: { points: [['07:30', 62], ['07:31', 64], ['bad', 70], ['07:32', 300]] },
  sleep_stages: [
    { start: '2026-12-04 23:10:00', end: '2026-12-04 23:40:00', state: '深睡', seconds: 1800 },
    { start: '2026-12-04 23:40:00', end: '2026-12-05 00:20:00', state: '浅睡', seconds: 2400 },
    { start: '2026-12-05 00:20:00', end: '2026-12-05 00:50:00', state: 'REM' },
  ],
}
const csv4 = pure.dayCsv(day, '2026-12-05')
const lines = csv4.split('\r\n')
check('表头四列之外还有 extra 列', lines[0] === 'kind,time,value,unit,extra', lines[0])
check('丢掉时间不可解析的点，其余原样保留（不改数值）', csv4.split('\r\n').filter((l) => l.startsWith('heart_rate_1min')).length === 3
  && csv4.includes('heart_rate_1min,2026-12-05 07:32,300,bpm,'))
check('心率行带日期前缀与单位', lines.includes('heart_rate_1min,2026-12-05 07:30,62,bpm,'))
check('睡眠行 unit=second、秒数进 extra', lines.includes('sleep_stage,2026-12-04 23:10:00,深睡,second,1800'))
check('缺秒数的睡眠段被跳过（3 段只出 2 段）', csv4.split('\r\n').filter((l) => l.startsWith('sleep_stage')).length === 2)
check('空 day 只给表头', pure.dayCsv(null, '2026-12-05') === 'kind,time,value,unit,extra')
check('空数组 day 也只给表头', pure.dayCsv({ hr: { points: [] }, sleep_stages: [] }, '2026-12-05').split('\r\n').length === 1)

// ---- 面板接线：按钮真的挂上去了（源码级断言，渲染整块面板成本太高） ----
const source = readFileSync(clientPath, 'utf8')
check('「这一天」卡里有导出按钮', /导出 CSV/.test(source))
check('导出按钮只在 dayData 存在时出现', /dayData \? btn\('导出 CSV'/.test(source))
check('导出走本地 Blob 下载，不发网络请求', /new Blob\(/.test(source) && !/fetch\([^)]*csv/i.test(source))
check('底部有「复制摘要」', /复制摘要/.test(source))
check('复制走 clipboard.writeText', /navigator\.clipboard\.writeText/.test(source))

const failed = results.filter((r) => !r[1])
console.log('\n' + (failed.length ? 'FAILED ' + failed.map((r) => r[0]).join(' / ') : 'ALL PASS (' + results.length + ')'))
process.exit(failed.length ? 1 : 0)
