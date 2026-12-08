// 「自动更新」设置验收：菜单二级页、两个开关、偏好持久化、Esc 逐级返回。
// 用法：node test_prefs.mjs <client.js 路径>
// MIFIT_TEST_DEPS 指向装好 react@18 react-dom@18 jsdom@24 的 node_modules 目录。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const clientPath = process.argv[2] || './client.js'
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

// 起始状态：什么都没存过（验证默认值）
w.localStorage.clear()

const realFetch = globalThis.fetch
const mk = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) })
const fetchStub = async (input, init) => {
  const url = typeof input === 'string' ? input : String(input && input.url)
  if (url.startsWith('/api/mifit/scope')) {
    return mk({ ok: true, sameWorkspace: true, workspacePath: 'C:\\demo\\mifit-workspace', home: 'C:\\demo\\mifit-workspace', sessionActive: true, heuristicActive: true, session: 'test', version: '1.5.5' })
  }
  if (url.includes('/cloud/status')) return mk({ ok: true, logged_in: true, user_id: '1234567890', can_relogin_without_qr: true })
  if (url.includes('/cloud/summary')) return mk({ ok: true, total: 252, last_sync: '2026-12-08T16:22:00+08:00', hr_1min_last: '2026-12-07' })
  if (url.includes('/cloud/latest')) return mk({ ok: true, total: 0, items: [] })
  if (url.includes('/cloud/check')) return mk({ ok: true, pairs: [] })
  if (url.includes('/activities')) return mk({ ok: true, items: [], activities: [] })
  if (url.includes('/health')) return mk({ ok: true, service: 'test' })
  if (url.includes('/api/mifit/update')) {
    return mk({ ok: true, current: '1.6.0', latest: '1.6.0', updateAvailable: false, url: '', strategy: 'git', checked_at: '2026-12-08T09:00:00.000Z' })
  }
  return realFetch(url, init)
}
w.fetch = fetchStub
globalThis.fetch = fetchStub

const React = require('react')
const ReactDOM = require('react-dom')
const ReactDOMClient = require('react-dom/client')

let mod = null
w.__ModuleLoader__ = { load: (m) => { mod = m } }
const src = readFileSync(clientPath, 'utf8')
const run = new Function(
  'window', 'document', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'fetch', 'localStorage', 'navigator', 'requestAnimationFrame', src,
)
run(w, w.document, console, setTimeout, clearTimeout, setInterval, clearInterval, fetchStub, w.localStorage, w.navigator, (f) => setTimeout(f, 16))

const req = (name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : null)
const modObj = mod.factory(req)
let Connector = null
modObj.apply({
  get: () => null,
  slots: { inject: (name, fn) => fn(), register: (spec, comp) => { Connector = comp; return spec } },
})
if (!Connector) { console.log('FAIL 组件没注册'); process.exit(1) }

const container = w.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
root.render(React.createElement(Connector))
await sleep(900)

const q = (sel) => w.document.querySelector(sel)
const byText = (sel, text) => Array.from(w.document.querySelectorAll(sel)).find((el) => (el.textContent || '').includes(text))
const chipEl = () => w.document.querySelector('button[aria-controls="mifit-menu"]')
const menuEl = () => q('#mifit-menu')
const menuText = () => (menuEl() ? menuEl().textContent : '')
const prefs = () => { try { return JSON.parse(w.localStorage.getItem('mifit.prefs') || 'null') } catch (e) { return 'BAD JSON' } }
const key = (k) => { menuEl().dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true })) }
const results = []
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }

// 1) 主菜单里有「自动更新」，并显示当前两项状态
chipEl().click()
await sleep(120)
check('菜单打开', !!menuEl())
check('主菜单有「自动更新」', !!byText('#mifit-menu button', '自动更新'), menuText().slice(0, 80))
check('默认：刷新开 · 云端关', menuText().includes('刷新开 · 云端关'))
check('没写过偏好时不落盘', w.localStorage.getItem('mifit.prefs') === null, String(w.localStorage.getItem('mifit.prefs')))

