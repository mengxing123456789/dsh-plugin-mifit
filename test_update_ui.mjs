// 插件更新 UI 验收：宿主旧版（没有 /api/mifit/update）时的降级、置灰与安装流程。
// 用法：node test_update_ui.mjs <client.js 路径>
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
w.localStorage.clear()

// mode: 'oldHost' = 宿主没有这个接口；'newHost' = 宿主已支持
let mode = 'oldHost'
let applyCalls = 0
const realFetch = globalThis.fetch
const mk = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) })

const fetchStub = async (input, init) => {
  const url = typeof input === 'string' ? input : String(input && input.url)
  if (url.startsWith('/api/mifit/scope')) {
    return mk({ ok: true, sameWorkspace: true, sessionActive: true, session: 'test', version: '1.6.0', repo: 'mengxing123456789/dsh-plugin-mifit' })
  }
  if (url.includes('/cloud/status')) return mk({ ok: true, logged_in: true, user_id: '1234567890', can_relogin_without_qr: true })
  if (url.includes('/cloud/summary')) return mk({ ok: true, total: 252, last_sync: 1765182120 })
  if (url.includes('/cloud/latest')) return mk({ ok: true, total: 0, items: [] })
  if (url.includes('/cloud/check')) return mk({ ok: true, pairs: [] })
  if (url.includes('/activities')) return mk({ ok: true, items: [], activities: [] })
  if (url.includes('/health')) return mk({ ok: true, service: 'test' })
  if (url.endsWith('/api/mifit/update/apply') || url.includes('/api/mifit/update/apply')) {
    applyCalls += 1
    if (mode === 'gateHost') return mk({ ok: false, error: 'unauthorized' }, 401)
    if (mode === 'oldHost') return mk({ error: '没有这个接口: /api/mifit/update/apply' }, 404)
    return mk({ ok: true, from: '1.6.0', to: '1.6.1', changed: 3 })
  }
  if (url.includes('/api/mifit/update')) {
    // 网关要会话：宿主明明有路由，但代码外面那层把请求挡了（线上 401 就是这种）
    if (mode === 'gateHost') return mk({ ok: false, error: 'unauthorized' }, 401)
    if (mode === 'oldHost') return mk({ error: '没有这个接口: /api/mifit/update' }, 404)
    return mk({
      ok: true, current: '1.6.0', latest: '1.6.1', tag: 'v1.6.1', updateAvailable: true,
      url: 'https://github.com/mengxing123456789/dsh-plugin-mifit/releases/tag/v1.6.1',
      notes: '- 修 xxx', strategy: 'git', source: 'api', cached: false,
      checked_at: '2026-12-08T09:30:00.000Z', repo: 'mengxing123456789/dsh-plugin-mifit',
    })
  }
  if (url.startsWith('https://api.github.com/repos/')) {
    if (mode !== 'newHost') {
      return mk({
        tag_name: 'v1.6.1',
        html_url: 'https://github.com/mengxing123456789/dsh-plugin-mifit/releases/tag/v1.6.1',
        body: '- 浏览器直连拿到的说明',
      })
    }
    return mk({ message: 'API rate limit exceeded' }, 403)
  }
  if (url.startsWith('https://raw.githubusercontent.com/')) {
    return mk({ version: '1.6.1' })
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
await sleep(1200)

const q = (sel) => w.document.querySelector(sel)
const byText = (sel, text) => Array.from(w.document.querySelectorAll(sel)).find((el) => (el.textContent || '').includes(text))
const chipEl = () => w.document.querySelector('button[aria-controls="mifit-menu"]')
const menuEl = () => q('#mifit-menu')
const menuText = () => (menuEl() ? menuEl().textContent : '')
const rowByLabel = (label) => Array.from(w.document.querySelectorAll('#mifit-menu button')).find((b) => (b.textContent || '').startsWith(label))
const toastText = () => { const t = q('.mf-toast'); return t ? t.textContent : '' }
const results = []
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }

// 1) 宿主旧版：挂载时的自动检查已经走浏览器直连
chipEl().click()
await sleep(150)
check('主菜单打开', !!menuEl())
check('插件更新行显示版本对比', menuText().includes('v1.6.0 → v1.6.1'), menuText().slice(0, 120))

byText('#mifit-menu button', '自动更新').click()
await sleep(150)
const page1 = menuText()
check('二级页出现「插件本体」分组', page1.includes('插件本体'))
check('二级页出现「数据」「自动」分组', page1.includes('数据') && page1.includes('自动'))
check('旧宿主有明确提示', page1.includes('宿主还是旧版'))
check('检查更新行给出结果', page1.includes('v1.6.0 → v1.6.1'))
check('安装更新不可用（置灰）', rowByLabel('安装更新') && rowByLabel('安装更新').getAttribute('data-disabled') === '1')
check('安装更新解释原因', page1.includes('宿主旧版：重载插件后可用'), page1.slice(0, 220))

rowByLabel('安装更新').click()
await sleep(120)
check('点置灰行给解释而不是请求', toastText().includes('暂不能一键安装') && applyCalls === 0, toastText().slice(0, 60))

rowByLabel('检查更新').click()
await sleep(300)
check('手动检查走浏览器直连并提示', toastText().includes('发现新版本 v1.6.1'), toastText().slice(0, 60))

// 2) 宿主换新版：路由可用，安装按钮可点、点了真的 POST
mode = 'newHost'
rowByLabel('检查更新').click()
await sleep(400)
const page2 = menuText()
check('新版宿主：旧版提示消失', !page2.includes('宿主还是旧版'))
check('新版宿主：安装行可点', rowByLabel('安装更新') && !rowByLabel('安装更新').getAttribute('data-disabled'))
check('新版宿主：通道显示 API', page2.includes('API'), page2.slice(0, 200))

rowByLabel('安装更新').click()
await sleep(500)
check('安装调用了一次接口', applyCalls === 1, String(applyCalls))
check('安装成功有提示', /插件已更新 v1\.6\.0 → v1\.6\.1/.test(toastText()), toastText().slice(0, 80))

// 3) 打开发布页：window.open 被拦时应复制链接而不是静默失败
let copied = ''
try {
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { copied = t } }, configurable: true })
} catch (e) { /* jsdom 里可能没有 clipboard */ }
w.open = () => null
rowByLabel('打开发布页').click()
await sleep(200)
check('弹窗被拦时复制链接', copied.includes('/releases/tag/v1.6.1') || toastText().includes('复制'), copied || toastText().slice(0, 40))

// 4) 网关 401：宿主有路由但请求被挡，也要降级直连而不是报错
mode = 'gateHost'
rowByLabel('检查更新').click()
await sleep(500)
const page3 = menuText()
check('网关 401 时降级直连并给出结果', toastText().includes('v1.6.1') || page3.includes('v1.6.0 → v1.6.1'), toastText().slice(0, 60))
check('网关 401 时安装仍置灰', rowByLabel('安装更新') && rowByLabel('安装更新').getAttribute('data-disabled') === '1', String(rowByLabel('安装更新') && rowByLabel('安装更新').getAttribute('data-disabled')))

const fails = results.filter(([, ok]) => !ok)
console.log(fails.length ? `SOME FAILED (${fails.length}/${results.length})` : `ALL PASS (${results.length})`)
process.exit(fails.length ? 1 : 0)