check('主菜单有「插件更新」', !!byText('#mifit-menu button', '插件更新'))
check('插件更新显示已最新', menuText().includes('已最新'), menuText().slice(0, 90))

// 2) 点进二级页：菜单不关，出现两个开关
byText('#mifit-menu button', '自动更新').click()
await sleep(120)
check('进二级页菜单不关', !!menuEl())
const page = menuText()
check('二级页标题', page.includes('自动更新') && page.includes('只存在本机'))
check('有「面板自动刷新」', page.includes('面板自动刷新'))
check('有「自动同步云端」', page.includes('自动同步云端'))
check('有「自动检查插件更新」', page.includes('自动检查插件更新'))
check('有「自动安装插件更新」', page.includes('自动安装插件更新'))
check('查更新默认开', page.includes('每 12 小时 · 开'))
check('自动安装默认关', page.includes('只提示 · 关'))
check('刷新默认开', page.includes('每 60 秒 · 开'))
check('云端默认关', page.includes('每 10 分钟 · 关'))
check('有返回按钮', !!q('#mifit-menu .mf-menu__back'))

// 3) 拨开关：状态、提示文字、localStorage 三处同时变
byText('#mifit-menu button', '自动同步云端').click()
await sleep(120)
check('云端开关变开', menuText().includes('每 10 分钟 · 开'), menuText().slice(0, 60))
check('写进 localStorage', prefs() && prefs().autoCloud === true, JSON.stringify(prefs()))
check('拨开关后菜单仍开着', !!menuEl())
byText('#mifit-menu button', '面板自动刷新').click()
await sleep(120)
check('刷新开关可变关', menuText().includes('每 60 秒 · 关'), menuText().slice(0, 60))
check('两项目前都关', prefs() && prefs().autoRefresh === false && prefs().autoCloud === true, JSON.stringify(prefs()))

// 4) Esc 逐级返回：先进主菜单，再关菜单
key('Escape')
await sleep(120)
check('Esc 退回主菜单', !!menuEl() && menuText().includes('云端全量') && !menuText().includes('只存在本机'))
check('主菜单同步显示新状态', menuText().includes('刷新关 · 云端开'), menuText().slice(0, 80))
key('Escape')
await sleep(120)
check('再按 Esc 关闭菜单', !menuEl())

// 5) 重新打开：停在主菜单而不是二级页；偏好保持
chipEl().click()
await sleep(150)
check('重开菜单回到主菜单', !!menuEl() && menuText().includes('云端全量') && !menuText().includes('只存在本机'))
check('偏好仍然保留', prefs() && prefs().autoRefresh === false && prefs().autoCloud === true, JSON.stringify(prefs()))

// 6) 滚动不再把菜单打飞（1.6.2 的「一点就消失」）
//    a. 菜单内部滚动（二级页内容长）不能关
//    b. 页面别处滚动，过了 250ms 保护期才关
byText('#mifit-menu button', '自动更新').click()
await sleep(320)
check('进二级页（滚动用例起点）', !!menuEl() && menuText().includes('只存在本机'))
menuEl().scrollTop = 40
menuEl().dispatchEvent(new w.Event('scroll', { bubbles: false }))
await sleep(60)
check('菜单内部滚动不关闭', !!menuEl())
w.document.dispatchEvent(new w.Event('scroll', { bubbles: true }))
await sleep(60)
check('页面其它地方滚动才关闭', !menuEl())

// 7) 刚展开的 250ms 保护期：宿主重排甩出的 scroll 不该吃掉菜单
chipEl().click()
await sleep(40)
w.document.dispatchEvent(new w.Event('scroll', { bubbles: true }))
await sleep(40)
check('刚展开 250ms 内忽略 scroll', !!menuEl())
await sleep(280)
w.document.dispatchEvent(new w.Event('scroll', { bubbles: true }))
await sleep(60)
check('过了保护期 scroll 仍然能关', !menuEl())

const failed = results.filter((r) => !r[1])
console.log(`\n${failed.length ? 'SOME FAILED' : 'ALL PASS (' + results.length + ')'}`)
process.exit(failed.length ? 1 : 0)
