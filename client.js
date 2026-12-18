window.__ModuleLoader__.load({
  id: 'dsh-plugin-mifit',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useLayoutEffect, useCallback, useRef, Fragment } = React
    // 服务基址：默认本机 8788，但允许被覆盖（换端口 / 反向代理 / 远程服务）。
    //  1) window.__MIFIT_API__（宿主或页面注入，优先级最高）
    //  2) localStorage['mifit.api']（用户手动改过，面板里的「服务地址」会写它）
    //  3) 控件的 /api/mifit/scope 回包里的 service.port（端口被占时会换成别的端口）
    const DEFAULT_API = 'http://127.0.0.1:8788'
    function normalizeBase(v) {
      if (typeof v !== 'string') return null
      const s = v.trim().replace(/\/+$/, '')
      return /^https?:\/\/[^\s]+$/i.test(s) ? s : null
    }
    function resolveApiBase() {
      try {
        const injected = normalizeBase(window.__MIFIT_API__)
        if (injected) return injected
        const saved = normalizeBase(localStorage.getItem('mifit.api'))
        if (saved) return saved
      } catch (e) { /* 无 localStorage（隐私模式）时走默认值 */ }
      return DEFAULT_API
    }
    let API = resolveApiBase()

    // ── 自动更新偏好（跟别的软件一样由用户自己选，默认只开「面板自动刷新」）──────
    // autoRefresh：面板打开时每 60s 静默重读本机状态与云端汇总（不触发云端同步）
    // autoCloud  ：面板打开时每 10 分钟自动跑一次云端增量同步（会写云端缓存）
    // pluginCheck：每 12 小时查一次 GitHub 最新 Release（只查不装）
    // pluginAuto ：发现有新版时自动 git pull --ff-only 安装（仅 git 安装方式有效）
    const PREF_DEFAULT = {
      autoRefresh: true,
      autoCloud: false,
      pluginCheck: true,
      pluginAuto: false,
      loadMetric: 'mi',
    }
    function loadPrefs() {
      try {
        const raw = JSON.parse(localStorage.getItem('mifit.prefs') || '{}')
        return Object.assign({}, PREF_DEFAULT, raw && typeof raw === 'object' ? raw : {})
      } catch (e) { return Object.assign({}, PREF_DEFAULT) }
    }
    function savePrefs(p) {
      try { localStorage.setItem('mifit.prefs', JSON.stringify(p)) } catch (e) { /* 隐私模式下写不了 */ }
    }

    // ── 时间戳归一 ─────────────────────────────────────────────────────────
    // 服务端的 last_sync 是 Unix 秒（1796697890），云接口里也可能出现毫秒或 ISO 串。
    // 直接 new Date(秒) 会落到 1970 年（表现：抬头显示 03:04），所以统一过这里。
    function toMs(value) {
      if (value === null || value === undefined || value === '') return null
      const n = typeof value === 'number'
        ? value
        : (/^\d+(\.\d+)?$/.test(String(value).trim()) ? Number(value) : NaN)
      if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n
      const t = Date.parse(String(value))
      return Number.isFinite(t) ? t : null
    }
    function fmtClock(value, fallback) {
      const ms = toMs(value)
      if (!ms) return fallback === undefined ? '' : fallback
      const d = new Date(ms)
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
    }

    // 菜单必须挂到 document.body：DSH 外壳的 composer 容器带 transform，
    // 直接在里面用 position:fixed 会以那个容器为包含块，坐标被平移 —— 表现就是
    // 「点一下菜单闪到屏幕最右边」。宿主 boot 图里有 react-dom，优先用 createPortal。
    let createPortal = null
    try {
      const rd = require('react-dom')
      if (rd && typeof rd.createPortal === 'function') createPortal = rd.createPortal
    } catch (e) { createPortal = null }

    // 设计令牌全部落到 CSS 变量上（定义见下方 CSS 的 .mifit-root）。
    // 组件里不再出现硬编码颜色：明/暗主题、宿主换肤、用户自己的配色都只需要改变量。
    const C = {
      bg: 'var(--mf-surface)',
      bg2: 'var(--mf-surface-2)',
      bg3: 'var(--mf-surface-3)',
      fg: 'var(--mf-text)',
      dim: 'var(--mf-text-2)',
      faint: 'var(--mf-text-3)',
      line: 'var(--mf-border)',
      lineStrong: 'var(--mf-border-strong)',
      accent: 'var(--mf-accent)',
      onAccent: 'var(--mf-on-accent)',
      accentLine: 'var(--mf-accent-soft)',
      accentWeak: 'var(--mf-accent-weak)',
      focus: 'var(--mf-focus)',
      ok: 'var(--mf-ok)',
      warn: 'var(--mf-warn)',
      err: 'var(--mf-err)',
      hover: 'var(--mf-hover)',
      shade: 'var(--mf-shade)',
      shadow: 'var(--mf-shadow)',
      // 数据可视化语义色：明暗各一套，保证两种底色上都够对比
      sGreen: 'var(--mf-c-green)',
      sAmber: 'var(--mf-c-amber)',
      sRed: 'var(--mf-c-red)',
      sCyan: 'var(--mf-c-cyan)',
      sTeal: 'var(--mf-c-teal)',
      sBlue: 'var(--mf-c-blue)',
    }

    /**
     * 宿主主题判定：样式只认「当前页面是深底还是浅底」。
     * 顺序：html[data-theme] / class → body 背景色亮度 → matchMedia(prefers-color-scheme)。
     * 用亮度兜底是因为 DSH 的主题变量名可能变，但背景色一定算得出来。
     */
    function detectTheme() {
      try {
        const el = document.documentElement
        const mark = ((el && el.getAttribute && el.getAttribute('data-theme')) || '') + ' ' + ((el && el.className) || '')
        if (/(^|\s|[_-])dark(\s|$|[_-])/i.test(mark)) return 'dark'
        if (/(^|\s|[_-])light(\s|$|[_-])/i.test(mark)) return 'light'
        const body = document.body
        if (body) {
          const bg = getComputedStyle(body).backgroundColor || ''
          const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(bg)
          if (m) {
            const l = (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255
            return l > 0.55 ? 'light' : 'dark'
          }
        }
      } catch (e) { /* 拿不到样式就退回系统偏好 */ }
      try {
        return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
      } catch (e) { return 'dark' }
    }

    /** 跟随宿主切换：属性/类变化、系统偏好变化都会重算一次。 */
    function useHostTheme() {
      const [theme, setTheme] = useState(detectTheme)
      useEffect(() => {
        const sync = () => setTheme((prev) => {
          const next = detectTheme()
          return next === prev ? prev : next
        })
        let ob = null
        try {
          ob = new MutationObserver(sync)
          ob.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] })
          if (document.body) ob.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
        } catch (e) { /* 老 WebView 没有 MutationObserver */ }
        let mq = null
        try {
          mq = window.matchMedia('(prefers-color-scheme: light)')
          mq.addEventListener ? mq.addEventListener('change', sync) : mq.addListener(sync)
        } catch (e) { /* 忽略 */ }
        return () => {
          if (ob) ob.disconnect()
          if (mq) { mq.removeEventListener ? mq.removeEventListener('change', sync) : mq.removeListener(sync) }
        }
      }, [])
      return theme
    }

    // uiWorkspace 服务由 @deepseek-ai/dsh-client-ui-workspace 注册。
    // 不能在 apply() 时取一次就存住：那时服务可能还没就绪，取到 null 就永久失效
    // （这正是「所有工作区都冒出胶囊」的根因）。改为惰性取用，每次渲染都重试。
    let wsRef = null

    function normPath(p) {
      return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    }

    function uiWorkspaceNow() {
      if (!wsRef) return null
      try { return wsRef() || null } catch (e) { return null }
    }

    function currentSessionId() {
      const ws = uiWorkspaceNow()
      try {
        return (ws && ws.mainReference && ws.mainReference.sessionId) || null
      } catch (e) { return null }
    }

    function currentWorkspacePath() {
      const ws = uiWorkspaceNow()
      if (!ws) return null
      try {
        const snap = ws.workspaces && ws.workspaces.list && ws.workspaces.list.getSnapshot
          ? ws.workspaces.list.getSnapshot() : null
        const items = (snap && snap.items) || []
        const sid = ws.mainReference && ws.mainReference.sessionId
        if (sid) {
          const hit = items.find((it) => (it.sessionIds || []).includes(sid))
          if (hit && hit.path) return hit.path
        }
        const sel = ws.selection && ws.selection.getSnapshot ? ws.selection.getSnapshot() : null
        if (sel && sel.workspaceId) {
          const hit = items.find((it) => it.workspaceId === sel.workspaceId)
          if (hit && hit.path) return hit.path
        }
      } catch (e) { /* 服务还没就绪就当作未知 */ }
      return null
    }

    // ---------------------------------------------------------------- 纯函数
    // 单位口径：距离 8.37 km｜时长 45:22｜配速 5:25/km｜心率 156/176 bpm｜步频 177 spm｜热量 343 kcal
    // 云端接口的数字是字符串，本机镜像的数字是 number；配速在云端是 "5:32"、本机是 325 秒，都要吃。

    function pad2(n) { return String(n).padStart(2, '0') }

    function asNum(v) {
      if (v === null || v === undefined || v === '') return null
      const n = Number(v)
      return Number.isFinite(n) ? n : null
    }

    function secsOf(v) {
      if (v === null || v === undefined || v === '') return null
      if (typeof v === 'number') return Number.isFinite(v) ? v : null
      const s = String(v).trim()
      if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
      const m = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/)
      if (!m) return null
      if (m[3] !== undefined) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      return Number(m[1]) * 60 + Number(m[2])
    }

    function fmtKm(v) {
      const n = asNum(v)
      return n === null ? '—' : n.toFixed(2) + ' km'
    }

    // 表格里的日期：今年只显示 MM-DD（列窄也能读全），跨年才补两位年号；完整日期放 title。
    function fmtDayShort(iso) {
      const s = String(iso || '')
      if (s.length < 10) return s || '—'
      const y = s.slice(0, 4)
      const md = s.slice(5, 10)
      const nowY = String(new Date().getFullYear())
      return y === nowY ? md : y.slice(2) + '/' + md
    }

    function fmtDur(v) {
      const s = secsOf(v)
      if (s === null) return '—'
      const t = Math.round(s)
      const hh = Math.floor(t / 3600)
      const mm = Math.floor((t % 3600) / 60)
      const ss = t % 60
      return hh > 0 ? hh + ':' + pad2(mm) + ':' + pad2(ss) : mm + ':' + pad2(ss)
    }

    function fmtPace(v) {
      if (v === null || v === undefined || v === '') return '—'
      if (typeof v === 'string' && v.indexOf(':') >= 0) {
        const s = v.trim()
        const m = s.match(/^(\d+):(\d{1,2})$/)
        return m ? Number(m[1]) + ':' + pad2(m[2]) + '/km' : s
      }
      const n = asNum(v)
      if (n === null) return '—'
      const t = Math.round(n)
      return Math.floor(t / 60) + ':' + pad2(t % 60) + '/km'
    }

    function paceShort(v) { return fmtPace(v).replace(/\/km$/, '') }

    function fmtHr(avg, max) {
      const a = asNum(avg)
      const m = asNum(max)
      if (a === null && m === null) return '—'
      return (a === null ? '—' : Math.round(a)) + '/' + (m === null ? '—' : Math.round(m)) + ' bpm'
    }

    function fmtSpm(v) {
      const n = asNum(v)
      return n === null ? '—' : Math.round(n) + ' spm'
    }

    function fmtKcal(v) {
      const n = asNum(v)
      return n === null ? '—' : Math.round(n) + ' kcal'
    }

    // 同步时效：胶囊只显示「小米运动健康 · 12 分钟前」（不显示条数，用户要求）。
    function relAge(ts) {
      const n = asNum(ts)
      if (n === null || n <= 0) return ''
      const sec = Math.max(0, Math.floor(Date.now() / 1000 - n))
      if (sec < 60) return '刚刚'
      const min = Math.floor(sec / 60)
      if (min < 60) return min + ' 分钟前'
      const hr = Math.floor(min / 60)
      if (hr < 24) return hr + ' 小时前'
      return Math.floor(hr / 24) + ' 天前'
    }

    const TYPE_LABEL = {
      outdoor_running: '户外跑步',
      running: '跑步',
      treadmill_running: '跑步机',
      walking: '健走',
      cycling: '骑行',
      high_interval_training: '高强度间歇',
    }
    function typeLabel(t) {
      const s = String(t || '').trim()
      if (!s) return '—'
      return TYPE_LABEL[s] || s
    }

    // 记录表的大类筛选：跑步（含跑步机）/ 健走 / 骑行 / 其它。原始 type 仍原样显示在行里。
    function typeGroup(t) {
      const s = String(t || '').trim()
      if (s === 'outdoor_running' || s === 'running' || s === 'treadmill_running') return 'run'
      if (s === 'walking') return 'walk'
      if (s === 'cycling') return 'cycle'
      return 'other'
    }

    // 云端 train_load_level：1 轻松 / 2 中等 / 3 偏高（小米自己的分档）。
    const LOAD_LEVEL = { 1: '轻松', 2: '中等', 3: '偏高', 4: '很高' }

    function todayStr() {
      const d = new Date()
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    }

    function cutoffStr(days) {
      const d = new Date()
      d.setDate(d.getDate() - days)
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    }

    function filterByRange(rows, range) {
      const list = Array.isArray(rows) ? rows : []
      if (range !== '30' && range !== '90') return list.slice()
      const cut = cutoffStr(range === '30' ? 30 : 90)
      return list.filter((r) => r && r.date && String(r.date) >= cut)
    }

    function sortByDate(rows, dir) {
      const list = Array.isArray(rows) ? rows.slice() : []
      const sign = dir === 'asc' ? 1 : -1
      return list.sort((a, b) => {
        const ka = String((a && a.date) || '') + ' ' + String((a && a.time) || '')
        const kb = String((b && b.date) || '') + ' ' + String((b && b.time) || '')
        return ka.localeCompare(kb) * sign
      })
    }

    function rowKey(r) { return String((r && r.date) || '') + ' ' + String((r && r.time) || '') }

    // 逐秒序列 → 图表采样点。配速由 步频 × 步幅 反推：6000000 / (spm × cm) 秒/公里。
    function seriesToSamples(points) {
      const hr = []
      const pace = []
      const list = Array.isArray(points) ? points : []
      for (let i = 0; i < list.length; i += 1) {
        const p = list[i] || {}
        const sec = asNum(p.sec)
        if (sec === null) continue
        const heart = asNum(p.hr)
        if (heart !== null && heart > 30 && heart < 240) hr.push({ x: sec, y: heart })
        const cad = asNum(p.cadence)
        const stride = asNum(p.stride_cm)
        if (cad > 0 && stride > 0) {
          const s = 6000000 / (cad * stride)
          if (s > 150 && s < 1200) pace.push({ x: sec, y: s })
        }
      }
      return { hr, pace }
    }

    // 极简折线图几何：520×90，顶部留 24px 给最大/最小标注，右侧留 88px 给刻度文字。
    function buildChart(points, opts) {
      const o = opts || {}
      const W = o.w || 520
      const H = o.h || 90
      const padL = 6
      const padR = 88
      const padT = 24
      const padB = 12
      const list = (Array.isArray(points) ? points : []).filter(
        (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)
      )
      if (list.length < 2) return null
      let min = Infinity
      let max = -Infinity
      let minAt = list[0]
      let maxAt = list[0]
      for (let i = 0; i < list.length; i += 1) {
        const p = list[i]
        if (p.y < min) { min = p.y; minAt = p }
        if (p.y > max) { max = p.y; maxAt = p }
      }
      const rawSpan = max - min
      const span = rawSpan > 0 ? rawSpan : 1
      const lo = min - span * 0.1
      const hi = max + span * 0.1
      const x0 = list[0].x
      const x1 = list[list.length - 1].x
      const xSpan = x1 - x0 || 1
      const px = (x) => padL + ((x - x0) / xSpan) * (W - padL - padR)
      const py = (y) => padT + (1 - (y - lo) / (hi - lo)) * (H - padT - padB)
      const poly = list.map((p) => px(p.x).toFixed(1) + ',' + py(p.y).toFixed(1)).join(' ')
      return {
        W, H, left: padL, right: W - padR, top: padT, bottom: H - padB,
        min, max, span: rawSpan,
        poly,
        minDot: { x: px(minAt.x), y: py(minAt.y) },
        maxDot: { x: px(maxAt.x), y: py(maxAt.y) },
        yMin: py(min),
        yMax: py(max),
      }
    }

    // 云端 1 分钟心率 → 图表点。后端给的是 [["HH:MM", bpm], …]，
    // x 取「当天第几分钟」，这样一天的点天然按时间排好、不需要再排序。
    function dayHrToPoints(points) {
      const out = []
      const list = Array.isArray(points) ? points : []
      for (let i = 0; i < list.length; i += 1) {
        const p = list[i]
        if (!Array.isArray(p)) continue
        const bpm = asNum(p[1])
        if (bpm === null || bpm < 25 || bpm > 240) continue
        const m = String(p[0] || '').match(/^(\d{1,2}):(\d{1,2})$/)
        if (!m) continue
        out.push({ x: Number(m[1]) * 60 + Number(m[2]), y: bpm })
      }
      return out
    }

    /* ---- 导出：全部在浏览器本地拼，不经过后端、不上传 ---- */

    /** 按 RFC 4180 拼 CSV：含逗号 / 引号 / 换行的字段加引号并转义。 */
    function toCsv(rows) {
      return rows.map((r) => r.map((v) => {
        const s = v === null || v === undefined ? '' : String(v)
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
      }).join(',')).join('\r\n')
    }

    /** 触发一次本地下载；无 document（单测环境）时安静返回 false。 */
    function downloadText(filename, text, mime) {
      try {
        if (typeof document === 'undefined' || typeof Blob === 'undefined') return false
        // 加 BOM：Excel 打开中文列名不会乱码。
        const blob = new Blob(['\ufeff' + text], { type: (mime || 'text/csv') + ';charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        a.rel = 'noopener'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        setTimeout(() => { try { URL.revokeObjectURL(url) } catch (e) { /* 忽略 */ } }, 4000)
        return true
      } catch (e) {
        return false
      }
    }

    /**
     * 这一天 → CSV。心率与睡眠混在一张表里，用 kind 列区分，方便直接透视。
     * 列：kind / time / value / unit / extra
     */
    function dayCsv(day, date) {
      const rows = [['kind', 'time', 'value', 'unit', 'extra']]
      const hr = day && day.hr && Array.isArray(day.hr.points) ? day.hr.points : []
      for (let i = 0; i < hr.length; i += 1) {
        const p = hr[i]
        if (!Array.isArray(p)) continue
        const t = String(p[0] || '').trim()
        // 时间不可解析的行不导出（同日多天拼一起时会脏）；数值本身不改，保持原始。
        if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) continue
        rows.push(['heart_rate_1min', date + ' ' + t, asNum(p[1]), 'bpm', ''])
      }
      const stages = day && Array.isArray(day.sleep_stages) ? day.sleep_stages : []
      for (let i = 0; i < stages.length; i += 1) {
        const s = stages[i] || {}
        const sec = asNum(s.seconds)
        if (sec === null) continue
        rows.push(['sleep_stage', String(s.start || ''), String(s.state || ''), 'second', sec])
      }
      return toCsv(rows)
    }

    /**
     * 记录表 → CSV（当前筛选结果）。全部在本地拼，不请求后端。
     * 列：date / time / type / distance_km / duration_s / pace_s_per_km / avg_hr / max_hr
     * 数值保持原始单位（公里、秒、秒/公里、bpm），便于之后再换算。
     */
    function recordsCsv(list) {
      const rows = [['date', 'time', 'type', 'distance_km', 'duration_s', 'pace_s_per_km', 'avg_hr', 'max_hr']]
      const arr = Array.isArray(list) ? list : []
      for (let i = 0; i < arr.length; i += 1) {
        const a = arr[i] || {}
        rows.push([
          String(a.date || ''), String(a.time || ''), typeLabel(a.type),
          asNum(a.distance_km), asNum(a.duration_s), asNum(a.pace_s_per_km),
          asNum(a.avg_hr), asNum(a.max_hr),
        ])
      }
      return toCsv(rows)
    }

    // 睡眠分期的颜色：深睡深蓝、浅睡浅蓝、REM 紫、清醒橙。
    // 深浅顺序是刻意的 —— 深睡最暗，一眼能看出前半夜那段密集深蓝。
    const SLEEP_COLOR = { 深睡: '#3b5bdb', 浅睡: '#748ffc', REM: '#9775fa', 清醒: '#f0a03a' }
    const SLEEP_ORDER = ['深睡', '浅睡', 'REM', '清醒']

    function parseClock(s) {
      const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/)
      if (!m) return null
      return {
        day: m[1] + '-' + m[2] + '-' + m[3],
        min: Number(m[4]) * 60 + Number(m[5]) + Number(m[6] || 0) / 60,
      }
    }

    // 日期 → 自 1970 起的天数。用来把「跨零点」的分期放到同一条时间轴上：
    // 只比 HH:MM 会把次日 00:10 当成「比 23:40 更早」，整晚色带就塌成一条缝。
    function dayIndex(day) {
      const m = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!m) return null
      return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000)
    }

    // 睡眠分期 → 时间轴色带。用真实钟点定位（不是等宽排列），
    // 跨零点的段按「绝对天数 × 1440 + 分钟」归一，因此前半夜不会挤在最左边。
    function stageTimeline(stages) {
      const list = Array.isArray(stages) ? stages : []
      const parsed = []
      for (let i = 0; i < list.length; i += 1) {
        const s = list[i] || {}
        const sec = asNum(s.seconds)
        const a = parseClock(s.start)
        const b = parseClock(s.end)
        if (!a || !b || sec === null || sec <= 0) continue
        parsed.push({ a, b, sec, state: String(s.state || '') })
      }
      if (!parsed.length) return null
      const baseIdx = dayIndex(parsed[0].a.day)
      if (baseIdx === null) return null

      const segs = []
      let totalSec = 0
      const byState = {}
      for (let i = 0; i < parsed.length; i += 1) {
        const p = parsed[i]
        const ai = dayIndex(p.a.day)
        const bi = dayIndex(p.b.day)
        if (ai === null || bi === null) continue
        const startMin = (ai - baseIdx) * 1440 + p.a.min
        let endMin = (bi - baseIdx) * 1440 + p.b.min
        if (endMin <= startMin) endMin = startMin + p.sec / 60
        segs.push({ startMin, endMin, state: p.state, color: SLEEP_COLOR[p.state] || C.line })
        totalSec += p.sec
        byState[p.state] = (byState[p.state] || 0) + p.sec
      }
      if (!segs.length) return null

      const lo = Math.min.apply(null, segs.map((x) => x.startMin))
      const hi = Math.max.apply(null, segs.map((x) => x.endMin))
      const span = hi - lo || 1
      const items = segs.map((x) => ({
        state: x.state,
        color: x.color,
        left: (100 * (x.startMin - lo)) / span,
        width: Math.max(0.15, (100 * (x.endMin - x.startMin)) / span),
        title: x.state + ' · ' + Math.round(x.endMin - x.startMin) + ' 分钟',
      }))
      const legend = SLEEP_ORDER.filter((k) => byState[k]).map((k) => ({
        state: k,
        color: SLEEP_COLOR[k],
        min: Math.round(byState[k] / 60),
        pct: totalSec ? Math.round((1000 * byState[k]) / totalSec) / 10 : 0,
      }))
      return {
        items,
        legend,
        total_min: Math.round(totalSec / 60),
        from: lo,
        to: hi,
        clock: [clockLabel(lo), clockLabel(hi)],
      }
    }

    function clockLabel(min) {
      const m = ((Math.round(min) % 1440) + 1440) % 1440
      return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60)
    }

    // 每公里分段 → 卡片数据（纯函数，便于自测）。
    // pace_s 是秒/公里；宽度按「快慢区间」映射到 16–100%，让视觉上能一眼看出快慢。
    function splitsSummary(splits) {
      const sp = (Array.isArray(splits) ? splits : []).filter((s) => s && Number.isFinite(s.km))
      if (!sp.length) return null
      const full = sp.filter((s) => !s.partial && Number.isFinite(s.pace_s) && s.pace_s > 0)
      let fast = null
      let slow = null
      if (full.length) {
        fast = full.reduce((a, b) => (a.pace_s <= b.pace_s ? a : b))
        slow = full.reduce((a, b) => (a.pace_s >= b.pace_s ? a : b))
      }
      const span = fast && slow ? Math.max(1, slow.pace_s - fast.pace_s) : 1
      const cards = sp.map((s) => {
        const ok = Number.isFinite(s.pace_s) && s.pace_s > 0
        const width = ok && fast && slow
          ? Math.round(Math.max(10, Math.min(100, (slow.pace_s - s.pace_s) / span * 84 + 16))) : 16
        return {
          label: s.partial ? s.km + ' km' : 'km ' + s.km,
          pace: ok ? fmtPace(s.pace_s) : '—',
          hr: s.hr ? s.hr + ' bpm' : '无心率',
          width,
          title: '第 ' + s.km + ' 公里：' + (ok ? fmtPace(s.pace_s) + '/km' : '无配速')
            + (s.hr ? '，均心 ' + s.hr + ' bpm' : '')
            + (s.hr_n ? '（' + s.hr_n + ' 个 1 分钟点）' : '')
            + (s.partial ? '，末段不足 1 公里' : ''),
        }
      })
      return { n: sp.length, fast, slow, cards }
    }

    // 坡度配色：上坡暖色、下坡冷色，按百分比加深。绿=平、黄=1–3%、橙=3–6%、红>6%。
    function gradeTone(g) {
      if (!Number.isFinite(g)) return '#6b7280'
      if (g >= 6) return '#dc2626'
      if (g >= 3) return '#f97316'
      if (g >= 1) return '#f59e0b'
      if (g > -1) return '#22c55e'
      if (g > -3) return '#14b8a6'
      if (g > -6) return '#0ea5e9'
      return '#2563eb'
    }

    // 等效平地配速（GAP）：把每公里的坡度换算成等量的平路距离，再重算配速。
    // 用 Minetti (2002) 的跑步能量代价曲线 Cr(i)（J/kg/m，i 为坡度小数）：
    //   Cr = 155.4i⁵ − 30.4i⁴ − 43.3i³ + 46.3i² + 19.5i + 3.6，平路 Cr(0) = 3.6
    // 上坡 1 km 按 Cr(i)/3.6 折算成 >1 km 的等效平地距离，下坡反过来；GAP = Σsec / Σ等效km。
    // 为什么不用「每爬升 100 m 加 1 km」这类经验折算：那个只对上坡成立，下坡会被算成免费，
    // 而实际上 −6% 左右最省、更陡反而更费（曲线本身能表达这件事）。
    function gapModel(gps) {
      const list = (gps && Array.isArray(gps.km_profile)) ? gps.km_profile : []
      let sec = 0
      let eq = 0
      let n = 0
      let climb = 0
      list.forEach((p) => {
        const s = Number(p.sec)
        const g = Number(p.grade_pct)
        if (!(s > 0) || !Number.isFinite(g)) return
        const i = Math.max(-0.303, Math.min(0.303, g / 100))   // 曲线定义域
        const cr = 155.4 * Math.pow(i, 5) - 30.4 * Math.pow(i, 4) - 43.3 * Math.pow(i, 3)
          + 46.3 * Math.pow(i, 2) + 19.5 * i + 3.6
        sec += s
        eq += cr / 3.6
        n += 1
        climb += Math.max(0, Number(p.net_m) || 0)
      })
      if (!n || !(eq > 0) || !(sec > 0)) return { ok: false }
      return {
        ok: true,
        n,
        gapSec: sec / eq,          // 等效平地配速（秒/公里）
        realSec: sec / n,          // 实际平均配速（秒/公里）
        factor: eq / n,            // 平均折算系数：>1 说明地形比平路费
        climb: Math.round(climb),
        flatEquivKm: eq,
      }
    }

    // 每公里海拔剖面 → SVG 几何（纯函数，验收脚本直接调 window.__mifitPure）。
    // 输入是 /activity 的 gps.km_profile：[{km, sec, ele_start, ele_end, net_m, grade_pct}]
    // 输出：台阶式轮廓（每公里从 ele_start 走到 ele_end）、坡度色带、里程刻度。
    // ---- 训练模型：周量 / 负荷比 ACWR / 强度分布 ----
// 口径参考（2026-12 调研的三个同类项目）：
//   mbarberis99/my-week-os（Garmin 数据算 ACWR 与 readiness）
//   GuillermoMorfin/strava-dashboard（心率区、80/20、ACWR）
//   Konano/mi-fitness-data-viz（小米导出 → 年度/周度汇总）
// 这里不自己造负荷分：小米每条运动自带 train_load（0–100+，按心率区间与时长加权），
// 直接拿它做「7 天总量 / 28 天日均」，与 ACWR 的原始定义（acute : chronic）同构。
const ZONE_ORDER = ['warmup', 'fatburn', 'aerobic', 'anaerobic', 'extreme']

function dayIndex(dateStr, today) {
  const a = Date.parse(String(dateStr) + 'T00:00:00Z')
  const b = Date.parse(String(today) + 'T00:00:00Z')
  if (!isFinite(a) || !isFinite(b)) return null
  return Math.round((b - a) / 86400000)
}

/* 状态分带：把 form = CTL − ATL 映射到五档。
   阈值 −30 / −10 / 5 / 25 取自 Elevate 的 TrainingZone（Elevate 与 GoldenCheetah 都把
   CTL 常数 42、ATL 常数 7 作为默认，TSB = CTL − ATL，所以同一套阈值可以直接复用）。
   ≤ −30 过度负荷 · ≤ −10 最佳 · ≤ 5 中性 · ≤ 25 新鲜 · > 25 减量过多 */
function formZoneOf(form) {
  const f = Number(form) || 0
  if (f <= -30) return { id: 'overload', label: '过度负荷', tone: 'danger', hint: '连续高负荷，先减量再谈进步' }
  if (f <= -10) return { id: 'optimal', label: '最佳区间', tone: 'ok', hint: '带着一点疲劳训练，比赛期常见的甜点区' }
  if (f <= 5) return { id: 'neutral', label: '中性', tone: 'muted', hint: '疲劳已消化大半，日常训练区' }
  if (f <= 25) return { id: 'fresh', label: '新鲜', tone: 'ok', hint: '休息足够，适合测成绩或比赛' }
  return { id: 'transition', label: '减量过多', tone: 'warn', hint: '停练太久，体能正在往下掉' }
}

// —— 负荷口径（可切换）——
// 小米的 train_load 是黑盒（按心率区间 × 时长加权）；另外给两种公开口径，便于和别的工具对数：
//   trimp = Banister：分钟 × ΔHR × 0.64·e^(1.92·ΔHR)，ΔHR=(avgHR−HRrest)/(HRmax−HRrest)
//   rtss  = 小时 × IF² × 100，IF = 阈值配速 ÷ 实际配速（阈值配速用近期最快 5km+ 的配速估）
// 口径只影响聚合与曲线，不改云端数据；缺输入的记录退回小米值并标注。
const LOAD_METRICS = [
  { id: 'mi', label: '小米', hint: '直接用小米运动健康自带的 train_load（0–100+）' },
  { id: 'trimp', label: 'TRIMP', hint: 'Banister：分钟 × ΔHR × 0.64·e^(1.92·ΔHR)；ΔHR 用本次平均心率与 (HRmax, HRrest) 推算' },
  { id: 'rtss', label: 'rTSS', hint: '小时 × IF² × 100；IF = 阈值配速 ÷ 实际配速，阈值配速取近期最快 5km+ 的配速' },
]

// 口径参数：HRmax 取记录里出现过的最大值（没有就用 190），HRrest 取 55（公开的成人常见值），
// 阈值配速取近 90 天里 ≥5km 的最快配速（≈ 一小时全力，跑者常用代理）。
function loadProfileOf(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean)
  let hrMax = 0
  let thresholdPace = 0
  list.forEach((a) => {
    const m = Number(a.max_hr) || 0
    if (m > hrMax) hrMax = m
    const km = Number(a.distance_km) || 0
    const pace = Number(a.pace_s_per_km) || 0
    if (km >= 5 && pace > 0 && (thresholdPace === 0 || pace < thresholdPace)) thresholdPace = pace
  })
  return { hrMax: hrMax > 120 ? hrMax : 190, hrRest: 55, thresholdPace: thresholdPace || 300 }
}

function loadOf(a, kind, prof) {
  const mi = a ? (Number(a.train_load) || 0) : 0
  const p = prof || { hrMax: 190, hrRest: 55, thresholdPace: 300 }
  if (kind === 'trimp') {
    const dur = Number(a && a.duration_s) || 0
    const hr = Number(a && a.avg_hr) || 0
    const span = p.hrMax - p.hrRest
    if (!dur || !hr || span <= 10) return mi
    const d = Math.min(1, Math.max(0, (hr - p.hrRest) / span))
    return Math.round((dur / 60) * d * 0.64 * Math.exp(1.92 * d))
  }
  if (kind === 'rtss') {
    const dur = Number(a && a.duration_s) || 0
    const pace = Number(a && a.pace_s_per_km) || 0
    if (!dur || !pace || !p.thresholdPace) return mi
    const IF = p.thresholdPace / pace
    return Math.round((dur / 3600) * IF * IF * 100)
  }
  return mi
}

// 返回新数组：train_load 换成所选口径的值，另带 load_kind 供 UI 标注来源。
function withLoadMetric(rows, kind, prof) {
  const k = kind === 'trimp' || kind === 'rtss' ? kind : 'mi'
  if (k === 'mi') return Array.isArray(rows) ? rows : []
  return (Array.isArray(rows) ? rows : []).map((a) => Object.assign({}, a, {
    train_load: loadOf(a, k, prof),
    load_kind: k,
  }))
}

// 有氧解耦（Pa:Hr，Friel）：把一次课按时间对半分，比较两半的「心率 ÷ 速度」比值。
// 用每公里分段近似——splits 里每段距离基本相同，所以速度比 = 段均时长之反比。
// |pct| > 5% 表示后半段明显更「贵」，说明强度高于有氧阈；配速或心率缺失时返回 null。
function decouplingOf(splits) {
  const list = (Array.isArray(splits) ? splits : [])
    .filter((s) => s && Number(s.sec) > 0 && Number(s.avg_hr) > 0)
  if (list.length < 4) return null
  const half = Math.floor(list.length / 2)
  const a1 = list.slice(0, half)
  const a2 = list.slice(list.length - half)
  const mean = (arr, f) => arr.reduce((s, x) => s + Number(f(x)), 0) / arr.length
  const hr1 = mean(a1, (x) => x.avg_hr)
  const hr2 = mean(a2, (x) => x.avg_hr)
  const p1 = mean(a1, (x) => x.sec)
  const p2 = mean(a2, (x) => x.sec)
  if (!hr1 || !hr2 || !p1 || !p2) return null
  // 心率 ÷ 速度 = 心率 × 配速（配速越大速度越小）
  const pct = ((hr2 * p2) / (hr1 * p1) - 1) * 100
  const clamped = Math.max(-30, Math.min(30, pct))
  return {
    pct: Math.round(clamped * 10) / 10,
    verdict: clamped > 5 ? '高于有氧阈' : clamped > 3 ? '临界' : '有氧内',
    tone: clamped > 5 ? 'warn' : clamped > 3 ? 'muted' : 'ok',
    n: list.length,
  }
}

function trainingModel(acts, opts) {
  const o = opts || {}
  const now = o.today ? new Date(o.today) : new Date()
  const today = o.today || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10)
  const target = Array.isArray(o.target) && o.target.length === 2 ? o.target : [30, 40]
  const list = (Array.isArray(acts) ? acts : []).filter((a) => a && a.date && dayIndex(a.date, today) !== null)

  const pick = (from, to) => list.filter((a) => {
    const k = dayIndex(a.date, today)
    return k >= from && k < to
  })
  const sum = (arr, f) => arr.reduce((acc, a) => acc + (Number(f(a)) || 0), 0)

  const w = pick(0, 7)
  const m28 = pick(0, 28)
  const km = sum(w, (a) => a.distance_km)
  const load = sum(w, (a) => a.train_load)
  const load28 = sum(m28, (a) => a.train_load)

  // 前四完整周（不含本周）：周一起算太麻烦，直接用 7 天滑窗，和用户「近四周」的直觉一致
  const prev = []
  for (let i = 1; i <= 4; i++) {
    const seg = pick(i * 7, (i + 1) * 7)
    prev.push({ km: sum(seg, (a) => a.distance_km), load: sum(seg, (a) => a.train_load), n: seg.length })
  }
  const avgKm = prev.reduce((acc, p) => acc + p.km, 0) / 4
  const avgLoad = prev.reduce((acc, p) => acc + p.load, 0) / 4

  // ACWR：28 天窗口里若不足 21 天有数据，比例会虚高，直接标「样本不足」
  const acwr = load28 > 0 ? load / (load28 / 4) : null
  const enough = m28.length >= 6

  // 强度分布：小米五个区间里前三档算低强度（≈到有氧阈），后两档算高强度
  const zoneSec = (k) => sum(w, (a) => ((a.zones || {})[k] || 0))
  const lowSec = zoneSec('warmup') + zoneSec('fatburn') + zoneSec('aerobic')
  const highSec = zoneSec('anaerobic') + zoneSec('extreme')
  const totalSec = lowSec + highSec
  const highPct = totalSec > 0 ? Math.round((highSec / totalSec) * 100) : null

  // 最近一次
  const sorted = list.slice().sort((a, b) => String(b.date + (b.time || '')).localeCompare(String(a.date + (a.time || ''))))
  const last = sorted[0] || null
  let streak = 0
  {
    const days = new Set(list.map((a) => a.date))
    const dayOf = (i) => new Date(Date.parse(today + 'T00:00:00Z') - i * 86400000).toISOString().slice(0, 10)
    // 今天还没跑不算断：从今天或昨天起，往回数连续的天
    let start = days.has(dayOf(0)) ? 0 : 1
    if (days.has(dayOf(start))) {
      for (let i = start; i < 60; i++) {
        if (!days.has(dayOf(i))) break
        streak++
      }
    }
  }

  const flags = []
  if (acwr !== null && enough) {
    if (acwr > 1.5) flags.push({ tone: 'err', text: '负荷比 ' + acwr.toFixed(2) + ' 超过 1.5：这周是近四周均值的 1.5 倍以上，先别再加速，把下周压回 0.8–1.3。' })
    else if (acwr > 1.3) flags.push({ tone: 'warn', text: '负荷比 ' + acwr.toFixed(2) + ' 偏高（舒适区 0.8–1.3），注意睡眠与晨脉。' })
    else if (acwr < 0.8) flags.push({ tone: 'warn', text: '负荷比 ' + acwr.toFixed(2) + ' 偏低，属于减量周；若本来不是减量周，说明漏跑或漏同步。' })
  }
  if (km < target[0] * 0.6) flags.push({ tone: 'warn', text: '本周 ' + km.toFixed(1) + ' km，不到目标下限 ' + target[0] + ' km 的 60%。' })
  if (highPct !== null && highPct > 30) flags.push({ tone: 'warn', text: '高强度占 ' + highPct + '%（80/20 目标 ≤20%），强度堆在同一个方向上了。' })

  // 最近 8 个 7 天窗口的跑量（从旧到新），柱高按最大值归一
  const weeks = []
  for (let i = 7; i >= 0; i--) {
    const seg = pick(i * 7, (i + 1) * 7)
    const k = sum(seg, (a) => a.distance_km)
    const from = new Date(Date.parse(today + 'T00:00:00Z') - (i * 7 + 6) * 86400000).toISOString().slice(5, 10)
    weeks.push({ km: k, n: seg.length, now: i === 0, lab: i === 0 ? '本周' : 'W-' + i, label: i === 0 ? '本周' : '截至 ' + from + ' 的一周' })
  }
  const maxKm = weeks.reduce((m, w) => Math.max(m, w.km), 0)
  weeks.forEach((w) => { w.pct = maxKm > 0 ? Math.max(4, Math.round((w.km / maxKm) * 100)) : 0 })

  // 比赛预测（Riegel）：t2 = t1 * (d2/d1)^1.06，取近 90 天每条有效跑的外推最小值
  let race = null
  {
    const targets = [{ k: '5K', d: 5 }, { k: '10K', d: 10 }, { k: '半马', d: 21.0975 }]
    const cands = pick(0, 90).filter((a) => (Number(a.distance_km) || 0) >= 4.5 && (Number(a.duration_s) || 0) >= 600)
    if (cands.length) {
      const best = {}
      cands.forEach((a) => {
        const d = Number(a.distance_km)
        const t = Number(a.duration_s)
        targets.forEach((tg) => {
          const pred = t * Math.pow(tg.d / d, 1.06)
          if (!best[tg.k] || pred < best[tg.k].s) best[tg.k] = { s: pred, from: a }
        })
      })
      const list2 = targets.filter((tg) => best[tg.k]).map((tg) => ({ k: tg.k, sec: best[tg.k].s, from: best[tg.k].from }))
      const src = cands.slice().sort((a, b) => (Number(b.distance_km) > Number(a.distance_km) ? 1 : -1))[0]
      race = {
        list: list2.map((p) => ({ k: p.k, time: fmtDur(p.sec) })),
        from: src.date.slice(5) + ' ' + Number(src.distance_km).toFixed(1) + ' km ' + fmtDur(src.duration_s),
      }
    }
  }

  const inMonth = list.filter((a) => String(a.date).slice(0, 7) === today.slice(0, 7))
  const inYear = list.filter((a) => String(a.date).slice(0, 4) === today.slice(0, 4))
  const totals = {
    month: { km: sum(inMonth, (a) => a.distance_km), n: inMonth.length },
    year: { km: sum(inYear, (a) => a.distance_km), n: inYear.length },
  }

  // 体能与疲劳：按天把训练负荷做指数衰减（Strava 的 Fitness & Freshness 用同一套口径）。
  // CTL 时间常数 42 天 = 长期体能，ATL 7 天 = 短期疲劳，两者之差即「状态」；
  // 逐日递推而不是取平均，才会像曲线那样缓升缓降。
  // 预热：只跑 84 天会让第一天从 0 起算，长期训练的体能被系统性低估（Elevate/GC 都是
  // 用自己的全部历史做递推）。这里从最早的记录开始算，最多回溯 365 天，只截最后 84 天给图。
  const fitDays = 84
  const loadByDay = {}
  list.forEach((a) => {
    const d = Number(a.train_load) || 0
    loadByDay[a.date] = (loadByDay[a.date] || 0) + d
  })
  const dayKey = (i) => new Date(Date.parse(today + 'T00:00:00Z') - i * 86400000).toISOString().slice(0, 10)
  let oldest = 0
  list.forEach((a) => {
    const idx = dayIndex(a.date, today)
    if (idx !== null && idx > oldest) oldest = idx
  })
  const warmDays = Math.min(365, Math.max(fitDays, oldest + 1))
  let ctlRun = 0
  let atlRun = 0
  const ctlAll = []
  const atlAll = []
  // 增益用 1−e^(−1/T) 而不是 1/T：Elevate（fitness.service.ts）与 GoldenCheetah（PMCData.cpp）
  // 都是这个形式，单步差 1.2%，连续递推会放大成可见差异——同口径才方便和别的工具对数。
  const K_CTL = 1 - Math.exp(-1 / 42)
  const K_ATL = 1 - Math.exp(-1 / 7)
  for (let i = warmDays - 1; i >= 0; i--) {
    const d = loadByDay[dayKey(i)] || 0
    ctlRun += (d - ctlRun) * K_CTL
    atlRun += (d - atlRun) * K_ATL
    ctlAll.push(ctlRun)
    atlAll.push(atlRun)
  }
  // 展示窗口：有记录以来（至少 28 天、最多 84 天）。数据只有一个月时，
  // 强行画 84 天会有大半张图贴在 0 上——那不是信息，是空白。
  const spanDays = Math.min(fitDays, Math.max(28, oldest + 1))
  const ctlArr = ctlAll.slice(-spanDays)
  const atlArr = atlAll.slice(-spanDays)
  const form = ctlRun - atlRun

  // 荷升（ramp rate）：7 天内 CTL 的净变化。业界常用「每周不超过 5–8 点」当加量红线，
  // 这里只报数并标方向，不替用户下结论。
  const ramp7 = ctlArr.length > 7 ? ctlRun - ctlArr[ctlArr.length - 8] : null

  // 单调性 / 压力（Foster）：把最近 7 天的日负荷做「均值 ÷ 标准差」，
  // 再乘周负荷得到 strain。同样是「量够但每天都一样」的报警器。
  const last7 = []
  for (let i = 6; i >= 0; i--) last7.push(loadByDay[dayKey(i)] || 0)
  const l7mean = last7.reduce((s, v) => s + v, 0) / 7
  const l7var = last7.reduce((s, v) => s + (v - l7mean) ** 2, 0) / 7
  const l7sd = Math.sqrt(l7var)
  const monotony = l7sd < 0.5 ? null : l7mean / l7sd
  const strain = monotony === null ? null : l7mean * 7 * monotony

  // 状态分带（阈值取自 Elevate 的 TrainingZone，与 GoldenCheetah 的 TSB 同义）
  const formZone = formZoneOf(form)

  const fit = {
    ctl: ctlArr,
    atl: atlArr,
    ctlNow: ctlRun,
    atlNow: atlRun,
    form,
    formZone,
    ramp7,
    monotony,
    strain,
    span: spanDays,
    label: formZone.label,
    labelHint: formZone.hint,
  }

  // 两条「加量节奏」告警，只在越界时出现，正常时不打扰。
  if (ramp7 !== null && ramp7 > 8) {
    flags.push({ tone: 'warn', text: '体能 7 天涨了 ' + ramp7.toFixed(1) + ' 点（常见红线 +5～8）：加量偏快，下一周建议压平。' })
  }
  if (monotony !== null && monotony > 2.5) {
    flags.push({ tone: 'warn', text: '近 7 天单调性 ' + monotony.toFixed(1) + '（>2.5 偏高）：每天负荷太接近，安排一次明确的轻/重对比更好。' })
  }

  return {
    ok: list.length > 0,
    fit,
    weeks,
    totals,
    race,
    today,
    n: list.length,
    w: { km, load, n: w.length, sec: sum(w, (a) => a.duration_s) },
    prev,
    avgKm,
    avgLoad,
    acwr,
    acwrKnown: enough,
    lowSec,
    highSec,
    highPct,
    streak,
    last,
    target,
    flags,
  }
}

/* 体能/疲劳双曲线：两条指数衰减（42 天 / 7 天）画在同一张 56px 高的折线图上。
   实线是体能（CTL），虚线是疲劳（ATL）；疲劳线冲到体能线之上，通常意味着最近加量偏快。 */
function dualTrend(ctl, atl, opts) {
  const o = opts || {}
  const W = o.w || 320
  const H = o.h || 56
  const pad = 3
  const bandH = 4
  const bandGap = 3
  const plotH = H - pad * 2 - bandH - bandGap
  const a = Array.isArray(ctl) ? ctl : []
  const b = Array.isArray(atl) ? atl : []
  if (a.length < 2 || b.length < 2) return null
  const all = a.concat(b)
  const max = Math.max.apply(null, all.concat([1]))
  const min = Math.min.apply(null, all.concat([0]))
  const span = max - min || 1
  const px = (i, n) => pad + (i / Math.max(1, n - 1)) * (W - pad * 2)
  // 曲线区域给底部色带让出 bandH + bandGap，避免零负荷那段正好被色带盖住
  const py = (v) => pad + plotH - ((v - min) / span) * plotH
  const poly = (arr) => arr.map((v, i) => px(i, arr.length).toFixed(1) + ',' + py(v).toFixed(1)).join(' ')
  // 状态色带：把每天 form = CTL − ATL 落在哪一档画成一条 4px 的彩带（Elevate 用它标 zone）。
  // 与两条曲线共用 x 轴，回答「这段时间是新鲜、最佳，还是已经过度负荷」。
  const zoneColor = (f) => (f <= -30 ? C.err : f <= -10 ? C.ok : f <= 5 ? C.faint : f <= 25 ? C.ok : C.warn)
  const n = Math.min(a.length, b.length)
  const colW = (W - pad * 2) / Math.max(1, n)
  const bandCells = []
  for (let i = 0; i < n; i++) {
    bandCells.push(h('rect', {
      key: i,
      x: (pad + i * colW).toFixed(2),
      y: H - pad - bandH,
      width: Math.max(1, colW + 0.4).toFixed(2),
      height: bandH,
      rx: 0.5,
      fill: zoneColor(a[i] - b[i]),
      opacity: 0.8,
    }))
  }
  return h('svg', {
    viewBox: '0 0 ' + W + ' ' + H,
    // width/height 属性决定内在比例（缺了这两个，Chromium 会给零高度，下面的标签会压到曲线上）
    width: W,
    height: H,
    role: 'img',
    'aria-label': o.aria || '体能与疲劳曲线',
    className: 'mf-trend',
    // 窄面板铺满，宽面板最多长到自然宽 W 并居中：超过自然宽会等比放大，10px 轴标会变成 20px
    style: { display: 'block', width: '100%', maxWidth: W, height: 'auto', aspectRatio: W + ' / ' + H, margin: '0 auto' },
  },
    h('g', null, bandCells),
    h('polyline', { points: poly(b), fill: 'none', stroke: C.faint, strokeWidth: 1.4, strokeDasharray: '3 3' }),
    h('polyline', { points: poly(a), fill: 'none', stroke: C.accentLine, strokeWidth: 2, strokeLinejoin: 'round' }))
}

const PANEL_MAX_W = 720

/* 历史模型：近 12 周日历热力格 + 本周 vs 上周 + 个人最佳。
   参考 Strava / Garmin Connect 的「活动日历 + 个人纪录」两块，口径写在每个 tooltip 里。 */
function historyModel(acts, opts) {
  const o = opts || {}
  const now = o.today ? new Date(o.today) : new Date()
  const today = o.today || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10)
  const list = (Array.isArray(acts) ? acts : []).filter((a) => a && a.date && dayIndex(a.date, today) !== null)

  const byDay = {}
  list.forEach((a) => {
    const c = byDay[a.date] || (byDay[a.date] = { km: 0, load: 0, sec: 0, n: 0 })
    c.km += Number(a.distance_km) || 0
    c.load += Number(a.train_load) || 0
    c.sec += Number(a.duration_s) || 0
    c.n++
  })

  // 热力格：12 周 × 7 天，列=周（左旧右新），行=周一…周日
  const weeks = 12
  const todayDate = new Date(today + 'T00:00:00Z')
  const dow = (todayDate.getUTCDay() + 6) % 7
  const startMs = todayDate.getTime() - (dow + (weeks - 1) * 7) * 86400000
  let maxLoad = 0
  const heat = []
  for (let w = 0; w < weeks; w++) {
    const col = []
    for (let d = 0; d < 7; d++) {
      const iso = new Date(startMs + (w * 7 + d) * 86400000).toISOString().slice(0, 10)
      const c = byDay[iso]
      if (c) maxLoad = Math.max(maxLoad, c.load)
      col.push({
        date: iso,
        load: c ? c.load : 0,
        km: c ? c.km : 0,
        sec: c ? c.sec : 0,
        n: c ? c.n : 0,
        today: iso === today,
        future: iso > today,
      })
    }
    heat.push(col)
  }
  heat.forEach((col) => col.forEach((c) => {
    c.level = !c.load ? 0 : Math.min(4, Math.max(1, Math.ceil((c.load / (maxLoad || 1)) * 4)))
  }))

  // 本周 vs 上周：和 trainingModel 一样用 7 天滑窗，避免「周一起算」的歧义
  const win = (from, to) => list.filter((a) => { const k = dayIndex(a.date, today); return k >= from && k < to })
  const agg = (arr) => ({
    n: arr.length,
    km: arr.reduce((s, a) => s + (Number(a.distance_km) || 0), 0),
    sec: arr.reduce((s, a) => s + (Number(a.duration_s) || 0), 0),
    load: arr.reduce((s, a) => s + (Number(a.train_load) || 0), 0),
  })
  const cmp = { now: agg(win(0, 7)), prev: agg(win(7, 14)) }

  // 个人最佳（本地全部历史；不是分段纪录，tooltip 里写明）
  const pb = []
  const withDist = list.filter((a) => Number(a.distance_km) > 0)
  if (withDist.length) {
    const x = withDist.slice().sort((a, b) => Number(b.distance_km) - Number(a.distance_km))[0]
    pb.push({ k: '最长距离', v: Number(x.distance_km).toFixed(2) + ' km', sub: x.date.slice(5) + ' · ' + Number(x.distance_km).toFixed(1) + ' km ' + fmtDur(x.duration_s) })
  }
  const withDur = list.filter((a) => Number(a.duration_s) > 0)
  if (withDur.length) {
    const x = withDur.slice().sort((a, b) => Number(b.duration_s) - Number(a.duration_s))[0]
    pb.push({ k: '最长时长', v: fmtDur(x.duration_s), sub: x.date.slice(5) + ' · ' + Number(x.distance_km || 0).toFixed(1) + ' km' })
  }
  const paceable = list.filter((a) => Number(a.distance_km) >= 5 && Number(a.duration_s) > 0)
  if (paceable.length) {
    const x = paceable.slice().sort((a, b) => (Number(a.duration_s) / Number(a.distance_km)) - (Number(b.duration_s) / Number(b.distance_km)))[0]
    pb.push({ k: '最快配速', v: fmtDur(Number(x.duration_s) / Number(x.distance_km)) + '/km', sub: x.date.slice(5) + ' · ' + Number(x.distance_km).toFixed(1) + ' km（≥5 km）' })
  }
  const withLoad = list.filter((a) => Number(a.train_load) > 0)
  if (withLoad.length) {
    const x = withLoad.slice().sort((a, b) => Number(b.train_load) - Number(a.train_load))[0]
    pb.push({ k: '单次负荷', v: String(Math.round(x.train_load)), sub: x.date.slice(5) + ' · ' + fmtDur(x.duration_s) })
  }
  return { ok: list.length > 0, heat, cmp, pb, today, maxLoad, weeks }
}

function fmtHours(sec) {
  const h = sec / 3600
  if (!h) return '0'
  return h >= 10 ? String(Math.round(h)) : h.toFixed(1)
}

function kmProfileModel(gps, opts) {
      const o = opts || {}
      const W = o.w || 640
      const H = o.h || 60
      const list = (gps && Array.isArray(gps.km_profile) ? gps.km_profile : [])
        .filter((p) => p && Number.isFinite(p.km) && Number.isFinite(p.ele_start) && Number.isFinite(p.ele_end))
        .sort((a, b) => a.km - b.km)
      if (!list.length) return { ok: false, reason: '这次没有逐公里海拔数据' }
      const n = list.length
      const padT = 7
      const padB = 3
      let lo = Infinity
      let hi = -Infinity
      for (const p of list) {
        lo = Math.min(lo, p.ele_start, p.ele_end)
        hi = Math.max(hi, p.ele_start, p.ele_end)
      }
      const span = Math.max(1, hi - lo)
      const bw = W / n
      const y = (v) => padT + (1 - (v - lo) / span) * (H - padT - padB)
      // 每公里的 ele_start/ele_end 各自套了一小时级别的平滑窗，相邻两段在接缝处会差几米；
      // 直接首尾相连会画出一串假悬崖（平坦路线尤其明显）。接缝取两侧均值，轮廓就连成一条线。
      const joints = []
      for (let i = 0; i < n; i += 1) {
        const p = list[i]
        const left = i === 0 ? p.ele_start : (list[i - 1].ele_end + p.ele_start) / 2
        if (i === 0) joints.push(left)
        joints.push(i === n - 1 ? p.ele_end : (p.ele_end + list[i + 1].ele_start) / 2)
      }
      const pts = joints.map((v, i) => [i * bw, y(v)])
      let maxGrade = null
      let minGrade = null
      const bars = list.map((p, i) => {
        const x0 = i * bw
        const g = Number.isFinite(p.grade_pct) ? p.grade_pct : null
        if (g !== null) {
          maxGrade = maxGrade === null ? g : Math.max(maxGrade, g)
          minGrade = minGrade === null ? g : Math.min(minGrade, g)
        }
        return {
          km: p.km, x: x0, w: Math.max(0.6, bw - 0.6), grade: g, color: gradeTone(g),
          label: '第 ' + p.km + ' 公里：' + (g === null ? '坡度未知' : (g > 0 ? '+' : '') + g.toFixed(1) + '%')
            + '，' + Math.round(p.ele_start) + '→' + Math.round(p.ele_end) + ' m'
            + (Number.isFinite(p.sec) ? '，用时 ' + fmtDur(p.sec) : ''),
        }
      })
      const line = pts.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' ')
      const area = line + ' L' + W.toFixed(1) + ' ' + H + ' L0 ' + H + ' Z'
      const every = n <= 8 ? 1 : n <= 16 ? 2 : Math.ceil(n / 8)
      const tickIdx = []
      for (let i = 0; i < n; i += every) tickIdx.push(i)
      if (tickIdx[tickIdx.length - 1] !== n - 1) tickIdx.push(n - 1)
      // 刻度按真实位置给百分比（不是平均分配），不然「5 km」会印在 4.4 公里那一段下面。
      const ticks = tickIdx.map((i) => ({
        km: list[i].km,
        x: i * bw + bw / 2,
        pct: ((i * bw + bw / 2) / W) * 100,
        first: i === 0,
        last: i === n - 1,
      }))
      return {
        ok: true, w: W, h: H, n, lo, hi, line, area, bars, ticks,
        maxGrade, minGrade, totalKm: list[n - 1].km,
      }
    }

    // GPS 轨迹 → 等比例 SVG 路径。经度按 cos(纬度) 压缩，否则在高纬度会横向拉长。
    // 只画折线，不画地图（离线、不需要任何瓦片请求）。
    function trackPath(points, opts) {
      const o = opts || {}
      const W = o.w || 520
      const H = o.h || 150
      const pad = 6
      const list = (Array.isArray(points) ? points : []).filter(
        (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon)
      )
      if (list.length < 2) return null
      let minLat = Infinity
      let maxLat = -Infinity
      let minLon = Infinity
      let maxLon = -Infinity
      let midLat = 0
      for (let i = 0; i < list.length; i += 1) {
        const p = list[i]
        if (p.lat < minLat) minLat = p.lat
        if (p.lat > maxLat) maxLat = p.lat
        if (p.lon < minLon) minLon = p.lon
        if (p.lon > maxLon) maxLon = p.lon
        midLat += p.lat
      }
      midLat /= list.length
      const kx = Math.cos((midLat * Math.PI) / 180) || 1
      const spanX = (maxLon - minLon) * kx
      const spanY = maxLat - minLat
      if (spanX <= 0 && spanY <= 0) return null
      // 等比缩放：取较大的那一维定比例，保证形状不变形。
      const k = Math.min((W - pad * 2) / (spanX || 1e-9), (H - pad * 2) / (spanY || 1e-9))
      const offX = pad + ((W - pad * 2) - spanX * k) / 2
      const offY = pad + ((H - pad * 2) - spanY * k) / 2
      const px = (lon) => offX + (lon - minLon) * kx * k
      const py = (lat) => offY + (maxLat - lat) * k
      const d = list.map((p, i) => (i ? 'L' : 'M') + px(p.lon).toFixed(1) + ' ' + py(p.lat).toFixed(1)).join(' ')
      return {
        W, H, d,
        start: { x: px(list[0].lon), y: py(list[0].lat) },
        end: { x: px(list[list.length - 1].lon), y: py(list[list.length - 1].lat) },
        n: list.length,
        latSpan: maxLat - minLat,
        lonSpan: maxLon - minLon,
      }
    }

    function shiftDate(date, delta) {
      const m = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!m) return ''
      const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      t.setDate(t.getDate() + delta)
      return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate())
    }

    function errMsg(e) {
      if (!e) return '未知错误'
      return String(e.message || e)
    }

    // ---------------------------------------------------------------- 网络层
    // 后端的错误正文形如 { error: "..." } 或 { desc: "..." }；非 2xx 一律把它抬出来，
    // 不允许只把 "HTTP 500" 甩给用户。

    async function request(path, opts) {
      let res
      try {
        res = await fetch(API + path, Object.assign({ cache: 'no-store' }, opts || {}))
      } catch (e) {
        throw new Error('无法连接本机服务（127.0.0.1:8788），请确认 mifit 服务在运行')
      }
      let text = ''
      try { text = await res.text() } catch (e) { text = '' }
      let data = null
      if (text) {
        try { data = JSON.parse(text) } catch (e) { data = null }
      }
      if (!res.ok) {
        const body = data && (data.desc || data.error || data.message)
        throw new Error(body ? String(body) : '接口 ' + path.split('?')[0] + ' 返回 HTTP ' + res.status)
      }
      if (data === null) throw new Error('接口 ' + path.split('?')[0] + ' 返回的不是 JSON')
      return data
    }
    function get(path) { return request(path) }
    function post(path, body) {
      return request(path, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
    }

    const CSS = `
      /* ══ 设计语言 ══════════════════════════════════════════════════════════
         仪表盘读数（instrument readout）：信息靠字号、字距与细线分隔，
         不靠色块与卡片堆叠。全屏只有一个强调色，用于「当前可操作」的那一处。
         组件只引用 var()，明暗两套主题共用一套结构。 */

      .mifit-root {
        /* 表面：三层，逐级提亮 2–3%，够分辨又不跳 */
        --mf-surface: #101216;
        --mf-surface-2: #171a20;
        --mf-surface-3: #1f232b;
        --mf-text: #eef1f6;
        --mf-text-2: #a8b0bf;
        --mf-text-3: #8a93a4;        /* 4.9:1 on surface —— 小字也达标 */
        --mf-border: rgba(255, 255, 255, .09);
        --mf-border-strong: rgba(255, 255, 255, .17);
        --mf-accent: #ff7a29;
        --mf-on-accent: #190d04;
        --mf-accent-soft: #ffa25c;
        --mf-accent-weak: rgba(255, 122, 41, .14);
        --mf-focus: #9cc0ff;
        --mf-ok: #4ade9f;
        --mf-warn: #f2b13c;
        --mf-err: #ff8080;
        --mf-hover: rgba(255, 255, 255, .05);
        --mf-shade: rgba(255, 255, 255, .022);
      --mf-area: rgba(255, 255, 255, .10);
        --mf-shadow: 0 18px 44px -14px rgba(0, 0, 0, .72), 0 2px 6px rgba(0, 0, 0, .38);
        --mf-shadow-sm: 0 10px 26px -10px rgba(0, 0, 0, .62), 0 1px 3px rgba(0, 0, 0, .3);
        --mf-c-green: #22c55e;
        --mf-c-amber: #f59e0b;
        --mf-c-red: #dc2626;
        --mf-c-cyan: #0ea5e9;
        --mf-c-teal: #14b8a6;
        --mf-c-blue: #60a5fa;
        --mf-r-sm: 6px;
        --mf-r-md: 9px;
        --mf-r-lg: 12px;
        --mf-fs-1: 10.5px;           /* 单位、时间戳 */
        --mf-fs-2: 11.5px;           /* 标签、次级 */
        --mf-fs-3: 12.5px;           /* 正文 */
        --mf-fs-4: 13.5px;           /* 强调、标题 */
        --mf-fs-5: 15px;             /* 读数主值 */
        --mf-track: .08em;           /* 小字统一加字距 */
        color-scheme: dark;
      }
      .mifit-root[data-mifit-theme="light"] {
        --mf-surface: #ffffff;
        --mf-surface-2: #f7f8fa;
        --mf-surface-3: #eef0f4;
        --mf-text: #15181d;
        --mf-text-2: #59616e;
        --mf-text-3: #6b7480;        /* 4.8:1 on white */
        --mf-border: rgba(17, 24, 39, .11);
        --mf-border-strong: rgba(17, 24, 39, .21);
        --mf-accent: #c2410c;
        --mf-on-accent: #ffffff;
        --mf-accent-soft: #e2670f;
        --mf-accent-weak: rgba(194, 65, 12, .09);
        --mf-focus: #2563eb;
        --mf-ok: #0d7f57;
        --mf-warn: #94550a;
        --mf-err: #c02b2b;
        --mf-hover: rgba(17, 24, 39, .04);
        --mf-shade: rgba(17, 24, 39, .018);
      --mf-area: rgba(17, 24, 39, .07);
        --mf-shadow: 0 18px 44px -16px rgba(15, 23, 42, .26), 0 2px 6px rgba(15, 23, 42, .08);
        --mf-shadow-sm: 0 10px 26px -12px rgba(15, 23, 42, .22), 0 1px 3px rgba(15, 23, 42, .07);
        --mf-c-green: #15803d;
        --mf-c-amber: #b45309;
        --mf-c-red: #b91c1c;
        --mf-c-cyan: #0369a1;
        --mf-c-teal: #0f766e;
        --mf-c-blue: #1d4ed8;
        color-scheme: light;
      }

      /* ── 基础 ─────────────────────────────────────────────────────────── */
      .mifit-root, .mifit-root * { box-sizing: border-box; }
      .mifit-root {
        font-family: ui-sans-serif, -apple-system, "Segoe UI", "PingFang SC",
          "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
        font-size: var(--mf-fs-3);
        line-height: 1.5;
        color: var(--mf-text);
        -webkit-font-smoothing: antialiased;
        text-rendering: optimizeLegibility;
      }
      .mifit-root ::selection { background: var(--mf-accent-weak); color: var(--mf-text); }
      .mifit-root button,
      .mifit-root input,
      .mifit-root select { font-family: inherit; color: inherit; }
      .mifit-root :where(button, input, [tabindex]):focus-visible {
        outline: 1px solid var(--mf-focus);
        outline-offset: 2px;
      }
      .mf-num, .mifit-root td, .mf-kpi__value, .mf-kv__v { font-variant-numeric: tabular-nums; }
      .mf-sr {
        position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
        overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
      }
      /* 细滚动条：菜单、面板体、表格共用，颜色来自描边令牌 */
      .mf-menu, .mf-panel__body, .mf-tablewrap { scrollbar-width: thin; scrollbar-color: var(--mf-border-strong) transparent; }
      .mf-menu::-webkit-scrollbar, .mf-panel__body::-webkit-scrollbar, .mf-tablewrap::-webkit-scrollbar { width: 8px; height: 8px; }
      .mf-menu::-webkit-scrollbar-thumb,
      .mf-panel__body::-webkit-scrollbar-thumb,
      .mf-tablewrap::-webkit-scrollbar-thumb {
        background: var(--mf-border-strong); border-radius: 999px;
        border: 2px solid transparent; background-clip: content-box;
      }
      .mf-menu::-webkit-scrollbar-thumb:hover,
      .mf-panel__body::-webkit-scrollbar-thumb:hover,
      .mf-tablewrap::-webkit-scrollbar-thumb:hover { background: var(--mf-text-3); background-clip: content-box; }

      /* 图标：统一 1.5 描边、随文字色，不用 unicode 字形顶替 */
      .mf-ico { flex: none; display: block; }

      /* ── 胶囊 ─────────────────────────────────────────────────────────── */
      .mf-chip {
        display: inline-flex; align-items: center; gap: 6px;
        height: 24px; padding: 0 9px 0 8px;
        font-size: var(--mf-fs-2); letter-spacing: .01em;
        color: var(--mf-text-2);
        background: transparent;
        border: 1px solid var(--mf-border);
        border-radius: 999px;
        cursor: pointer; user-select: none; white-space: nowrap;
        transition: background 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
        transform: translateY(0);
      }
      .mf-chip:hover { background: var(--mf-hover); border-color: var(--mf-border-strong); color: var(--mf-text); }
      .mf-chip:active { transform: translateY(1px); }
      .mf-chip[aria-expanded="true"] { background: var(--mf-surface-2); border-color: var(--mf-border-strong); color: var(--mf-text); }
      .mf-chip__name { color: var(--mf-text); font-weight: 550; }
      .mf-chip__meta { color: var(--mf-text-2); }
      .mf-chip__sep { color: var(--mf-text-3); }
      .mf-cheat__dot, .mf-chip__dot { width: 6px; height: 6px; border-radius: 999px; flex: none; background: var(--mf-text-3); }
      .mf-chip__dot[data-state="up"] { background: var(--mf-ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mf-ok) 20%, transparent); }
      .mf-chip__dot[data-state="down"] { background: var(--mf-err); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mf-err) 18%, transparent); }
      .mf-chip__dot[data-state="busy"] { background: var(--mf-warn); animation: mf-pulse 1.6s ease-in-out infinite; }
      .mf-chip__caret { color: var(--mf-text-3); transition: transform 160ms cubic-bezier(.16, 1, .3, 1); }
      .mf-chip[aria-expanded="true"] .mf-chip__caret { transform: rotate(180deg); }
      @keyframes mf-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }

      /* ── 菜单 ─────────────────────────────────────────────────────────── */
      .mf-menu {
        position: fixed; width: 272px; max-width: calc(100vw - 16px); max-height: min(70vh, 484px);
        overflow-y: auto; overflow-x: hidden;
        padding: 5px; z-index: 2147483000;
        background: var(--mf-surface); color: var(--mf-text);
        border: 1px solid var(--mf-border-strong); border-radius: var(--mf-r-lg);
        box-shadow: var(--mf-shadow);
        animation: mf-pop 180ms cubic-bezier(.16, 1, .3, 1);
      }
      /* 关键：动画不能把锚点位移（上方展开时的 translateY(-100%)）冲掉，
         否则前 180ms 会先跳到错误位置再弹回来，看起来就是「僵硬/跳一下」 */
      @keyframes mf-pop {
        from { opacity: 0; transform: translateY(calc(var(--mf-menu-y, 0px) + 6px)); }
        to   { opacity: 1; transform: translateY(var(--mf-menu-y, 0px)); }
      }
      /* 菜单头：和条目文字左对齐（菜单 5px 内边距 + 条目 8px = 13px），
         原来 label 自己又加了 8px 左内边距，看起来就像「数据」被推到了里面 */
      .mf-menu__head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 5px 4px 6px 8px; margin-bottom: 4px;
        border-bottom: 1px solid var(--mf-border);
      }
      .mf-menu__x {
        width: 22px; height: 22px; flex: none; display: grid; place-items: center;
        border: 0; border-radius: 6px; background: transparent; color: var(--mf-text-3);
        cursor: pointer; line-height: 1;
      }
      .mf-menu__x:hover { background: var(--mf-hover); color: var(--mf-text); }
      .mf-menu__back {
        width: 18px; height: 18px; flex: none; display: grid; place-items: center;
        margin-right: -2px; padding: 0 0 2px;
        border: 0; border-radius: 5px; background: transparent; color: var(--mf-text-3);
        font-size: 15px; line-height: 1; cursor: pointer;
      }
      .mf-menu__back:hover { background: var(--mf-hover); color: var(--mf-text); }
      .mf-menu__label {
        padding: 0; font-size: 11px; letter-spacing: .2px;
        color: var(--mf-text-2); font-weight: 600;
      }
      .mf-menu__label em {
        font-style: normal; font-weight: 400; color: var(--mf-text-3);
        margin-left: 6px; font-size: 10.5px; letter-spacing: 0;
      }
      .mf-menu__item {
        display: flex; align-items: center; gap: 10px; width: 100%; min-height: 29px;
        padding: 5px 8px; border: 0; border-radius: 7px; background: transparent;
        color: var(--mf-text); font-size: var(--mf-fs-3); font-weight: 400;
        line-height: 1.35; text-align: left;
        cursor: pointer; transition: background 90ms ease, color 90ms ease;
      }
      .mf-menu__item:hover:not(:disabled),
      .mf-menu__item[data-hover="1"]:not(:disabled) { background: var(--mf-hover); }
      .mf-menu__item:active:not(:disabled) { background: var(--mf-surface-3); }
      .mf-menu__item:focus-visible { outline: 2px solid var(--mf-accent, #f5762a); outline-offset: -1px; }
      .mf-menu__item:disabled { opacity: .5; cursor: default; }
      .mf-menu__item[data-danger="1"] { color: var(--mf-err); }
      .mf-menu__item[data-danger="1"]:hover:not(:disabled) {
        background: color-mix(in srgb, var(--mf-err) 12%, transparent);
      }
      .mf-menu__item-main { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .mf-menu__item .mf-menu__hint { flex: 0 1 auto; min-width: 0; max-width: 46%; }
      .mf-menu__hint { color: var(--mf-text-3); font-size: var(--mf-fs-1); white-space: nowrap;
        overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums;
        line-height: 1.35; margin-left: auto; }
      .mf-menu__sep { height: 1px; background: var(--mf-border); margin: 5px 4px; }
      .mf-menu__sect {
        padding: 8px 12px 2px;
        font-size: 10.5px; letter-spacing: .08em; font-weight: 500;
        color: var(--mf-text-2); opacity: .8; user-select: none;
      }
      .mf-menu__sect:first-child { padding-top: 10px; }
      .mf-menu__meta {
        padding: 2px 12px 8px;
        font-size: 11px; line-height: 1.55; color: var(--mf-text-2);
      }
      .mf-menu__meta:empty { display: none; }
      .mf-menu__notes {
        color: var(--mf-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .mf-menu__warn { color: var(--mf-warn); }
      .mf-menu__item[data-disabled="1"] { opacity: .55; }
      .mf-menu__item[data-disabled="1"] .mf-menu__hint { opacity: .85; }
      .mf-menu__note {
        padding: 7px 8px 3px; font-size: 10.5px; line-height: 1.55;
        color: var(--mf-text-3); letter-spacing: .01em;
      }

      /* ── 面板外壳 ─────────────────────────────────────────────────────── */
      .mf-panel-layer { display: contents; }
      .mf-scrim {
        /* 从标题栏下方开始铺，别把窗口按钮一起盖住（那排按钮要能点） */
        position: fixed; inset: 52px 0 0; z-index: 59;
        background: color-mix(in srgb, #05070c 16%, transparent);
        animation: mf-fade 160ms ease-out;
      }
      @keyframes mf-fade { from { opacity: 0; } to { opacity: 1; } }
      .mf-panel {
        /* 让开 DSH 自己的窗口按钮条（标题栏高度约 44–48px），否则两套按钮会叠在一起 */
        position: fixed; top: 52px; right: 12px; bottom: 12px;
        width: min(468px, calc(100vw - 24px)); max-width: calc(100vw - 24px); height: auto;
        display: flex; flex-direction: column; overflow: hidden;
        background: var(--mf-surface); color: var(--mf-text);
        border: 1px solid var(--mf-border-strong);
        border-radius: var(--mf-r-lg); box-shadow: var(--mf-shadow);
        z-index: 60; font-size: var(--mf-fs-3);
        /* 入场动画只在「刚挂载」那一小段存在（.is-enter 由 JS 在 animationend 后摘掉）。
           以前把 animation 常驻在 .mf-panel 上、拖拽时用 animation:none 临时压住，
           松手摘掉那个类时动画会从 0 重播一次 —— 这就是"松手闪一下"的真正来源。 */
        container-type: inline-size;
      }
      .mf-panel.is-enter { animation: mf-panel-in 220ms cubic-bezier(.16, 1, .3, 1) both; }
      @keyframes mf-panel-in {
        from { opacity: 0; transform: translateX(14px); }
        to { opacity: 1; transform: none; }
      }
      @media (max-width: 520px) {
        .mf-panel { top: 48px; right: 8px; bottom: 8px; width: calc(100vw - 16px); max-width: calc(100vw - 16px); }
      }
      .mf-panel__head {
        display: flex; align-items: center; gap: 10px; flex: none;
        flex-wrap: wrap; row-gap: 6px;
        padding: 13px 12px 13px 16px;
        border-bottom: 1px solid var(--mf-border);
      }
      /* 像桌面客户端一样可以拖边改大小：面板贴右边，所以宽度热区放在【左边缘】；
         下边缘改高度，左下角同时改宽高。双击左下角复位。 */
      .mf-panel__grip { position: absolute; z-index: 4; touch-action: none; }
      .mf-panel__grip.is-w { top: 14px; left: 0; bottom: 20px; width: 7px; cursor: ew-resize; }
      .mf-panel__grip.is-s { left: 20px; right: 20px; bottom: 0; height: 7px; cursor: ns-resize; }
      .mf-panel__grip.is-sw { left: 0; bottom: 0; width: 20px; height: 20px; cursor: nesw-resize; }
      .mf-panel__grip.is-sw::after {
        content: ''; position: absolute; left: 5px; bottom: 5px; width: 8px; height: 8px;
        border-left: 1.5px solid var(--mf-dim); border-bottom: 1.5px solid var(--mf-dim);
        border-radius: 0 0 0 2px; opacity: .55; transition: opacity .15s ease;
      }
      .mf-panel__grip.is-sw:hover::after { opacity: 1; }
      /* contain 与容器查询常驻：拖拽前后不切换任何影响布局的属性。
         这里不再出现 animation，也没有 is-settling —— 松手只做一件事：把最终尺寸写进
         同一个尺寸来源（内联 width/height），既不重播入场动画，也不触发二次重排。 */
      .mf-panel { contain: layout; }
      .mf-panel.is-resizing {
        user-select: none;
        will-change: width, height;
        transition: none !important;
      }
      .mf-panel__body { overflow-anchor: none; }
      .mf-panel.is-resizing * { cursor: inherit !important; }
      .mf-panel__ident { display: flex; align-items: center; gap: 9px; min-width: 0; }
      .mf-panel__mark {
        width: 24px; height: 24px; flex: none; display: grid; place-items: center;
        border-radius: 7px; color: var(--mf-accent);
        background: var(--mf-accent-weak);
        border: 1px solid color-mix(in srgb, var(--mf-accent) 26%, transparent);
      }
      .mf-panel__title {
        display: flex; flex-direction: column; align-items: flex-start; gap: 0; min-width: 0;
        font-size: var(--mf-fs-4); font-weight: 600; letter-spacing: .01em; line-height: 1.35;
      }
      .mf-panel__name { display: flex; align-items: center; gap: 7px; min-width: 0; }
      .mf-panel__title strong { flex: none; white-space: nowrap; }
      .mf-panel__ver {
        flex: none; align-self: center;
        font-size: 10px; font-weight: 500; line-height: 1.6; letter-spacing: .02em;
        font-variant-numeric: tabular-nums;
        color: var(--mf-text-3); border: 1px solid var(--mf-border);
        border-radius: 4px; padding: 0 4px;
      }
      .mf-panel__sub {
        color: var(--mf-text-3); font-size: var(--mf-fs-1); font-weight: 400;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .mf-panel__actions { display: flex; align-items: center; gap: 2px; margin-left: auto; }
      .mf-panel__body { padding: 10px 16px 22px; overflow-y: auto; flex: 1 1 auto; min-height: 0; }

      /* ── 按钮 ─────────────────────────────────────────────────────────── */
      .mf-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        height: 26px; padding: 0 9px; border-radius: 7px;
        border: 1px solid var(--mf-border); background: transparent; color: var(--mf-text);
        font-size: var(--mf-fs-2); white-space: nowrap; cursor: pointer;
        transition: background 110ms ease, border-color 110ms ease, color 110ms ease, opacity 110ms ease;
      }
      .mf-btn:hover:not(:disabled) { background: var(--mf-hover); border-color: var(--mf-border-strong); }
      .mf-btn:active:not(:disabled) { background: var(--mf-surface-3); }
      .mf-btn:disabled { opacity: .5; cursor: default; }
      .mf-btn.is-primary {
        background: var(--mf-accent); border-color: transparent; color: var(--mf-on-accent);
        font-weight: 600;
      }
      .mf-btn.is-primary:hover:not(:disabled) {
        background: color-mix(in srgb, var(--mf-accent) 90%, white);
        border-color: transparent;
      }
      .mf-btn.is-quiet { border-color: transparent; color: var(--mf-text-2); }
      .mf-btn.is-quiet:hover:not(:disabled) { color: var(--mf-text); background: var(--mf-hover); }
      .mf-btn.is-icon { width: 26px; padding: 0; color: var(--mf-text-3); border-color: transparent; }
      .mf-btn.is-icon:hover:not(:disabled) { color: var(--mf-text); }
      .mf-btn.is-sm { height: 22px; padding: 0 7px; font-size: var(--mf-fs-1); }
      .mf-btn.is-sm.is-icon { width: 22px; padding: 0; }
      .mf-btn.is-danger { color: var(--mf-err); }
      .mf-spin { display: inline-flex; animation: mf-spin 1s linear infinite; }
      @keyframes mf-spin { to { transform: rotate(360deg); } }
      /* 取数时的呼吸点：比旋转器安静，适合长时间等待 */
      .mf-dot-live { width: 5px; height: 5px; border-radius: 999px; background: var(--mf-warn); animation: mf-pulse 1.6s ease-in-out infinite; flex: none; }

      /* ── 分段控件（标签 / 筛选 / 模式切换）────────────────────────────── */
      .mf-seg {
        display: inline-flex; align-items: center; gap: 1px; padding: 2px;
        background: var(--mf-surface-2); border: 1px solid var(--mf-border);
        border-radius: 999px;
      }
      .mf-seg .mf-btn {
        height: 22px; border: 0; border-radius: 999px; background: transparent;
        color: var(--mf-text-3); font-size: var(--mf-fs-1); padding: 0 9px; letter-spacing: .02em;
      }
      .mf-seg .mf-btn:hover:not(:disabled) { background: transparent; color: var(--mf-text); }
      .mf-seg .mf-btn.is-primary {
        background: var(--mf-surface-3); color: var(--mf-text); font-weight: 600;
        box-shadow: 0 1px 1px rgba(0, 0, 0, .18);
      }

      /* ── 区块：不画卡片，用细线分隔（面板里套卡片会显得脏）────────────── */
      .mf-card { position: relative; padding: 0; border: 0; background: none; margin: 0; }
      .mf-card + .mf-card { margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--mf-border); }
      .mf-card__head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
      .mf-card__title { font-size: var(--mf-fs-3); font-weight: 600; letter-spacing: .01em; color: var(--mf-text); }
      .mf-card__meta { font-size: var(--mf-fs-1); color: var(--mf-text-3); }
/* 负荷口径切换：三个小胶囊，右对齐在卡片抬头 */
.mf-loadpick { margin-left: auto; display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--mf-border); border-radius: 7px; background: var(--mf-field); }
.mf-loadpick__btn {
  appearance: none; border: 0; background: transparent; color: var(--mf-text-3);
  font: inherit; font-size: var(--mf-fs-1); line-height: 1; padding: 4px 7px; border-radius: 5px;
  cursor: pointer; transition: background var(--mf-dur-1) var(--mf-ease), color var(--mf-dur-1) var(--mf-ease);
}
.mf-loadpick__btn:hover { color: var(--mf-text); background: var(--mf-surface-2); }
.mf-loadpick__btn.is-on { background: var(--mf-surface); color: var(--mf-text); box-shadow: inset 0 0 0 1px var(--mf-border-strong); }
.mf-loadpick__btn:focus-visible { outline: 2px solid var(--mf-accent); outline-offset: 1px; }
      .mf-card__meta.is-right { margin-left: auto; }
      .mf-card.is-focus { border-top-color: color-mix(in srgb, var(--mf-accent) 40%, var(--mf-border)); }
      .mf-card__foot { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--mf-border); }
      .mf-card__foot .mf-card__title {
        font-size: 10px; color: var(--mf-text-3); letter-spacing: var(--mf-track);
        font-weight: 500; margin-bottom: 8px;
      }

      /* 读数网格：标签左、值右，细线分行的仪表读数；不做大数字瓷砖 */
      .mf-kpis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
      .mf-kpi {
        display: grid; grid-template-rows: auto auto auto; row-gap: 1px;
        padding: 8px 10px 9px; min-width: 0;
        background: var(--mf-surface-2); border: 0; border-radius: var(--mf-r-md);
      }
      .mf-kpi__label {
        color: var(--mf-text-3); font-size: var(--mf-fs-1); letter-spacing: .02em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .mf-kpi__value {
        display: flex; align-items: baseline; gap: 3px;
        font-size: 19px; font-weight: 600; line-height: 1.14; letter-spacing: -.02em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .mf-kpi__unit { font-size: var(--mf-fs-1); font-weight: 500; color: var(--mf-text-3); letter-spacing: 0; }
      .mf-kpi__sub {
        color: var(--mf-text-3); font-size: var(--mf-fs-1); min-height: 12px;
        /* 四列布局下副标题一长就被截成「4 周均 198 · 上…」，
           改成最多两行：仍然限高，但不再把关键数字切掉。 */
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
        overflow: hidden; overflow-wrap: anywhere; line-height: 1.32;
      }
      .mf-kpis.is-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
      .mf-kpis.is-3 .mf-kpi { padding: 7px 9px 8px; }
      .mf-kpis.is-3 .mf-kpi__value { font-size: 17px; letter-spacing: -.015em; }
      .mf-kpis.is-3 .mf-kpi__sub { font-size: 10px; }
    .mf-kpis.is-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    @media (max-width: 560px) { .mf-kpis.is-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .mf-weeks { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px; align-items: end; margin-top: 14px; max-width: 560px; }
    .mf-weeks__col { display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 5px; }
    .mf-weeks__bar { flex: none; width: 100%; max-width: 16px; background: var(--mf-area); border-radius: 4px 4px 1px 1px; transition: background .15s; }
    .mf-weeks__col.is-now .mf-weeks__bar { background: var(--mf-accent); }
    .mf-weeks__col:hover .mf-weeks__bar { background: var(--mf-accent-soft); }
    .mf-weeks__lab { font-size: 10px; line-height: 12px; color: var(--mf-text-3); text-align: center; font-variant-numeric: tabular-nums; }
    .mf-weeks__col.is-now .mf-weeks__lab { color: var(--mf-text-2); }

    /* 近 12 周日历热力格（Strava / GitHub 贡献图那一路）：列=周，行=周一到周日 */
    .mf-heat { display: flex; gap: 3px; margin: 12px auto 4px; align-items: flex-start; width: max-content; max-width: 100%; }
    .mf-heat__col { display: flex; flex-direction: column; gap: 3px; flex: none; }
    .mf-heat__cell { display: block; width: 12px; height: 12px; border-radius: 2px; background: rgba(127,127,127,.20); }
    .mf-heat__cell.is-hit { background: var(--mf-accent); }
    .mf-heat__cell.is-on { cursor: pointer; }
    .mf-heat__cell.is-on:hover { outline: 1.5px solid var(--mf-accent); outline-offset: 1px; }
    .mf-heat__cell.is-today { outline: 1.5px solid var(--mf-text-3); outline-offset: 1px; }
    .mf-heat__cell.is-future { opacity: .18; }
    .mf-legend { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: var(--mf-fs-2); color: var(--mf-text-3); }
    .mf-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; background: var(--mf-accent); }

    /* 当天心率区间（小米五区）堆叠条 */
    .mf-zonebar { display: flex; height: 10px; border-radius: 3px; overflow: hidden; background: var(--mf-field); margin: 3px 0 6px; }
    .mf-zonebar span { display: block; height: 100%; background: var(--mf-accent); }
    .mf-zonebar span + span { box-shadow: inset 1px 0 0 var(--mf-surface); }
.mf-ef { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--mf-line); }
.mf-ef__head { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; margin-bottom: 4px; }
.mf-ef__val { font-size: 16px; line-height: 20px; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--mf-text); }
.mf-ef__unit { font-size: var(--mf-fs-1); line-height: 14px; color: var(--mf-text-3); }
      .mf-kv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 18px; }
      .mf-kv.is-list { grid-template-columns: 1fr; gap: 0; margin-bottom: 10px; }
      .mf-kv__row { display: flex; justify-content: space-between; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--mf-border); }
      .mf-kv__k { color: var(--mf-text-3); font-size: var(--mf-fs-2); letter-spacing: .02em; }
      .mf-kv__v { font-size: var(--mf-fs-2); text-align: right; }
      .mf-chips { display: flex; flex-wrap: wrap; gap: 5px; }
/* 体能/疲劳曲线：横向铺满卡片，纵向 56px，不抢表格的注意力 */
.mf-trend { display: block; width: 100%; height: auto; max-height: 56px; margin: 2px 0 6px; }
      .mf-tag {
        font-size: var(--mf-fs-1); color: var(--mf-text-2); background: transparent;
        border: 1px solid var(--mf-border); border-radius: 999px; padding: 0 7px;
        white-space: nowrap; font-variant-numeric: tabular-nums;
      }
      /* 带语义的标签（状态分带用）：只换字色与描边，不填充，避免和数字抢注意力 */
      .mf-tag[data-tone='ok'] { color: var(--mf-ok); border-color: color-mix(in srgb, var(--mf-ok) 45%, transparent); }
      .mf-tag[data-tone='warn'] { color: var(--mf-warn); border-color: color-mix(in srgb, var(--mf-warn) 45%, transparent); }
      .mf-tag[data-tone='danger'] { color: var(--mf-err); border-color: color-mix(in srgb, var(--mf-err) 45%, transparent); }
      .mf-tag[data-tone='muted'] { color: var(--mf-text-3); }

      /* ── 表格 ─────────────────────────────────────────────────────────── */
      .mf-tablewrap {
        overflow: auto; max-height: 44vh;
        border: 1px solid var(--mf-border); border-radius: var(--mf-r-md);
      }
      .mf-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: var(--mf-fs-2); table-layout: fixed; }
      .mf-table thead th {
        position: sticky; top: 0; z-index: 1;
        padding: 7px 8px; font-weight: 500; font-size: 10px; letter-spacing: var(--mf-track);
        color: var(--mf-text-3); text-align: left; background: var(--mf-surface-2);
        border-bottom: 1px solid var(--mf-border); white-space: nowrap;
      }
      .mf-table thead th.mf-num { text-align: right; }
      .mf-table thead th:nth-child(n+3) { text-align: right; }
      .mf-table thead th:first-child { text-align: left; }
      .mf-table th:nth-child(1) { width: 20%; }
      .mf-table th:nth-child(2) { width: 14%; }
      .mf-table th:nth-child(3) { width: 15%; }
      .mf-table th:nth-child(4) { width: 12%; }
      .mf-table th:nth-child(5) { width: 16%; }
      .mf-table th:nth-child(6) { width: 23%; }
      .mf-table td { padding: 7px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .mf-table td.mf-num { text-align: right; }
      .mf-table tbody tr { cursor: pointer; }
      .mf-table tbody tr.mf-row:hover td { background: var(--mf-surface-2); }
      .mf-table tbody tr.mf-row[aria-expanded="true"] td { background: var(--mf-surface-2); }
      .mf-table tbody tr.mf-row[aria-expanded="true"] td:first-child { box-shadow: inset 1px 0 0 var(--mf-accent); }
      .mf-table tbody tr.mf-row:focus-visible { outline: 1px solid var(--mf-focus); outline-offset: -1px; }
      .mf-table tbody tr + tr td { border-top: 1px solid var(--mf-border); }
      /* ── 宽窄自适应 ────────────────────────────────────────────────────────
         面板能被拖宽，布局就得跟着容器宽度走，而不是把固定两列硬拉伸。
         用容器查询（@container）而不是媒体查询：面板宽度和窗口宽度是两件事，
         窗口 1600px 时面板仍可能只有 400px。判据是 .mf-panel 的 container-type。 */
      @container (min-width: 620px) {
        .mf-panel__body { padding: 12px 20px 24px; }
        .mf-kpis:not(.is-3):not(.is-4) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .mf-note, .mf-kv { max-width: 76ch; }
      }
      @container (min-width: 780px) {
        .mf-panel__body { padding: 14px 24px 26px; }
        .mf-kpis:not(.is-3):not(.is-4) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        /* 宽面板下把表格交回内容决定列宽：固定百分比会把数字列拉得过宽、日期列挤扁 */
        .mf-table { table-layout: auto; }
        .mf-table th:nth-child(1) { width: 22%; }
        .mf-table th:nth-child(6) { width: auto; }
        .mf-table td { padding: 8px 10px; }
      }
      /* 宽面板（>=820）：内容不再跟着面板一路拉满，收成一条居中的阅读列；
         曲线/柱状条居中限宽，否则 1200px 宽时折线贴左半边、右侧空一大片 */
      @container (min-width: 820px) {
        /* 拉宽后内容不再跟着无限拉伸：收成一条 860 的居中列，两侧留白是设计的一部分；
           图表保持自然宽居中，避免等比放大把轴标撑到 20px、折线铺满 1200 宽 */
        .mf-panel__body { max-width: 860px; margin-inline: auto; }
        .mf-weeks { max-width: 560px; margin-inline: auto; }
        .mf-heat { margin-inline: auto; }
      }
      @container (max-width: 430px) {
        .mf-panel__body { padding: 8px 10px 18px; }
        .mf-panel__head { padding: 11px 10px 11px 12px; }
        .mf-kpi__value { font-size: 18px; }
        .mf-table th:nth-child(6) { width: 22%; }
      }
      @media (prefers-reduced-motion: reduce) {
        .mf-panel.is-enter { animation: none; }
      }
      .mf-caret { color: var(--mf-text-3); margin-right: 5px; display: inline-flex; vertical-align: -1px; transition: transform 140ms ease; }
      .mf-row[aria-expanded="true"] .mf-caret { transform: rotate(90deg); color: var(--mf-text-2); }
      .mf-detail td { padding: 12px; background: var(--mf-surface-2); white-space: normal; }
      .mf-detail__head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
      .mf-detail__title { font-weight: 600; font-size: var(--mf-fs-3); }
      .mf-detail__meta { color: var(--mf-text-2); font-size: var(--mf-fs-2); }
      .mf-detail__source { color: var(--mf-text-2); font-size: var(--mf-fs-2); margin-left: auto; }
      .mf-detail__kv { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px 14px; margin-bottom: 10px; }
      .mf-detail__kv > div { display: flex; justify-content: space-between; gap: 8px; padding-bottom: 3px; border-bottom: 1px solid var(--mf-border); }
      .mf-detail__k { color: var(--mf-text-2); }
      .mf-detail__v { font-variant-numeric: tabular-nums; text-align: right; }
      .mf-detail__zone { margin-bottom: 8px; }
      .mf-detail__note { color: var(--mf-text-2); font-size: var(--mf-fs-2); margin-bottom: 4px; }
      .mf-detail__csv { color: var(--mf-text-2); font-size: var(--mf-fs-1); margin-top: 4px; word-break: break-all; }
      .mf-zone { display: flex; height: 8px; border-radius: 999px; overflow: hidden; margin-bottom: 4px; }
      .mf-zone__legend { display: flex; gap: 10px; flex-wrap: wrap; font-size: var(--mf-fs-2); color: var(--mf-text-2); }
      .mf-zone__dot { display: inline-block; width: 7px; height: 7px; border-radius: 2px; margin-right: 4px; }
      .mf-day-act { display: flex; gap: 10px; flex-wrap: wrap; align-items: baseline; padding: 3px 0; font-size: var(--mf-fs-3); }
      .mf-day-act.is-sep { border-top: 1px solid var(--mf-border); }
      .mf-day-act__time { color: var(--mf-text-2); font-variant-numeric: tabular-nums; }
      .mf-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: 6px; }
      .mf-tile { background: var(--mf-surface); border: 1px solid var(--mf-border); border-radius: var(--mf-r-sm); padding: 5px 6px; }
      .mf-tile__label { color: var(--mf-text-2); font-size: var(--mf-fs-1); }
      .mf-tile__value { font-variant-numeric: tabular-nums; font-weight: 600; }
      .mf-tile__bar { height: 3px; border-radius: 2px; opacity: .75; margin-top: 3px; }
      .mf-th-sort { display: inline-flex; align-items: center; gap: 3px; background: transparent; border: none; padding: 0; color: inherit; cursor: pointer; font-family: inherit; font-size: inherit; letter-spacing: inherit; white-space: nowrap; }

      /* ── 输入 ─────────────────────────────────────────────────────────── */
      .mf-input {
        width: 100%; height: 28px; padding: 0 9px; margin-bottom: 6px;
        border-radius: 7px; border: 1px solid var(--mf-border);
        background: var(--mf-surface-2); color: var(--mf-text);
        font-size: var(--mf-fs-2);
        transition: border-color 110ms ease, background 110ms ease;
      }
      .mf-input::placeholder { color: var(--mf-text-3); }
      .mf-input:hover { border-color: var(--mf-border-strong); }
      .mf-input:focus { border-color: var(--mf-accent); background: var(--mf-surface); outline: none; }
      .mf-input.is-sm { width: auto; height: 24px; padding: 0 7px; margin-bottom: 0; font-size: var(--mf-fs-1); }

      /* ── 状态 / 空态 / 提示 ───────────────────────────────────────────── */
      .mf-muted { color: var(--mf-text-3); }
      .mf-dim { color: var(--mf-text-2); }
      .mf-err { color: var(--mf-err); }
      .mf-warn { color: var(--mf-warn); }
      .mf-ok { color: var(--mf-ok); }
      .mf-note { font-size: var(--mf-fs-2); line-height: 1.6; color: var(--mf-text-2); }
      .mf-note.is-live { color: var(--mf-text-2); }
      .mf-note.is-live .mf-note__row { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
      .mf-note.is-tight { margin: 6px 0 0; font-size: var(--mf-fs-1); }
      .mf-empty {
        padding: 16px 12px; text-align: center; color: var(--mf-text-3);
        border: 1px dashed var(--mf-border); border-radius: var(--mf-r-md);
        font-size: var(--mf-fs-2); line-height: 1.6;
      }
      .mf-empty__title { color: var(--mf-text-2); font-size: var(--mf-fs-3); margin-bottom: 3px; }
      .mf-loading { display: inline-flex; align-items: center; gap: 6px; color: var(--mf-text-2); }
      .mf-errbox {
        border: 1px solid color-mix(in srgb, var(--mf-err) 38%, var(--mf-border));
        background: color-mix(in srgb, var(--mf-err) 7%, transparent);
        border-radius: var(--mf-r-sm); padding: 7px 9px; font-size: var(--mf-fs-2); line-height: 1.55;
        margin-bottom: 8px;
      }
      .mf-badge {
        display: inline-flex; align-items: center; gap: 4px;
        font-size: var(--mf-fs-1); padding: 0 6px; border-radius: 999px; line-height: 1.7;
        border: 1px solid var(--mf-border); color: var(--mf-text-3); background: transparent;
        font-variant-numeric: tabular-nums;
      }
      .mf-badge[data-tone="ok"] { color: var(--mf-ok); border-color: color-mix(in srgb, var(--mf-ok) 34%, transparent); }
      .mf-badge[data-tone="warn"] { color: var(--mf-warn); border-color: color-mix(in srgb, var(--mf-warn) 34%, transparent); }
      .mf-badge[data-tone="err"] { color: var(--mf-err); border-color: color-mix(in srgb, var(--mf-err) 38%, transparent); }

      /* ── 进度条 ───────────────────────────────────────────────────────── */
      .mf-bar { position: relative; height: 2px; border-radius: 999px; background: var(--mf-border); overflow: hidden; }
      .mf-bar::after {
        content: ''; position: absolute; top: 0; bottom: 0; left: 0; width: 34%;
        background: var(--mf-accent); border-radius: 999px;
        animation: mf-slide 1.3s cubic-bezier(.45, 0, .55, 1) infinite;
      }
      @keyframes mf-slide { 0% { transform: translateX(-110%); } 100% { transform: translateX(320%); } }

      /* ── 结果条：贴在头部下方，一条消息一个色点，不做彩色左边框 ───────── */
      .mf-banner {
        display: flex; align-items: flex-start; gap: 9px;
        margin: 8px 0 14px; padding: 9px 10px;
        border: 1px solid var(--mf-border); border-radius: var(--mf-r-md);
        background: var(--mf-shade);
        font-size: var(--mf-fs-2); line-height: 1.6;
        animation: mf-fade 160ms ease-out;
      }
      .mf-banner__dot { width: 6px; height: 6px; border-radius: 999px; margin-top: 6px; flex: none; background: var(--mf-accent); }
      .mf-banner[data-tone="ok"] .mf-banner__dot { background: var(--mf-ok); }
      .mf-banner[data-tone="warn"] .mf-banner__dot { background: var(--mf-warn); }
      .mf-banner[data-tone="err"] .mf-banner__dot { background: var(--mf-err); }
      .mf-banner__text { flex: 1 1 auto; min-width: 0; color: var(--mf-text); white-space: pre-wrap; word-break: break-word; }
      .mf-banner__x {
        flex: none; width: 20px; height: 20px; display: grid; place-items: center; margin-top: -2px;
        border: 0; border-radius: 5px; background: transparent; color: var(--mf-text-3);
        cursor: pointer;
      }
      .mf-banner__x:hover { background: var(--mf-hover); color: var(--mf-text); }

      /* ── 浮动提示 ─────────────────────────────────────────────────────── */
      .mf-toast {
        position: fixed; max-width: min(396px, calc(100vw - 24px));
        z-index: 63; pointer-events: auto;
        background: var(--mf-surface); color: var(--mf-text);
        border: 1px solid var(--mf-border-strong); border-radius: var(--mf-r-lg);
        padding: 9px 10px 9px 11px; font-size: var(--mf-fs-2); line-height: 1.55;
        box-shadow: var(--mf-shadow-sm);
        animation: mf-toast-in 170ms cubic-bezier(.16, 1, .3, 1);
      }
      .mf-toast[data-pinned="1"] { border-color: var(--mf-border-strong); box-shadow: var(--mf-shadow); }
      @keyframes mf-toast-in {
        from { opacity: 0; transform: translateY(8px); }
        to { opacity: 1; transform: none; }
      }
      .mf-toast__row { display: flex; align-items: flex-start; gap: 8px; }
      .mf-toast__text { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; }
      .mf-toast__dot { width: 6px; height: 6px; border-radius: 999px; margin-top: 6px; flex: none; background: var(--mf-text-3); }
      .mf-toast[data-tone="ok"] .mf-toast__dot { background: var(--mf-ok); }
      .mf-toast[data-tone="warn"] .mf-toast__dot { background: var(--mf-warn); }
      .mf-toast[data-tone="err"] .mf-toast__dot { background: var(--mf-err); }
      .mf-toast[data-busy="1"] .mf-toast__dot { background: var(--mf-warn); animation: mf-pulse 1.6s ease-in-out infinite; }
      .mf-toast[data-busy="1"] { cursor: default; }
      .mf-toast__age {
        color: var(--mf-text-3); font-size: var(--mf-fs-1);
        font-variant-numeric: tabular-nums; margin-left: auto; padding-top: 1px;
      }
      .mf-toast__close {
        border: 0; background: transparent; color: var(--mf-text-3); cursor: pointer;
        padding: 2px; border-radius: 5px; display: grid; place-items: center;
      }
      .mf-toast__close:hover { color: var(--mf-text); background: var(--mf-hover); }

      /* ── 结构性小组件 ─────────────────────────────────────────────────── */
      .mf-row-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
      .mf-head { color: var(--mf-text-3); text-align: left; }
      .mf-head th { font-weight: 500; }

      @media (prefers-reduced-motion: reduce) {
        .mifit-root *, .mifit-root *::after { animation: none !important; transition: none !important; }
        .mf-bar::after { width: 100%; opacity: .5; }
      }


    `
    const ICONS = {
      close: [['path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }]],
      chevronDown: [['path', { d: 'M4 6.25l4 4 4-4' }]],
      chevronRight: [['path', { d: 'M6.25 4l4 4-4 4' }]],
      chevronLeft: [['path', { d: 'M9.75 4l-4 4 4 4' }]],
      arrowUp: [['path', { d: 'M8 12.5V3.5M4.5 7L8 3.5 11.5 7' }]],
      sortAsc: [['path', { d: 'M8 13V3M4.5 6.5L8 3l3.5 3.5' }]],
      sortDesc: [['path', { d: 'M8 3v10M4.5 9.5L8 13l3.5-3.5' }]],
      spinner: [
        ['path', { d: 'M8 1.6a6.4 6.4 0 1 0 6.4 6.4', opacity: '.22' }],
        ['path', { d: 'M8 1.6A6.4 6.4 0 0 1 14.4 8' }],
      ],
    }
    function ico(name, size) {
      const paths = ICONS[name] || []
      const s = size || 13
      return h('svg', {
        className: 'mf-ico', viewBox: '0 0 16 16', width: s, height: s,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      }, paths.map((patch, i) => h(patch[0], Object.assign({ key: i }, patch[1]))))
    }

    function btn(label, onClick, opts) {
      const o = opts || {}
      const busy = !!o.busy
      const cls = ['mf-btn']
      if (o.primary) cls.push('is-primary')
      if (o.ghost) cls.push('is-quiet')
      if (o.icon) cls.push('is-icon')
      if (o.small) cls.push('is-sm')
      if (o.danger) cls.push('is-danger')
      return h('button', {
        key: o.key,
        type: 'button',
        className: cls.join(' '),
        onClick,
        disabled: busy,
        title: o.title || label,
        'aria-busy': busy ? 'true' : undefined,
        'aria-pressed': o.pressed === undefined ? undefined : (o.pressed ? 'true' : 'false'),
      },
        busy ? h(Fragment, null,
          h('span', { className: 'mf-spin' }, ico('spinner')), label) : label,
      )
    }

    /** 三段式数字块：标签 / 主值 / 副标。面板里所有「一张卡片三个数」都用它。 */
    function statCell(label, value, sub, title) {
      const raw = String(value === null || value === undefined || value === '' ? '—' : value)
      const m = raw.match(/^([0-9.,+-]+(?:\s*[%‰])?)\s*(.*)$/)
      const num = m ? m[1] : raw
      const unit = m ? m[2] : ''
      return h('div', { className: 'mf-kpi', title },
        h('div', { className: 'mf-kpi__label' }, label),
        h('div', { className: 'mf-kpi__value' }, num, unit ? h('span', { className: 'mf-kpi__unit' }, unit) : null),
        h('div', { className: 'mf-kpi__sub' }, sub || ''),
      )
    }

    // 效率因子 EF = 速度(m/min) ÷ 心率(bpm)。同样的心率跑得更快，EF 更高。
    // 取「每周中位数」而不是均值：一次高温或爬坡的课次不该把整周拉偏。
    // 只收 3:00–15:00/km（180–900 s/km）且心率 80–210 的课次：走跑走和放松跑会污染分子分母。
    function efficiencyModel(items, opts) {
      const o = opts || {}
      const span = o.weeks || 8
      const list = Array.isArray(items) ? items : []
      const buckets = new Map()
      list.forEach((a) => {
        const pace = Number(a && a.pace_s_per_km)
        const hr = Number(a && a.avg_hr)
        const date = String((a && a.date) || '')
        if (!(pace >= 180 && pace <= 900) || !(hr >= 80 && hr <= 210) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
        const t = Date.parse(date + 'T00:00:00')
        if (!Number.isFinite(t)) return
        const dow = (new Date(t).getDay() + 6) % 7
        const monday = new Date(t - dow * 86400000).toISOString().slice(0, 10)
        const ef = (60000 / pace) / hr
        if (!buckets.has(monday)) buckets.set(monday, [])
        buckets.get(monday).push(ef)
      })
      const median = (arr) => {
        const v = arr.slice().sort((a, b) => a - b)
        const mid = v.length >> 1
        return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
      }
      const all = Array.from(buckets.keys()).sort().map((week) => {
        const efs = buckets.get(week)
        return { week, ef: median(efs), n: efs.length }
      })
      const weeks = all.slice(-span)
      const vals = weeks.map((w) => w.ef)
      const min = vals.length ? Math.min.apply(null, vals) : 0
      const max = vals.length ? Math.max.apply(null, vals) : 0
      const now = weeks.length ? weeks[weeks.length - 1] : null
      const ref = weeks.length >= 5 ? weeks[weeks.length - 5] : null
      const deltaPct = now && ref && ref.ef > 0 ? Math.round((now.ef / ref.ef - 1) * 1000) / 10 : null
      return {
        ok: weeks.length >= 2,
        weeks: weeks.map((w) => ({ week: w.week, ef: w.ef, n: w.n, pct: max > min ? (w.ef - min) / (max - min) : 0.5 })),
        now, ref, deltaPct, min, max,
        n: weeks.reduce((acc, w) => acc + w.n, 0),
      }
    }

    // 「效率因子」小卡：训练卡里的一段，单独成组件便于渲染验收。
    function EfCard(props) {
      const eff = props && props.eff
      if (!eff || !eff.ok) return null
      const delta = eff.deltaPct
      return h('div', { className: 'mf-ef' },
        h('div', { className: 'mf-ef__head' },
          h('span', {
            className: 'mf-card__title',
            title: '效率因子 EF = 速度(m/min) ÷ 心率(bpm)：同样的心率能跑得更快，EF 就更高。取每周课次 EF 的中位数，避免单次高温、爬坡或放松跑把整周拉偏',
          }, '效率因子 EF'),
          h('span', { className: 'mf-ef__val' }, eff.now.ef.toFixed(2)),
          h('span', { className: 'mf-ef__unit' }, 'm/min ÷ bpm'),
          delta === null ? null : h('span', {
            className: 'mf-tag',
            title: '本周 vs 4 周前（' + eff.ref.week + ' → ' + eff.now.week + '）的中位 EF',
          }, (delta >= 0 ? '+' : '') + delta + '%')),
        h(Sparkline, {
          cfg: buildChart(eff.weeks.map((w, i) => ({ x: i, y: w.ef })), { w: 560, h: 72 }),
          color: C.accent,
          maxLabel: '最高 ' + eff.max.toFixed(2),
          minLabel: '最低 ' + eff.min.toFixed(2),
          aria: '近 ' + eff.weeks.length + ' 周效率因子曲线，本周 ' + eff.now.ef.toFixed(2)
            + (delta === null ? '' : '，较 4 周前' + (delta >= 0 ? '升' : '降') + ' ' + Math.abs(delta) + '%'),
        }),
        h('div', { className: 'mf-note is-tight' },
          '近 ' + eff.weeks.length + ' 周每周中位 EF（样本 ' + eff.n + ' 次）。数值越大＝同等心率跑得越快；'
          + '短期受气温、路线、疲劳影响，看 4–8 周趋势才有意义。'),
      )
    }

    function Sparkline(props) {
      const cfg = props.cfg
      if (!cfg) return null
      const maxLabel = props.maxLabel
      const minLabel = props.minLabel
      // 面积路径：把折线点串回基线，绘一条淡色带，让曲线在深/浅底上都有「体量」。
      const pts = String(cfg.poly || '').trim().split(/\s+/).filter(Boolean)
      const area = pts.length >= 2
        ? 'M' + pts[0].split(',')[0] + ' ' + cfg.bottom + ' L' + pts.join(' L') + ' L'
          + pts[pts.length - 1].split(',')[0] + ' ' + cfg.bottom + ' Z'
        : null
      return h('svg', {
        viewBox: '0 0 ' + cfg.W + ' ' + cfg.H,
        width: cfg.W,
        height: cfg.H,
        role: 'img',
        'aria-label': props.aria,
        className: 'mf-spark',
        style: { display: 'block', width: '100%', maxWidth: cfg.W, height: 'auto',
          aspectRatio: cfg.W + ' / ' + cfg.H, margin: '0 auto', overflow: 'visible' },
      },
        h('title', null, props.aria),
        area ? h('path', { d: area, fill: props.color, opacity: 0.16, stroke: 'none' }) : null,
        h('line', { x1: cfg.left, y1: cfg.yMax, x2: cfg.right, y2: cfg.yMax, stroke: C.line, strokeWidth: 1, strokeDasharray: '2 4', opacity: 0.9 }),
        h('line', { x1: cfg.left, y1: cfg.yMin, x2: cfg.right, y2: cfg.yMin, stroke: C.line, strokeWidth: 1, strokeDasharray: '2 4', opacity: 0.9 }),
        h('line', { x1: cfg.left, y1: cfg.bottom, x2: cfg.right, y2: cfg.bottom, stroke: C.lineStrong, strokeWidth: 1 }),
        h('polyline', {
          points: cfg.poly, fill: 'none', stroke: props.color,
          strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round',
        }),
        h('circle', { cx: cfg.maxDot.x, cy: cfg.maxDot.y, r: 2.6, fill: props.color, stroke: C.bg, strokeWidth: 1 }),
        h('circle', { cx: cfg.minDot.x, cy: cfg.minDot.y, r: 2.6, fill: props.color, stroke: C.bg, strokeWidth: 1 }),
        h('text', { x: cfg.left, y: 10, fontSize: 'var(--mf-fs-1)', fill: C.faint, 'font-variant-numeric': 'tabular-nums' }, maxLabel),
        h('text', { x: cfg.right + 4, y: 10, fontSize: 'var(--mf-fs-1)', fill: C.faint, 'font-variant-numeric': 'tabular-nums' }, minLabel),
      )
    }

    // 海拔剖面 + 每公里坡度：数据来自 /activity 的 gps.km_profile（本机 1 Hz GPS 平滑后的逐公里升降）。
    // 上方是台阶式轮廓（每公里从 ele_start 走到 ele_end），下方是同宽的坡度色带，鼠标停在色块上给数字。
    function KmProfile(props) {
      const gps = (props && props.gps) || {}
      const m = kmProfileModel(gps, { w: 640, h: 60 })
      if (!m.ok) return null
      const band = 10
      const flat = m.maxGrade !== null && m.maxGrade < 1 && m.minGrade > -1
      const head = ['海拔剖面 · ' + m.n + ' 段（每公里一段）']
      if (Number.isFinite(gps.climb_m) || Number.isFinite(gps.drop_m)) {
        head.push('累计爬升 ' + (gps.climb_m || 0) + ' m / 下降 ' + (gps.drop_m || 0) + ' m'
          + (flat ? '（含 GPS 残差）' : ''))
      }
      if (Number.isFinite(gps.alt_max) && Number.isFinite(gps.alt_min)) {
        head.push('最高 ' + Math.round(gps.alt_max) + ' / 最低 ' + Math.round(gps.alt_min) + ' m')
      }
      if (m.maxGrade !== null) {
        head.push(flat
          ? '坡度平坦（每公里都在 ±1% 内）'
          : '最陡 +' + m.maxGrade.toFixed(1) + '% / 最陡下坡 ' + m.minGrade.toFixed(1) + '%')
      }
      const gap = gapModel(gps)
      if (gap.ok && Math.abs(gap.factor - 1) >= 0.01) {
        head.push('等效平地配速 ' + fmtPace(Math.round(gap.gapSec))
          + '（实际 ' + fmtPace(Math.round(gap.realSec)) + '，地形折算 ×' + gap.factor.toFixed(3) + '）')
      }
      return h('div', { style: { marginTop: 8 } },
        h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 4, lineHeight: 1.6 } }, head.join(' · ')),
        h('svg', {
          viewBox: '0 0 ' + m.w + ' ' + m.h,
          width: '100%', height: m.h, preserveAspectRatio: 'none',
          role: 'img',
          'aria-label': '海拔剖面，' + m.n + ' 公里段，海拔 ' + Math.round(m.lo) + ' 到 ' + Math.round(m.hi) + ' 米',
          style: { display: 'block', width: '100%' },
        },
          h('path', { d: m.area, fill: 'var(--mf-area)', stroke: 'none' }),
          h('path', { d: m.line, fill: 'none', stroke: C.accentLine, strokeWidth: 1.3, strokeLinejoin: 'round' })
        ),
        h('svg', {
          viewBox: '0 0 ' + m.w + ' ' + band,
          width: '100%', height: band, preserveAspectRatio: 'none',
          role: 'img', 'aria-label': '每公里坡度色带',
          style: { display: 'block', width: '100%', marginTop: 2 },
        },
          m.bars.map((b) => h('rect', {
            key: 'g' + b.km, x: b.x, y: 0, width: b.w, height: band, rx: 1, fill: b.color,
          }, h('title', null, b.label)))
        ),
        h('div', {
          style: {
            position: 'relative', height: 13, marginTop: 2,
            fontSize: 'var(--mf-fs-1)', color: C.dim, fontVariantNumeric: 'tabular-nums',
          },
        }, m.ticks.map((t) => {
          const st = { position: 'absolute', top: 0, whiteSpace: 'nowrap' }
          if (t.first) st.left = 0
          else if (t.last) st.right = 0
          else { st.left = t.pct + '%'; st.transform = 'translateX(-50%)' }
          return h('span', { key: 't' + t.km, style: st }, t.km + ' km')
        })),
        h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-1)', marginTop: 3, lineHeight: 1.5 } },
          '坡度：绿 ≤1% / 黄 1–3% / 橙 3–6% / 红 >6%，青蓝为下坡。海拔取每公里首尾、接缝取两侧均值，纵轴按本次海拔范围拉伸。'
          + (gps.flatness_note ? gps.flatness_note : ''))
      )
    }

    function Connector() {
      const theme = useHostTheme()
      const [scope, setScope] = useState(null)       // { home, heuristicActive, hint }
      const [here, setHere] = useState(null)         // 当前工作区路径（来自 uiWorkspace）
      const [health, setHealth] = useState(null)
      const [local, setLocal] = useState([])
      const [localErr, setLocalErr] = useState('')
      // 本机明细批量预取：打开面板后一次把 42 条记录全部解析进内存，
      // 之后点行是「秒开」，不需要一条一条点开等它导入。
      const detailCache = useRef(new Map())
      const [prefetch, setPrefetch] = useState({ total: 0, done: 0, at: 0 })
      const lastScanRef = useRef(0)
      const [rows, setRows] = useState([])           // 云端活动（最多 200 条，接口上限）
      const [rowsTotal, setRowsTotal] = useState(0)
      const [rowsErr, setRowsErr] = useState('')
      const [cloud, setCloud] = useState(null)
      const [cloudErr, setCloudErr] = useState('')
      const [snap, setSnap] = useState(null)
      const [snapErr, setSnapErr] = useState('')
      // 「这一天」视图：1 分钟心率曲线 + 睡眠分期色带 + 静息心率 + 当天课次。
      // 默认取最近一个有数据的日期（云端 summary 的 hr_1min_last）。
      const [dayDate, setDayDate] = useState('')
      const [dayData, setDayData] = useState(null)
      const [dayErr, setDayErr] = useState('')
      // 本机「最细」数据覆盖到哪（/cloud/finest）：区分「这天没心率」与「本机没补拉」
      const [cov, setCov] = useState(null)
      const [dayLoading, setDayLoading] = useState(false)
      const [check, setCheck] = useState(null)
      const [tab, setTab] = useState('cloud')
      const [open, setOpen] = useState(false)
      const [menu, setMenu] = useState(false)            // 上拉菜单（像权限选择器那种）
      const [pos, setPos] = useState({ left: 20, top: 300, below: false })
      const [hover, setHover] = useState(-1)
      const [busy, setBusy] = useState('')
      const [busyT0, setBusyT0] = useState(0)
      const [tick, setTick] = useState(0)
      const [note, setNote] = useState('')
      const [noteKind, setNoteKind] = useState('info')
      const [toast, setToast] = useState(null)
      // 提示条交互：默认 3 秒自动消失；点它一下固定住，点别处或按 Esc 才关。
      const [toastPin, setToastPin] = useState(false)
      const [toastPos, setToastPos] = useState({ right: 20, bottom: 58 })
      const [loading, setLoading] = useState(true)
      const [updatedAt, setUpdatedAt] = useState(0)
      const [range, setRange] = useState('all')          // 'all' | '30' | '90'
      const [typeFilter, setTypeFilter] = useState('all') // 'all' | 'run' | 'walk' | 'cycle' | 'other'
      const [sortDir, setSortDir] = useState('desc')
      const [visibleCount, setVisibleCount] = useState(60)
      // 面板可拖拽缩放：宽高存 localStorage；面板贴右边，改宽度用【左边缘】，改高度用下边缘，左下角两者一起。
      // 尺寸故意不进 React state：进 state 的话松手 setState 要把整棵面板（几十行表格 + 两张图）
      // 重渲染一遍，即使 DOM 不变也会占住那一帧，主观上就是"松手卡一下"。
      // 现在它只是一个 ref + 内联样式，松手没有 React 工作。
      const panelSizeRef = useRef((() => {
        try {
          const raw = JSON.parse(localStorage.getItem('mifit.panelSize') || 'null')
          if (raw && isFinite(raw.w) && isFinite(raw.h)) {
            return { w: Math.max(380, Math.min(960, Math.round(raw.w))), h: Math.max(0, Math.min(1600, Math.round(raw.h))) }
          }
        } catch (e) { /* 隐私模式下读不到就用默认 */ }
        return { w: 468, h: 0 }
      })())
      const panelElRef = useRef(null)
      const panelDrag = useRef(null)
      // 尺寸只有一个写入点：内联 width/height。React 不再通过 style 参与宽高，
      // 所以松手时不存在「state → 样式」的交接，也就没有默认值闪现的那一帧。
      // 拖动期间再加一层 rAF 合并：pointermove 一帧会来好几次，逐次写 style 等于逐次重排。
      const applyPanelSize = (el, size) => {
        if (!el || !size || !isFinite(size.w)) return
        el.style.width = Math.round(size.w) + 'px'
        el.style.height = size.h ? Math.round(size.h) + 'px' : ''
      }
      // ref 回调在 commit 阶段同步跑（早于 paint），所以打开面板的第一帧就是存档尺寸，
      // 不会先按 CSS 默认 468 画一帧再跳到 620。useCallback 固定引用，
      // 否则每次渲染 React 都会先 null 再 el 重挂一次、入场动画跟着重播。
      const attachPanel = useCallback((el) => {
        panelElRef.current = el
        if (!el) return
        applyPanelSize(el, panelSizeRef.current)
        // 入场动画只活 220ms：挂上 is-enter，animationend 就摘掉。
        el.classList.add('is-enter')
        el.addEventListener('animationend', () => el.classList.remove('is-enter'), { once: true })
      }, [])
      const beginResize = (axis) => (ev) => {
        if (ev.button !== 0) return
        ev.preventDefault()
        ev.stopPropagation()
        const el = ev.currentTarget.closest('.mf-panel')
        const rect = el ? el.getBoundingClientRect() : { width: panelSizeRef.current.w, height: window.innerHeight - 64 }
        const onMove = (e) => moveResizeCore(e)
        const onUp = () => endResizeCore()
        // 在 window 上兜底：指针一旦离开 7px 热区，元素上的 pointermove 就收不到了，
        // 那时尺寸会「卡住再跳」，看着也像闪。
        window.addEventListener('pointermove', onMove, true)
        window.addEventListener('pointerup', onUp, true)
        window.addEventListener('pointercancel', onUp, true)
        panelDrag.current = { axis, x0: ev.clientX, y0: ev.clientY, w0: rect.width, h0: rect.height, el, onMove, onUp, raf: 0 }
        try { ev.currentTarget.setPointerCapture(ev.pointerId) } catch (e) { /* 老浏览器 */ }
        if (el) el.classList.add('is-resizing')
      }
      const moveResizeCore = (ev) => {
        const d = panelDrag.current
        if (!d) return
        // 设计宽度 720：再宽下去，纵向堆叠的卡片会被拉成大片空白（图表有自然宽度上限、
      // 热力图与柱状图是定尺元素），观感立刻散掉；宁可在 720 停住也不让布局变形
      const maxW = Math.max(380, Math.min(PANEL_MAX_W, window.innerWidth - 40))
        const maxH = Math.max(360, window.innerHeight - 72)
        const next = { w: panelSizeRef.current.w, h: panelSizeRef.current.h }
        // 左边缘往左拖 = 变宽（面板右边固定），所以是 w0 - dx
        if (d.axis !== 'y') next.w = Math.max(380, Math.min(maxW, Math.round(d.w0 - (ev.clientX - d.x0))))
        if (d.axis !== 'w') next.h = Math.max(360, Math.min(maxH, Math.round(d.h0 + (ev.clientY - d.y0))))
        panelSizeRef.current = next
        if (d.raf) return
        d.raf = requestAnimationFrame(() => {
          d.raf = 0
          applyPanelSize(d.el, panelSizeRef.current)
        })
      }
      const endResizeCore = () => {
        const d = panelDrag.current
        if (!d) return
        panelDrag.current = null
        if (d.raf) { try { cancelAnimationFrame(d.raf) } catch (e) { /* 无 rAF */ } d.raf = 0 }
        try {
          window.removeEventListener('pointermove', d.onMove, true)
          window.removeEventListener('pointerup', d.onUp, true)
          window.removeEventListener('pointercancel', d.onUp, true)
        } catch (e) { /* 忽略 */ }
        const finalSize = { w: panelSizeRef.current.w, h: panelSizeRef.current.h }
        const el = d.el
        if (el) {
          applyPanelSize(el, finalSize)   // 落定最终尺寸（与拖动中同一个来源）
          el.classList.remove('is-resizing')   // 只撤光标/命中限制，不碰动画
        }

        try { localStorage.setItem('mifit.panelSize', JSON.stringify(finalSize)) } catch (e) { /* 隐私模式 */ }
      }
      const moveResize = moveResizeCore
      const endResize = endResizeCore
      const resetPanelSize = () => {
        const next = { w: 468, h: 0 }
        panelSizeRef.current = next
        applyPanelSize(panelElRef.current, next)

        try { localStorage.setItem('mifit.panelSize', JSON.stringify(next)) } catch (e) { /* 隐私模式 */ }
      }
const [scrolled, setScrolled] = useState(0)      // 面板正文已滚动距离，>120 时显示「回到顶部」
      const [detail, setDetail] = useState(null)
      // 本机镜像默认隐藏：App 只保存它自己记录过的课次，永远滞后于云端（现在只有 2 条），
      // 默认显示「本机 2」只会误导。需要逐秒序列时在菜单里手动打开。
      const [showLocal, setShowLocal] = useState(() => {
        try { return localStorage.getItem('mifit.showLocal') === '1' } catch (e) { return false }
      })
      // 自动更新偏好 + 菜单二级页（'main' = 主菜单，'auto' = 自动更新设置）
      const [prefs, setPrefs] = useState(loadPrefs)
      const [menuPage, setMenuPage] = useState('main')
      const setPref = (k, v) => setPrefs((p) => {
        const next = Object.assign({}, p, { [k]: v })
        savePrefs(next)
        return next
      })
      // 插件本体更新：{ state: 'idle'|'checking'|'done'|'error', data, error }
      const [upd, setUpd] = useState({ state: 'idle', data: null, error: null })
      // 菜单每次打开都从主菜单开始，避免上次停在二级页。
      useEffect(() => { if (!menu) setMenuPage('main') }, [menu])
      const [loginOpen, setLoginOpen] = useState(false)
      const [mode, setMode] = useState('sms')        // 'sms' = 手机号验证码（官方主入口）| 'pwd' = 密码
      const [user, setUser] = useState('')
      const [pwd, setPwd] = useState('')
      const [cap, setCap] = useState('')
      const [capUrl, setCapUrl] = useState('')
      const [capBust, setCapBust] = useState(0)
      const [stage, setStage] = useState('')         // '' | 'captcha' | 'code'
      const [smsCode, setSmsCode] = useState('')
      const [masked, setMasked] = useState('')

      const chipRef = useRef(null)
      const menuBoxRef = useRef(null)
      // 刚展开的 250ms 里忽略 scroll/resize 收起：浏览器把焦点元素滚进视口、
      // 宿主重排都会甩出 scroll 事件，菜单「点一下就没了」多半是它干的。
      const menuOpenedAt = useRef(0)
      const panelBodyRef = useRef(null)
      const detailSeq = useRef(0)
      const toastRef = useRef(null)
      const updatedRef = useRef(0)

      // 作用域：路径对比优先，宿主「最近会话」只作兜底。（这段逻辑不允许改）
      useEffect(() => {
        let stop = false
        let timer = null
        const tickFn = async () => {
          const p = currentWorkspacePath()
          const sid = currentSessionId()
          if (!stop) setHere(p)
          try {
            const q = sid ? '?session=' + encodeURIComponent(sid) : ''
            const r = await fetch('/api/mifit/scope' + q, { credentials: 'include', cache: 'no-store' })
            if (!r.ok) throw new Error('HTTP ' + r.status)
            const j = await r.json()
            if (!stop) setScope(j)
          } catch (e) {
            if (!stop) setScope((s) => s || { home: null, heuristicActive: false, hint: 'scope 接口不可用：' + e.message })
          }
        }
        const start = () => {
          if (stop || timer) return
          tickFn()
          timer = setInterval(tickFn, 2000)
        }
        const halt = () => {
          if (timer) { clearInterval(timer); timer = null }
        }
        // 页面不可见时停轮询：后台标签页不该每 2 秒打一次接口。
        const onVis = () => { if (document.hidden) halt(); else start() }
        start()
        document.addEventListener('visibilitychange', onVis)
        return () => {
          stop = true
          halt()
          document.removeEventListener('visibilitychange', onVis)
        }
      }, [])

      // 把本机记录的明细一次性入库：/local/details 一次拿全部（服务端缓存 5 分钟），
      // 逐秒采样点再按条取 /series（只在缺的时候）。打开面板后台完成，
      // 之后点任意一条都是 0 等待 —— 这就是「嵌进同步链路的自动导入」。
      const prefetchDetails = useCallback(async (list) => {
        const items = (list || []).filter((r) => r && r.date)
        if (!items.length) return
        const missing = items.filter((r) => !detailCache.current.has('local:' + (r.date || '') + ' ' + (r.time || '')))
        if (!missing.length) return
        setPrefetch({ total: items.length, done: items.length - missing.length, at: Date.now() })
        let detailMap = {}
        try {
          const d = await get('/local/details')
          detailMap = (d && d.items) || {}
        } catch (e) { /* 服务端还没升级：退回逐条 /activity */ }
        let done = items.length - missing.length
        const queue = missing.slice()
        const worker = async () => {
          while (queue.length) {
            const row = queue.shift()
            const ck = 'local:' + (row.date || '') + ' ' + (row.time || '')
            if (!detailCache.current.has(ck)) {
              try {
                let a = detailMap[(row.date || '') + ' ' + (row.time || '')] || null
                if (!a) {
                  let url = '/activity?date=' + encodeURIComponent(row.date) + '&detail=1'
                  if (row.time) url += '&time=' + encodeURIComponent(row.time)
                  a = await get(url)
                }
                const s = await get('/series?date=' + encodeURIComponent(row.date) + '&step=10')
                if (s && !s.__err) {
                  detailCache.current.set(ck, {
                    row,
                    points: (s && s.points) || [],
                    samples: (s && s.samples) || 0,
                    step: (s && s.step) || 10,
                    csv: s && s.full_csv,
                    splits: (a && a.splits) || null,
                    gps: (a && a.gps) || null,
                    splitsSource: (a && a.splits_source) || '',
                    hr1: (a && a.hr_1min) || null,
                    hr1Note: (a && a.hr_1min_note) || '',
                    timeSplits: (a && a.time_splits) || null,
                    timeSplitsNote: (a && a.time_splits_note) || '',
                    detailError: (a && a.detail_error) || '',
                  })
                }
              } catch (e) { /* 单条失败不影响整批 */ }
            }
            done += 1
            if (done % 3 === 0) setPrefetch((p) => ({ total: p.total, done, at: p.at }))
          }
        }
        await Promise.all([worker(), worker(), worker()])
        setPrefetch({ total: items.length, done: items.length, at: Date.now() })
      }, [])

      const load = useCallback(async (opts) => {
        const quiet = !!(opts && opts.quiet)
        if (!quiet) setLoading(true)
        // 打开面板顺手重扫一次本机镜像（0.5s，VHD 没挂载时直接失败跳过）。
        // 这一步就是「全量导入」：App 同步过的记录会一次性全进来，不用逐条点。
        try {
          if (Date.now() - lastScanRef.current > 60000) {
            lastScanRef.current = Date.now()
            await post('/refresh', {})
          }
        } catch (e) { /* 镜像不可用不影响云端功能 */ }
        try {
          const hlt = await get('/health')
          setHealth(hlt)
        } catch (e) {
          setHealth({ ok: false, error: errMsg(e) })
        }
        try {
          // 本机镜像只有逐秒序列和 /cloud/check 的 local 侧能给出「这一课」的全字段；
          // /activities 是云端权威 CSV（当前 237 行），只在它恰好带 source=vhd 的行时兜底。
          const seen = Object.create(null)
          const merged = []
          const add = (r) => {
            if (!r) return
            const k = rowKey(r)
            if (!seen[k]) { seen[k] = 1; merged.push(r) }
          }
          let firstErr = null
          try {
            const chk = await get('/cloud/check')
            if (chk && chk.ok === false) throw new Error(chk.error || chk.message || '一致性接口失败')
            const pairs = (chk && chk.pairs) || []
            pairs.forEach((p) => add(p && p.local))
          } catch (e) { firstErr = e }
          try {
            const acts = await get('/activities?days=400')
            const list = (acts && (acts.items || acts.activities)) || []
            list.filter((r) => r && r.source === 'vhd').forEach(add)
          } catch (e) { if (!firstErr) firstErr = e }
          setLocal(merged)
          if (!merged.length && firstErr) setLocalErr(errMsg(firstErr))
          else setLocalErr('')
        } catch (e) {
          setLocalErr(errMsg(e))
        }
        try {
          setCloud(await get('/cloud/status'))
          setCloudErr('')
        } catch (e) {
          setCloud(null)
          setCloudErr(errMsg(e))
        }
        try {
          const s = await get('/cloud/summary')
          setSnap(s)
          setSnapErr('')
          setDayDate((d) => d || (s && s.hr_1min_last) || '')
        } catch (e) {
          setSnap(null)
          setSnapErr(errMsg(e))
        }
        // 一次取全部（后端上限 5000），日期筛选与「显示更多」都在本地做。
        try {
          const cl = await get('/cloud/latest?n=5000')
          setRows((cl && cl.items) || [])
          setRowsTotal((cl && cl.total) || 0)
          setRowsErr('')
        } catch (e) {
          setRowsErr(errMsg(e))
        }
        if (!quiet) setLoading(false)
        updatedRef.current = Date.now()
        setUpdatedAt(updatedRef.current)
      }, [])

      useEffect(() => { load() }, [load])

      // 打开就重取一次：芯片上的「本机 N 条」可能是几小时前挂载时算的。
      // 面板开着期间每 60s 静默刷新（quiet 不改 loading，避免每秒闪「刷新中」）。
      // 是否自动刷新由「自动更新」设置决定，关掉后只在打开时读一次。
      useEffect(() => {
        if (!open) return undefined
        load({ quiet: true })
        if (!prefs.autoRefresh) return undefined
        const t = setInterval(() => load({ quiet: true }), 60000)
        return () => clearInterval(t)
      }, [open, load, prefs.autoRefresh])

      // 面板打开后把本机明细批量预取：42 条约 1~2 秒，之后点任何一行都是秒开。
      useEffect(() => {
        if (!open || !local.length) return undefined
        const t = setTimeout(() => { prefetchDetails(local) }, 400)
        return () => clearTimeout(t)
      }, [open, local, prefetchDetails])

      // ── 插件本体更新 ───────────────────────────────────────────────────
      // 只查 GitHub 上的 latest Release；发现新版时按用户偏好决定「只提示」还是
      // 「自动 git 快进安装」。查询失败不影响任何数据功能。
      const REPO_FALLBACK = 'mengxing123456789/dsh-plugin-mifit'
      const cmpVer = (a, b) => {
        const pa = String(a || '').replace(/^v/i, '').split(/[.+-]/)
        const pb = String(b || '').replace(/^v/i, '').split(/[.+-]/)
        for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
          const x = Number(pa[i] || 0)
          const y = Number(pb[i] || 0)
          if (Number.isFinite(x) && Number.isFinite(y) && x !== y) return x > y ? 1 : -1
        }
        return 0
      }
      // 宿主旧版（v1.5.x）没有 /api/mifit/update 时，浏览器直接问 GitHub：
      // api.github.com 支持跨域，拿不到就退到 raw 的 package.json，至少能判「有没有新版」。
      const checkUpdateDirect = useCallback(async () => {
        const current = (scope && scope.version) || ''
        const repo = (scope && scope.repo) || REPO_FALLBACK
        const ok = (latest, tag, url, source, notes) => ({
          ok: true, current, latest, tag, url, notes: notes || '', source, repo,
          updateAvailable: cmpVer(latest, current) > 0,
        })
        try {
          const res = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
            cache: 'no-store', headers: { Accept: 'application/vnd.github+json' },
          })
          if (res.ok) {
            const j = await res.json()
            const tag = String(j.tag_name || '')
            return ok(tag.replace(/^v/i, ''), tag, j.html_url, 'browser_api', String(j.body || '').slice(0, 1400))
          }
        } catch (e) { /* 断网/被拦：走 raw */ }
        try {
          const res = await fetch('https://raw.githubusercontent.com/' + repo + '/main/package.json', { cache: 'no-store' })
          if (res.ok) {
            const p = await res.json()
            const v = String(p.version || '').trim()
            return ok(v, 'v' + v, 'https://github.com/' + repo + '/releases', 'browser_raw')
          }
        } catch (e) { /* 两条都不通 */ }
        return { ok: false, current, repo, error: 'unavailable' }
      }, [scope])

      // 宿主这条路走不通的几种表现：旧宿主没有该接口（404 / 自定义 404 文案）、
      // 网关要求会话（401/403）、方法不对（405）。都改走浏览器直连，不让功能整块废掉。
      const hostUnusable = (msg) => /没有这个接口|not_found|HTTP (401|403|404|405)|unauthorized|forbidden/i.test(String(msg || ''))

      // 更新说明只取第一条有内容的行，够用户判断「要不要现在更」。
      const notesPeek = (s) => {
        const line = String(s || '').split(/\r?\n/)
          .map((x) => x.replace(/^[#*\->\s]+/, '').trim())
          .find((x) => x.length > 1) || ''
        return line.length > 48 ? line.slice(0, 48) + '…' : line
      }

      const checkUpdate = useCallback(async (force) => {
        setUpd((u) => ({ state: 'checking', data: u.data, error: null, hostOutdated: u.hostOutdated }))
        const viaDirect = async (why) => {
          const direct = await checkUpdateDirect()
          setUpd({ state: 'done', data: direct, hostOutdated: true, error: direct.ok ? null : why })
          return direct
        }
        try {
          const data = await get('/api/mifit/update' + (force ? '?force=1' : ''))
          // 宿主回了 200 但内容是失败体（例如网关拦下的 JSON）：一样降级直连。
          if (!(data && data.ok)) {
            const why = (data && (data.message || data.error)) || 'check_failed'
            if (hostUnusable(why)) return await viaDirect('unavailable')
            setUpd({ state: 'done', data, hostOutdated: false, error: why })
            return data
          }
          setUpd({ state: 'done', data, hostOutdated: false, error: null })
          return data
        } catch (e) {
          const msg = String((e && e.message) || e)
          if (hostUnusable(msg)) return await viaDirect('unavailable')
          setUpd({ state: 'error', data: null, error: msg, hostOutdated: false })
          return null
        }
      }, [checkUpdateDirect])

      const openExternal = (url) => {
        let opened = false
        try { opened = !!window.open(url, '_blank', 'noopener,noreferrer') } catch (e) { opened = false }
        if (!opened) {
          try { navigator.clipboard.writeText(url) } catch (e) { /* 剪贴板不可用 */ }
        }
        return opened
      }

      const installUpdate = useCallback(async () => {
        try {
          return await post('/api/mifit/update/apply')
        } catch (e) {
          const msg = String((e && e.message) || e)
          if (hostUnusable(msg)) {
            return { ok: false, error: 'host_outdated', detail: '一键安装要宿主新代码：重载插件（GUI 插件页关→开）后可用' }
          }
          return { ok: false, error: 'request_failed', detail: msg }
        }
      }, [])

      useEffect(() => {
        if (!prefs.pluginCheck) return undefined
        let alive = true
        const tick = async () => {
          // 每 30 分钟最多查一次：刷新页面不该每次都打一遍 GitHub（宿主侧同样有 30 分钟缓存）。
          let lastAt = 0
          try { lastAt = Number(localStorage.getItem('mifit.updAt') || 0) || 0 } catch (e) { lastAt = 0 }
          if (Date.now() - lastAt < 30 * 60 * 1000) return
          try { localStorage.setItem('mifit.updAt', String(Date.now())) } catch (e) { /* 隐私模式 */ }
          const data = await checkUpdate(false)
          if (!alive || !data || !data.ok || !data.updateAvailable) return
          if (prefs.pluginAuto && data.strategy === 'git') {
            const out = await installUpdate()
            if (!alive) return
            const from = (out && out.from) || data.current || '?'
            const to = (out && out.to) || data.latest || '?'
            setToast({
              text: out && out.ok
                ? (from === to ? '插件已是最新 v' + to : '插件已更新 v' + from + ' → v' + to + '，重载插件后生效')
                : '自动更新失败：' + ((out && (out.detail || out.error)) || '未知原因'),
              kind: out && out.ok ? 'ok' : 'err',
              at: Date.now(),
            })
            return
          }
          let seen = ''
          try { seen = localStorage.getItem('mifit.updSeen') || '' } catch (e) { seen = '' }
          if (seen === data.latest) return
          try { localStorage.setItem('mifit.updSeen', data.latest) } catch (e) { /* 隐私模式下写不了 */ }
          setToast({
            text: '插件有新版本 v' + data.latest + '（当前 v' + (data.current || '?') + '），菜单「插件更新」查看',
            kind: 'info',
            at: Date.now(),
          })
        }
        tick()
        const timer = setInterval(tick, 12 * 60 * 60 * 1000)
        return () => { alive = false; clearInterval(timer) }
      }, [prefs.pluginCheck, prefs.pluginAuto, checkUpdate, installUpdate])

      // 切回页面时补一次（30 秒节流），手机端休眠回来也能看到新数据。
      useEffect(() => {
        const onVis = () => {
          if (document.visibilityState !== 'visible') return
          if (Date.now() - (updatedRef.current || 0) < 30000) return
          load({ quiet: true })
        }
        document.addEventListener('visibilitychange', onVis)
        return () => document.removeEventListener('visibilitychange', onVis)
      }, [load])

      // 「这一天」按需加载：只在面板打开且选中日期变化时取，不跟轮询。
      const loadDay = useCallback(async (date) => {
        if (!date) return
        setDayLoading(true)
        try {
          const d = await get('/cloud/day?date=' + encodeURIComponent(date))
          setDayData(d)
          setDayErr('')
        } catch (e) {
          setDayData(null)
          setDayErr(errMsg(e))
        }
        setDayLoading(false)
        // 顺手取一次「本机最细数据补到哪天」：用来区分「真没数据」和「没补拉」。
        get('/cloud/finest').then(setCov).catch(() => setCov(null))
      }, [])
      const pullFinest = useCallback(async (days, incremental = true) => {
        setBusy(incremental ? '补拉心率（增量）' : '补拉心率 ' + days + ' 天')
        setBusyT0(Date.now())
        try {
          const out = await post('/cloud/finest', { days, only: 'heart_rate', incremental })
          if (out && out.ok) {
            const c = out.coverage && out.coverage.heart_rate
            setToast({ text: '补拉完成：' + (c && c.last_date ? '心率已到 ' + c.last_date : '已更新') + '（' + out.seconds + 's）', kind: 'ok', at: Date.now() })
          } else {
            setToast({ text: '补拉失败：' + ((out && (out.error || out.hint)) || '未知原因'), kind: 'err', at: Date.now() })
          }
        } catch (e) {
          setToast({ text: '补拉失败：' + errMsg(e), kind: 'err', at: Date.now() })
        }
        setBusy('')
        loadDay(dayDate)
      }, [dayDate, loadDay])

      // 某晚没有分期时的一键补拉：只补睡眠（含 segment_details），通常十几秒。
      const pullSleep = useCallback(async () => {
        setBusy('补拉睡眠分期')
        setBusyT0(Date.now())
        try {
          const out = await post('/cloud/finest', { days: 30, only: 'sleep', incremental: true })
          if (out && out.ok) {
            const c = out.coverage && out.coverage.sleep
            setToast({ text: '睡眠分期已更新：' + (c && c.last_night ? '到 ' + c.last_night : '已更新') + '（' + out.seconds + 's）', kind: 'ok', at: Date.now() })
          } else {
            setToast({ text: '补拉失败：' + ((out && (out.error || out.hint)) || '未知原因'), kind: 'err', at: Date.now() })
          }
        } catch (e) {
          setToast({ text: '补拉失败：' + errMsg(e), kind: 'err', at: Date.now() })
        }
        setBusy('')
        loadDay(dayDate)
      }, [dayDate, loadDay])

      useEffect(() => {
        if (!open || !dayDate) return
        loadDay(dayDate)
      }, [open, dayDate, loadDay])

      useEffect(() => {
        if (!busy) return undefined
        const t = setInterval(() => setTick(Date.now()), 500)
        return () => clearInterval(t)
      }, [busy])

      // 提示条：默认 3 秒自动消失；点它固定后不再计时。
      useEffect(() => {
        if (!toast || busy || toastPin) return undefined
        const t = setTimeout(() => setToast(null), 3000)
        return () => clearTimeout(t)
      }, [toast, busy, toastPin])

      // 固定态：点提示条以外的地方就收起（和菜单同一套处理）。
      useEffect(() => {
        if (!toastPin) return undefined
        const onDown = (e) => {
          if (toastRef.current && toastRef.current.contains(e.target)) return
          setToastPin(false)
          setToast(null)
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('touchstart', onDown, true)
        return () => {
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('touchstart', onDown, true)
        }
      }, [toastPin])

      // 面板打开时提示条让位（面板正文本来就有同一条消息）。
      useEffect(() => {
        if (!open) return
        setToast(null)
        setToastPin(false)
      }, [open])

      // 位置：钉在胶囊正上方（右边缘对齐胶囊右边缘），不再猜祖先容器。
      // 只信胶囊自己的 rect：它一定在输入区那一行，量它永远不会跑到屏幕顶上。
      useEffect(() => {
        if (!toast && !busy) return undefined
        let raf = 0
        const place = () => {
          const chip = chipRef.current
          const vv = window.visualViewport
          const vh = (vv && vv.height) || window.innerHeight || 0
          const vw = (vv && vv.width) || window.innerWidth || 0
          const r = chip ? chip.getBoundingClientRect() : null
          if (!r || (!r.width && !r.height)) {
            setToastPos((p) => (p.right === 20 && p.bottom === 58 ? p : { right: 20, bottom: 58 }))
            return
          }
          const bottom = Math.round(Math.min(Math.max(vh - 24, 12), Math.max(12, vh - r.top + 6)))
          const right = Math.round(Math.min(Math.max(vw - 12, 12), Math.max(12, vw - r.right)))
          setToastPos((p) => (p.bottom === bottom && p.right === right ? p : { right, bottom }))
        }
        const schedule = () => {
          if (raf) return
          raf = window.requestAnimationFrame(() => { raf = 0; place() })
        }
        schedule()
        place()   // 首帧就位，避免从默认位置跳一下
        window.addEventListener('resize', schedule)
        window.addEventListener('scroll', schedule, true)
        // 输入框变高（多行文本）会把胶囊顶上去，尺寸变化也得跟着重新量。
        let ro = null
        if (typeof window.ResizeObserver === 'function' && chipRef.current) {
          ro = new window.ResizeObserver(schedule)
          ro.observe(chipRef.current)
        }
        return () => {
          if (raf) window.cancelAnimationFrame(raf)
          window.removeEventListener('resize', schedule)
          window.removeEventListener('scroll', schedule, true)
          if (ro) ro.disconnect()
        }
      }, [toast, busy])

      // 菜单打开时把焦点交给第一项；Esc 关闭并把焦点还给胶囊。
      useEffect(() => {
        if (!menu) return undefined
        const box = menuBoxRef.current
        if (box) {
          const first = box.querySelector('[role="menuitem"]:not([disabled])')
          if (first) first.focus()
        }
        // 只在「页面滚动把胶囊带偏」时收起。菜单自己内部滚动（二级页内容长）不算，
        // 以前用 capture 监听所有 scroll，点一下、聚焦一下都能把菜单关掉。
        const onScroll = (e) => {
          if (Date.now() - menuOpenedAt.current < 250) return
          const t = e && e.target
          if (t && t.nodeType === 1) {
            if (menuBoxRef.current && menuBoxRef.current.contains(t)) return
            if (chipRef.current && chipRef.current.contains(t)) return
          }
          setMenu(false)
        }
        window.addEventListener('resize', onScroll)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          window.removeEventListener('resize', onScroll)
          window.removeEventListener('scroll', onScroll, true)
        }
      }, [menu])

      // 点菜单和胶囊以外的地方就收起（替代全屏透明遮罩）。
      useEffect(() => {
        if (!menu) return undefined
        const onDown = (e) => {
          const t = e.target
          if (menuBoxRef.current && menuBoxRef.current.contains(t)) return
          if (chipRef.current && chipRef.current.contains(t)) return
          setMenu(false)
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('touchstart', onDown, true)
        return () => {
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('touchstart', onDown, true)
        }
      }, [menu])

      useEffect(() => {
        if (!menu && !open && !toastPin) return undefined
        const onKey = (e) => {
          if (e.key !== 'Escape' || e.isComposing) return
          if (menu) {
            e.preventDefault()
            setMenu(false)
            if (chipRef.current) chipRef.current.focus()
          } else if (open) {
            e.preventDefault()
            setOpen(false)
            if (chipRef.current) chipRef.current.focus()
          } else if (toastPin) {
            e.preventDefault()
            setToastPin(false)
            setToast(null)
          }
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [menu, open, toastPin])

      useEffect(() => { setVisibleCount(60) }, [range, sortDir, tab])

      // 切表、改筛选或改排序时收起详情，并让还在路上的 /series 响应失效，避免旧行把新表顶开。
      useEffect(() => {
        detailSeq.current += 1
        setDetail(null)
      }, [tab, range, sortDir])

      const elapsed = busy && busyT0 ? Math.max(0, Math.round(((tick || busyT0) - busyT0) / 1000)) : 0
      // 忙的时候进度（标签 + 秒数 + 进度条）只出现在提示条上；胶囊不再重复刷一遍同样的字。
      // 面板打开时提示条让位，这时才让胶囊接管这段文字。
      const toastShowsProgress = !!busy && !open
      const BUSY_LABEL = {
        sync: '重扫本机镜像', cloudsync: '云端全量同步', cloud: '免扫码续期', check: '一致性校验',
        login: '账号密码登录', sms: '发送短信验证码', smsv: '验证短信登录', logout: '清除登录态',
      }

      const begin = (kind, text) => {
        const t0 = Date.now()
        setBusy(kind); setBusyT0(t0); setTick(t0)
        setNote(text); setNoteKind('info')
        setToastPin(false)
        setToast({ text, kind: 'info', at: t0 })
      }
      const finish = (text, kind) => {
        const k = kind || 'info'
        setNote(text); setNoteKind(k)
        setToastPin(false)
        // 面板开着时结果就写在面板正文里；此时再挂一个 toast 会在关面板后「晚点才冒出来」。
        if (open) { setToast(null); return }
        setToast({ text, kind: k, at: Date.now() })
      }

      const sync = async () => {
        begin('sync', '正在重扫本机镜像…')
        const t0 = Date.now()
        try {
          const r = await post('/refresh')
          const wall = ((Date.now() - t0) / 1000).toFixed(1)
          const found = r && r.records_found !== undefined ? r.records_found : '—'
          const scan = r && r.scan_ms !== undefined ? r.scan_ms : 0
          finish('已重扫本机镜像：' + found + ' 条 · 扫描 ' + scan + 'ms · 耗时 ' + wall + 's', 'ok')
          await load()
        } catch (e) {
          finish('扫描失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const relogin = async () => {
        begin('cloud', '正在用本机 passToken 续期…')
        try {
          const r = await post('/cloud/refresh')
          if (r && r.ok) finish(r.message || '免扫码续期成功', 'ok')
          else finish('续期失败：' + ((r && (r.error || r.desc)) || '未知'), 'err')
          await load()
        } catch (e) {
          finish('续期失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const cloudSync = async (opts) => {
        // quiet：后台自动同步。不弹「正在同步」和「同步完成」提示，失败才提示。
        const quiet = !!(opts && opts.quiet)
        if (quiet) setBusy('cloudsync')
        else begin('cloudsync', '正在增量同步（运动 + 睡眠 + 心率 + 步数）…')
        const t0 = Date.now()
        const badSteps = (r) => (r && Array.isArray(r.steps) ? r.steps.filter((s) => s.rc !== 0) : [])
        // 服务端把原因写在 message / hint / steps[].err 里，error/desc 只有少数路径才有。
        // 之前只读 error/desc，于是 401 那种失败在面板上显示成「云端同步失败：未知」。
        const failText = (r) => {
          if (!r) return '服务没有返回内容'
          const msg = r.message || r.error || r.desc || r.code || '同步失败'
          const bad = badSteps(r)
          const first = bad.find((s) => (s.err && s.err.length) || (s.tail && s.tail.length))
          // 优先报 stderr 那行（「HTTP Error 401: Unauthorized」这种才是原因），
          // tail 里多是「[session] userId=…」这类噪声，只在没有 stderr 时兜底。
          const line = first
            ? ([].concat(first.err || []).filter(Boolean).slice(-1)[0] || '')
            : ''
          const bits = []
          if (line && !/^\s*\[session\]/i.test(String(line))) bits.push(String(line).trim().slice(0, 80))
          if (r.hint) bits.push(String(r.hint).replace(/；已有 CSV[^。]*。?\s*$/, '').trim().slice(0, 90))
          return bits.length ? msg + ' —— ' + bits.join('；') : msg
        }
        const needRefresh = (r) => {
          if (!r) return false
          if (r.code === 'token_expired') return true
          const blob = JSON.stringify([r.steps || [], r.message || '', r.error || '', r.hint || ''])
          return /401|Unauthorized/i.test(blob)
        }
        try {
          let r = await post('/cloud/sync')
          if (r && !r.ok && needRefresh(r)) {
            // serviceToken 会在 TTL 之内就失效（2026-12-06 实测第 3 天就 401）。
            // 按实际回包反应：先免扫码续票，再重跑一次同步；续不成才报错。
            const rf = await post('/cloud/refresh').catch(() => null)
            if (rf && rf.ok) {
              r = await post('/cloud/sync')
            } else {
              const rfMsg = rf ? (rf.message || rf.error || rf.desc || '未知') : '续期接口没响应'
              finish('云端同步失败：token 过期，免扫码续票也没成功——' + rfMsg
                + '；同步这边：' + failText(r), 'err')
              setBusy('')
              await load()
              return
            }
          }
          if (r && r.ok) {
            const bad = badSteps(r)
            const wall = ((Date.now() - t0) / 1000).toFixed(1)
            const base = '云端同步完成：' + (r.activities || 0) + ' 条运动 · '
              + (r.sleep_nights || 0) + ' 晚睡眠 · 耗时 ' + wall + 's'
              + (r.refresh && r.refresh.ok ? '（token 已自动续期）' : '')
            if (quiet) { /* 后台同步成功不打扰，只更新数字 */ }
            else if (bad.length) finish('部分步骤失败（' + bad.map((s) => s.step).join('、') + '）。' + base, 'warn')
            else finish(base, 'ok')
            setSnap(r)
          } else {
            finish('云端同步失败：' + failText(r), 'err')
          }
          await load()
        } catch (e) {
          finish('云端同步失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      // 自动同步云端：定时器只在设置打开时建一次，回调走 ref 取最新的函数/状态，
      // 这样 busy/cloud 变化不会重建定时器（重建会把「每 10 分钟」变成「每次渲染后重计时」）。
      const cloudSyncRef = useRef(null)
      cloudSyncRef.current = cloudSync
      const busyRef = useRef('')
      busyRef.current = busy
      const cloudRef = useRef(null)
      cloudRef.current = cloud
      useEffect(() => {
        if (!prefs.autoCloud) return undefined
        const AUTO_MS = 10 * 60 * 1000
        const t = setInterval(() => {
          if (document.visibilityState !== 'visible') return   // 后台标签页不跑
          if (busyRef.current) return                          // 正在同步/登录就跳过这一轮
          if (!cloudRef.current || !cloudRef.current.logged_in) return
          cloudSyncRef.current({ quiet: true })
        }, AUTO_MS)
        return () => clearInterval(t)
      }, [prefs.autoCloud])

      const runCheck = async () => {
        begin('check', '正在把本机逐秒统计与云端聚合值逐条对照…')
        try {
          const r = await get('/cloud/check')
          setCheck(r)
          if (!r || r.ok === false) finish('校验失败：' + ((r && r.error) || '未知'), 'err')
          else finish(r.pairs && r.pairs.length ? '校验完成：' + r.pairs.length + ' 组配对' : '校验完成：没有可配对课次', 'ok')
        } catch (e) {
          setCheck(null)
          finish('校验失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const doSmsSend = async () => {
        begin('sms', '正在请求小米发送验证码…')
        try {
          const r = await post('/cloud/sms/start', { phone: user, captcha: cap })
          if (r && r.ok) {
            finish('已登录 · ' + (r.user_id || ''), 'ok')
            setLoginOpen(false); setStage(''); setPwd(''); setCap(''); setCapUrl(''); setSmsCode('')
          } else if (r && r.need_captcha) {
            setCapUrl(r.captcha_url || ''); setCapBust((x) => x + 1); setStage('captcha')
            finish('小米要图形验证码（' + (r.desc || r.code || '') + '）：填图里 4–6 位字符，再点「发送验证码」', 'warn')
          } else if (r && r.need_code) {
            setStage('code'); setMasked(r.masked || '')
            finish('短信已发到 ' + (r.masked || user) + '（10 分钟内有效）：填 6 位验证码，再点「完成登录」', 'info')
          } else {
            finish('发码失败：' + ((r && (r.desc || r.code)) || '未知'), 'err')
          }
          await load()
        } catch (e) {
          finish('发码失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const doSmsVerify = async () => {
        begin('smsv', '正在验证短信验证码…')
        try {
          const r = await post('/cloud/sms/verify', { code: smsCode })
          if (r && r.ok) {
            finish((r.message || '登录成功') + (r.user_id ? ' · 账号 ' + r.user_id : '') + ' · 现在可以直接拉云端全量了', 'ok')
            setLoginOpen(false); setStage(''); setSmsCode(''); setCap(''); setCapUrl('')
          } else {
            finish('验证码登录失败：' + ((r && (r.desc || r.code)) || '未知'), 'err')
          }
          await load()
        } catch (e) {
          finish('验证码登录失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const doLogin = async () => {
        begin('login', '正在登录小米账号…')
        try {
          const r = await post('/cloud/login', { user, password: pwd, captcha: cap })
          if (r && r.ok) {
            finish((r.message || '登录成功') + (r.user_id ? ' · 账号 ' + r.user_id : ''), 'ok')
            setLoginOpen(false); setPwd(''); setCap(''); setCapUrl('')
          } else if (r && r.need_captcha) {
            setCapUrl(r.captcha_url || ''); setCapBust((x) => x + 1)
            finish('需要验证码（' + (r.desc || r.code || '') + '），填下面这张图再点登录', 'warn')
          } else {
            finish('登录失败：' + ((r && (r.desc || r.code)) || '未知'), 'err')
          }
          await load()
        } catch (e) {
          finish('登录失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const doLogout = async () => {
        begin('logout', '正在清除本机登录态…')
        try {
          const r = await post('/cloud/logout')
          finish((r && r.message) || '已清除本机登录态', 'ok')
          await load()
        } catch (e) {
          finish('清除失败：' + errMsg(e), 'err')
        }
        setBusy('')
      }

      const openMenu = () => {
        // 抽屉开着时，胶囊就是「关闭」：不再把菜单叠到面板上。
        if (open) { closePanel(); return }
        const el = chipRef.current
        if (!el) return
        const r = el.getBoundingClientRect()
        const W = 272
        const M = 8
        const vw = window.innerWidth || 1024
        const left = Math.round(Math.min(Math.max(M, r.left + r.width / 2 - W / 2), Math.max(M, vw - W - M)))
        // 默认向上展开（底边钉在胶囊上方 8px）；上方放不下就翻到胶囊下面。
        const below = r.top - M < 484
        setPos({ left, top: below ? Math.round(r.bottom + M) : Math.max(M, Math.round(r.top - M)), below })
        menuOpenedAt.current = Date.now()
        setMenu(true)
        setHover(-1)
      }

      const closePanel = () => {
        setOpen(false)
        setToast(null)
        setToastPin(false)
        if (chipRef.current) chipRef.current.focus()
      }

      // 面板正文滚动：记住位置（决定要不要显示「回到顶部」），并顺手把详情收起，
      // 免得用户在长表里滚到一半被旧详情卡住。
      const onPanelScroll = (e) => {
        const t = e && e.currentTarget
        setScrolled(t ? t.scrollTop : 0)
      }

      const scrollTop = () => {
        const box = panelBodyRef.current
        if (box) box.scrollTo ? box.scrollTo({ top: 0, behavior: 'smooth' }) : (box.scrollTop = 0)
        setScrolled(0)
      }

      const onMenuKey = (e) => {
        if (e.key === 'Escape' || (e.key === 'ArrowLeft' && menuPage === 'auto')) {
          e.preventDefault(); e.stopPropagation()
          // 二级页先退回主菜单，再按一次才关；跟系统菜单一致。
          if (menuPage === 'auto') { setMenuPage('main'); return }
          setMenu(false)
          if (chipRef.current) chipRef.current.focus()
          return
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End' && e.key !== 'Tab') return
        if (e.key === 'Tab') {
          e.preventDefault()
          setMenu(false)
          if (chipRef.current) chipRef.current.focus()
          return
        }
        const box = menuBoxRef.current
        if (!box) return
        const items = Array.prototype.slice.call(box.querySelectorAll('[role="menuitem"]:not([disabled])'))
        if (!items.length) return
        e.preventDefault()
        const idx = items.indexOf(document.activeElement)
        let next
        if (e.key === 'Home') next = 0
        else if (e.key === 'End') next = items.length - 1
        else if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % items.length
        else next = idx <= 0 ? items.length - 1 : idx - 1
        items[next].focus()
      }

      const loadSeries = (key, row) => {
        const seq = detailSeq.current + 1
        detailSeq.current = seq
        setDetail({ key, row, loading: true })
        const date = row && row.date
        const tm = row && row.time
        // 逐秒序列（本机）与每公里分段（1 Hz GPS）并行取；任一失败都不影响另一个。
        const pSeries = get('/series?date=' + encodeURIComponent(date || '') + '&step=10')
          .catch((e) => ({ __err: errMsg(e) }))
        let aggUrl = '/activity?date=' + encodeURIComponent(date || '') + '&detail=1'
        if (tm) aggUrl += '&time=' + encodeURIComponent(tm)
        const pSplits = get(aggUrl).catch(() => null)
        Promise.all([pSeries, pSplits]).then(([s, a]) => {
          if (detailSeq.current !== seq) return
          const sp = (a && a.splits) || null
          const common = {
            key, row,
            splits: sp,
            gps: (a && a.gps) || null,
            splitsSource: (a && a.splits_source) || '',
            hr1: (a && a.hr_1min) || null,
            hr1Note: (a && a.hr_1min_note) || '',
            timeSplits: (a && a.time_splits) || null,
            timeSplitsNote: (a && a.time_splits_note) || '',
            detailError: (a && a.detail_error) || '',
          }
          if (s && s.__err) {
            setDetail(Object.assign({}, common, { error: s.__err }))
            return
          }
          setDetail(Object.assign({}, common, {
            points: (s && s.points) || [],
            samples: (s && s.samples) || 0,
            step: (s && s.step) || 10,
            csv: s && s.full_csv,
          }))
          detailCache.current.set('local:' + (date || '') + ' ' + (tm || ''), Object.assign({}, common, {
            points: (s && s.points) || [],
            samples: (s && s.samples) || 0,
            step: (s && s.step) || 10,
            csv: s && s.full_csv,
          }))
        })
      }

      // 没有本机逐秒序列时，退到云端能给的三种东西：
      //   ① splits      每公里分段（导出包 1 Hz GPS 轨迹，231/237）
      //   ② hr_1min     课次时间窗内的 1 分钟心率点（236/237）
      //   ③ time_splits 没有 GPS 时按 5 分钟切的心率段（给距离 0 的室内课用）
      // App 里点开一条运动看到的每公里配速/心率就是 ①；② ③ 是「有些还是没有」的补丁。
      const loadAgg = (key, row) => {
        const seq = detailSeq.current + 1
        detailSeq.current = seq
        setDetail({ key, row, loading: true })
        const date = row && row.date
        const tm = row && row.time
        let url = '/activity?date=' + encodeURIComponent(date || '') + '&detail=1'
        // 同一天可能有好几节课（2026-09-07 有 4 条）；带 time 才不会取错那一节。
        if (tm) url += '&time=' + encodeURIComponent(tm)
        get(url)
          .then((a) => {
            if (detailSeq.current !== seq) return
            const sp = (a && a.splits) || null
            const hr1 = (a && a.hr_1min) || null
            const ts = (a && a.time_splits) || null
            setDetail({
              key, row,
              agg: !(sp || hr1 || ts),
              splits: sp,
              gps: (a && a.gps) || null,
              splitsSource: (a && a.splits_source) || '',
              hr1: hr1,
              hr1Note: (a && a.hr_1min_note) || '',
              timeSplits: ts,
              timeSplitsNote: (a && a.time_splits_note) || '',
              detailError: (a && a.detail_error) || '',
            })
          })
          .catch((e) => {
            if (detailSeq.current !== seq) return
            setDetail({ key, row, agg: true, aggError: errMsg(e) })
          })
      }

      const hasLocalSeries = (row) => {
        const date = row && row.date
        if (!date) return false
        // /series 只认日期；同一天有两节课时，用开始时间对齐，宁可退回聚合值也不画错曲线。
        return local.some((l) => l && l.date === date && (!row.time || !l.time || l.time === row.time))
      }

      const openDetail = (key, row, kind) => {
        if (detail && detail.key === key) {
          detailSeq.current += 1
          setDetail(null)
          return
        }
        if (!row || !row.date) {
          detailSeq.current += 1
          setDetail({ key, row: row || {}, agg: true })
          return
        }
        // 批量预取命中：直接展示，点击到出现 0 等待。
        const cached = kind === 'local'
          ? detailCache.current.get('local:' + (row.date || '') + ' ' + (row.time || ''))
          : null
        if (cached) {
          detailSeq.current += 1
          setDetail(Object.assign({}, cached, { key, row }))
          return
        }
        if (kind !== 'local' && !hasLocalSeries(row)) {
          loadAgg(key, row)
          return
        }
        loadSeries(key, row)
      }

      const retryDetail = () => {
        if (!detail || !detail.row) return
        // 有本机逐秒序列（或刚才就是走 /series 那条路）→ 重取逐秒；否则重取云端那几层。
        if (detail.agg || !hasLocalSeries(detail.row)) loadAgg(detail.key, detail.row)
        else loadSeries(detail.key, detail.row)
      }

      if (scope === null) return null
      // 判定优先级：① 工作区路径对比（最准）② 会话目录（宿主按 session id 反查）
      // ③ 最近活跃会话目录（兜底：拿不到 session id 时，比较「最近改动的会话目录名」）。
      // 都拿不到就隐藏，宁可不显示也不串区。
      let active
      if (here && scope.home) active = normPath(here) === normPath(scope.home)
      else if (scope.sessionActive !== null && scope.sessionActive !== undefined) active = scope.sessionActive === true
      else active = scope.heuristicActive === true
      if (!active) return null

      const online = !!(health && health.ok)
      const localCount = local.length
      const cloudCount = (snap && snap.activities) || rowsTotal || rows.length
      // 负荷口径：小米原始值 / TRIMP / rTSS（口径只影响展示与聚合，见 loadOf 注释）
      const loadKind = prefs.loadMetric === 'trimp' || prefs.loadMetric === 'rtss' ? prefs.loadMetric : 'mi'
      const prof = loadProfileOf(rows)
      const rowsL = withLoadMetric(rows, loadKind, prof)
      const cloudSorted = sortByDate(rowsL, sortDir)
      const cloudFiltered = filterByRange(cloudSorted, range)
        .filter((a) => typeFilter === 'all' || typeGroup(a && a.type) === typeFilter)
      const cloudView = cloudFiltered.slice(0, visibleCount)
      const localView = sortByDate(local, sortDir)
      const tr = trainingModel(rowsL)
      const hist = historyModel(rowsL)
      const eff = efficiencyModel(rowsL)

      // 胶囊本体：只显示「● 小米运动健康 · 8 分钟前」，条数一律不显示（用户要求），
      // 动作全部收进上拉菜单（像权限选择器那样）。
      const chip = h('button', {
        ref: chipRef,
        type: 'button',
        'aria-haspopup': 'menu',
        'aria-expanded': menu ? 'true' : 'false',
        'aria-controls': 'mifit-menu',
        'aria-label': '小米运动健康' + (snap && snap.last_sync ? '，' + relAge(snap.last_sync) : '') + '，打开操作菜单',
        onClick: () => { if (menu) { setMenu(false); return } openMenu() },
        onKeyDown: (e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (!menu) openMenu()
          }
        },
        title: busy
          ? (BUSY_LABEL[busy] || '处理中') + '：已用 ' + elapsed + ' 秒，点开可查看进度'
          : '小米运动健康：上次同步 ' + (snap && snap.last_sync ? relAge(snap.last_sync) : '未知') + '，点开是操作菜单（同步 / 云端全量 / 详情 / 账号）',
        'aria-busy': busy ? 'true' : 'false',
        className: 'mf-chip',
      },
        h('span', {
          'aria-hidden': 'true',
          className: 'mf-chip__dot',
          'data-state': busy ? 'busy' : (online ? 'up' : 'down'),
        }),
        h('span', { className: 'mf-chip__name' }, '小米运动健康'),
        h('span', { 'aria-hidden': 'true', className: 'mf-chip__sep' }, '·'),
        h('span', { className: 'mf-chip__meta' },
          busy
            ? (toastShowsProgress
              // 提示条已经在报进度，这里只留状态点，不再报第二遍秒数
              ? (snap && snap.last_sync ? relAge(snap.last_sync) : '同步中')
              : h(Fragment, { key: 'busy' },
                  h('span', { className: 'mf-spin' }, ico('spinner')),
                  ' ' + (BUSY_LABEL[busy] || '处理中') + ' · ' + elapsed + 's'))
            : (snap && snap.last_sync ? relAge(snap.last_sync) : '未同步')),
        h('span', { className: 'mf-chip__caret' }, ico('chevronDown', 11)),
      )

      const itemStyle = (i, o) => ({
        color: o && o.danger ? C.err : C.fg,
        opacity: o && o.busy ? 0.6 : 1,
      })

      const item = (i, label, hint, onClick, opts) => {
        const o = opts || {}
        return h('button', {
          key: i, type: 'button', role: 'menuitem', tabIndex: -1, disabled: !!o.busy,
          className: 'mf-menu__item',
          'data-hover': hover === i ? '1' : undefined,
          'data-danger': o.danger ? '1' : undefined,
          'data-disabled': o.disabled ? '1' : undefined,
          'aria-disabled': o.disabled ? 'true' : undefined,
          title: o.title || label,
          onClick: () => { if (!o.keepOpen) setMenu(false); onClick() },
          onMouseEnter: () => setHover(i), onMouseLeave: () => setHover(-1),
          style: itemStyle(i, o),
        },
          h('span', { className: 'mf-menu__item-main' },
            o.busy ? h('span', { className: 'mf-loading' },
              h('span', { className: 'mf-spin' }, ico('spinner')), label) : label),
          hint ? h('span', { className: 'mf-menu__hint' }, hint) : null,
        )
      }

      const sect = (k, text) => h('div', { key: 'sect' + k, className: 'mf-menu__sect', 'aria-hidden': 'true' }, text)
      const metaLine = (k, text) => h('div', { key: 'meta' + k, className: 'mf-menu__meta' }, text)

      const scopeVersion = (scope && scope.version) || ''
      const updOk = !!(upd.data && upd.data.ok)
      const updLatest = (upd.data && upd.data.latest) || ''
      const updStrategy = (upd.data && upd.data.strategy) || 'unknown'
      const canInstall = !!(updOk && upd.data.updateAvailable && updStrategy === 'git' && !upd.hostOutdated)
      const installWhy = upd.hostOutdated
        ? '宿主旧版：重载插件后可用'
        : !updOk
          ? '先检查更新'
          : !upd.data.updateAvailable
            ? '已是最新，无需安装'
            : updStrategy !== 'git'
              ? '非 git 安装：按发布页说明手动更新'
              : 'git pull --ff-only；有本地改动会拒绝'
      const updHint = upd.state === 'checking'
        ? '检查中…'
        : updOk
          ? (upd.data.updateAvailable
            ? 'v' + (upd.data.current || scopeVersion || '?') + ' → v' + updLatest
            : 'v' + (scopeVersion || upd.data.current || '?') + ' · 已最新')
          : upd.hostOutdated
            ? 'v' + (scopeVersion || '?') + ' · 查不到新版'
            : upd.state === 'error' ? '检查失败 · 点此重试' : '点此检查'
      const onCheckUpdate = async () => {
        const d = await checkUpdate(true)
        if (!d || !d.ok) {
          setToast({
            text: '检查更新失败：' + ((d && (d.message || d.error)) || (upd && upd.error) || '网络不可用'),
            kind: 'err', at: Date.now(),
          })
          return
        }
        setToast({
          text: d.updateAvailable
            ? '发现新版本 v' + d.latest + (d.source && d.source.startsWith('browser') ? '（浏览器直连查询）' : '')
            : '已是最新版本 v' + (d.current || scopeVersion || '?'),
          kind: d.updateAvailable ? 'info' : 'ok',
          at: Date.now(),
        })
      }
      const onInstallUpdate = async () => {
        if (!canInstall) {
          setToast({ text: '暂不能一键安装：' + installWhy, kind: 'info', at: Date.now() })
          return
        }
        setUpd((u) => ({ ...u, state: 'installing' }))
        const out = await installUpdate()
        setUpd((u) => ({ ...u, state: 'done' }))
        const from = (out && out.from) || (upd.data && upd.data.current) || '?'
        const to = (out && out.to) || updLatest || '?'
        setToast({
          text: out && out.ok
            ? (from === to ? '插件已是最新 v' + to : '插件已更新 v' + from + ' → v' + to + '，重载插件后生效')
            : '安装失败：' + ((out && (out.detail || out.error)) || '未知原因'),
          kind: out && out.ok ? 'ok' : 'err',
          at: Date.now(),
        })
      }
      const onOpenRelease = () => {
        const url = (upd.data && upd.data.url)
          || ('https://github.com/' + ((upd.data && upd.data.repo) || REPO_FALLBACK) + '/releases')
        const opened = openExternal(url)
        setToast({
          text: opened ? '已打开发布页' : '链接已复制到剪贴板',
          kind: 'info', at: Date.now(),
        })
      }

      const menuNode = menu ? h('div', {
        id: 'mifit-menu',
        ref: menuBoxRef,
        role: 'menu',
        'aria-label': '小米运动健康 操作菜单',
        'aria-orientation': 'vertical',
        'data-mifit-portal': createPortal ? 'body' : 'inline',
        onKeyDown: onMenuKey,
        className: 'mf-menu',
        style: {
          left: pos.left, top: pos.top,
          transform: 'translateY(var(--mf-menu-y))',
          '--mf-menu-y': pos.below ? '0px' : '-100%',
          '--mf-menu-origin': pos.below ? 'top center' : 'bottom center',
        },
      },
        h('div', { className: 'mf-menu__head' },
          menuPage === 'auto'
            ? h('button', {
              type: 'button', className: 'mf-menu__back', 'aria-label': '返回主菜单', title: '返回（Esc）',
              onClick: () => setMenuPage('main'),
            }, '‹')
            : null,
          h('div', { className: 'mf-menu__label', 'aria-hidden': 'true' },
            menuPage === 'auto' ? '自动更新' : '数据',
            menuPage === 'auto'
              ? h('em', null, '只存在本机')
              : (snap && snap.last_sync
                ? h('em', null, '同步于 ' + fmtClock(snap.last_sync, '—'))
                : null)),
          h('button', {
            type: 'button', className: 'mf-menu__x', 'aria-label': '关闭菜单', title: '关闭（Esc）',
            onClick: () => setMenu(false),
          }, ico('close', 12)),
        ),
        menuPage === 'auto'
          ? [
            sect(1, '插件本体'),
            item(10, upd.state === 'checking' ? '检查中…' : '检查更新', updHint, onCheckUpdate,
              { keepOpen: true, busy: upd.state === 'checking', title: '立刻查一次 GitHub 最新 Release（强制，不走 30 分钟缓存）' }),
            item(11, upd.state === 'installing' ? '安装中…' : '安装更新',
              canInstall ? 'v' + (upd.data && upd.data.current) + ' → v' + updLatest : installWhy,
              onInstallUpdate,
              { keepOpen: true, busy: upd.state === 'installing', disabled: !canInstall, title: installWhy }),
            item(12, '打开发布页', 'Releases', onOpenRelease,
              { keepOpen: true, title: '在浏览器打开 GitHub Releases；弹窗被拦时把链接复制到剪贴板' }),
            metaLine(1, '当前 v' + (scopeVersion || '?')
              + (updOk ? ' · 最新 v' + (updLatest || '?') : '')
              + (upd.data && upd.data.checked_at ? ' · 查于 ' + fmtClock(upd.data.checked_at, '—') : '')
              + (upd.data && upd.data.source
                ? ' · ' + ({ api: 'API', redirect: 'Release 跳转', raw: 'raw 清单' }[upd.data.source] || '浏览器直连')
                : '')
              + (upd.data && upd.data.cached ? ' · 缓存' : '')),
            updOk && upd.data.notes
              ? h('div', {
                key: 'meta-notes',
                className: 'mf-menu__meta mf-menu__notes',
                title: String(upd.data.notes).slice(0, 600),
              }, '更新说明：' + notesPeek(upd.data.notes))
              : null,
            upd.hostOutdated
              ? h('div', { key: 'meta2', className: 'mf-menu__meta' },
                h('span', { className: 'mf-menu__warn' }, '宿主还是旧版：一键安装要重载插件（GUI 插件页关→开）后可用；查询已自动改走浏览器直连。'))
              : null,
            h('div', { key: 'sep1', className: 'mf-menu__sep', 'aria-hidden': 'true' }),
            sect(2, '数据'),
            item(20, '面板自动刷新', prefs.autoRefresh ? '每 60 秒 · 开' : '每 60 秒 · 关',
              () => setPref('autoRefresh', !prefs.autoRefresh),
              { keepOpen: true, title: '面板打开时每 60 秒静默重读本机状态与云端汇总；不触发云端同步' }),
            item(21, '自动同步云端', prefs.autoCloud ? '每 10 分钟 · 开' : '每 10 分钟 · 关',
              () => setPref('autoCloud', !prefs.autoCloud),
              { keepOpen: true, title: '面板打开时每 10 分钟自动跑一次云端增量同步（会写云端缓存）' }),
            h('div', { key: 'sep2', className: 'mf-menu__sep', 'aria-hidden': 'true' }),
            sect(3, '自动'),
            item(30, '自动检查插件更新',
              prefs.pluginCheck ? '每 12 小时 · 开' : '只手动 · 关',
              () => setPref('pluginCheck', !prefs.pluginCheck),
              { keepOpen: true, title: '每 12 小时查一次 GitHub 最新 Release；只查询，不安装' }),
            item(31, '自动安装插件更新',
              prefs.pluginAuto ? 'git 快进 · 开' : '只提示 · 关',
              () => setPref('pluginAuto', !prefs.pluginAuto),
              { keepOpen: true, title: '开启后发现有新版会自动 git pull --ff-only 安装（仅 git 安装方式有效），装完需重载插件' }),
            h('div', { key: 'menu-note', className: 'mf-menu__note' },
              '数据开关关掉后只有点「同步」「云端全量」「刷新」才会更新。插件更新的查询走三条通道（API → Release 跳转 → raw 清单），失败不影响数据功能。设置存在本机浏览器，刷新页面保留。'),
          ]
          : [
            item(0, busy === 'sync' ? '同步中…' : '同步',
              busy === 'sync' ? elapsed + 's' : '本机 ' + localCount + ' 条', sync,
              { busy: busy === 'sync', title: '重扫本机 Androws 镜像：读取 App 自己保存过的课次（逐秒心率/步频/步幅）' }),
            item(1, busy === 'cloudsync' ? '云端同步中…' : '云端全量',
              busy === 'cloudsync' ? elapsed + 's' : '云端 ' + (cloudCount || '—') + ' 条', cloudSync,
              { busy: busy === 'cloudsync', title: '从 hlth.io.mi.com 增量拉取全部运动 + 睡眠 + 心率 + 步数，首次稍慢、之后通常 10 秒内，不扫码' }),
            item(2, open ? '收起面板' : '详情', open ? '已打开' : '打开', () => { if (open) closePanel(); else setOpen(true) },
              { title: '打开数据面板：会话状态、云端汇总、记录表、一致性校验' }),
            h('div', { key: 'sep3', className: 'mf-menu__sep', 'aria-hidden': 'true' }),
            cloud && cloud.logged_in
              ? item(3, '换账号 / 重新登录', '已登录 ' + cloud.user_id, () => { setOpen(true); setLoginOpen(true) },
                  { title: '手机号 + 密码登录（换人指导时用），或清除本机登录态' })
              : item(3, '登录小米账号', '未登录', () => { setOpen(true); setLoginOpen(true) },
                  { title: '手机号 + 密码登录，换取 miothealth serviceToken' }),
            item(4, busy === 'cloud' ? '续期中…' : '免扫码续期',
              busy === 'cloud' ? elapsed + 's' : (cloud && cloud.can_relogin_without_qr ? '可用' : '不可用'), relogin,
              { busy: busy === 'cloud', title: '用本机 passToken 重新换 serviceToken，不用扫码' }),
            item(5, showLocal ? '隐藏本机数据' : '显示本机数据', showLocal ? '当前显示' : '当前隐藏',
              () => {
                const v = !showLocal
                setShowLocal(v)
                try { localStorage.setItem('mifit.showLocal', v ? '1' : '0') } catch (e) { /* 隐私模式下写不了 */ }
                if (!v) setTab('cloud')
              },
              { title: '本机镜像只存 App 自己保存过的课次；不想看就隐藏，云端全量不受影响' }),
            item(8, '插件更新',
              upd.state === 'checking' && !upd.data
                ? '检查中…'
                : upd.data
                  ? (upd.data.ok
                    ? (upd.data.updateAvailable
                      ? 'v' + (upd.data.current || scopeVersion || '?') + ' → v' + upd.data.latest
                      : 'v' + (scopeVersion || upd.data.current || '?') + ' · 已最新')
                    : (upd.hostOutdated ? '查不到 · 点此重试' : '检查失败'))
                  : '点此检查',
              async () => {
                const known = upd.data && upd.data.ok && !upd.data.updateAvailable ? upd.data : null
                const d = known || await checkUpdate(true)
                if (!d) {
                  setToast({ text: '检查更新失败：' + ((upd && upd.error) || '网络不可用'), kind: 'err', at: Date.now() })
                  return
                }
                if (!d.ok) {
                  setToast({ text: '检查更新失败：' + (d.message || d.error || '网络不可用'), kind: 'err', at: Date.now() })
                  return
                }
                if (d.updateAvailable && d.url) {
                  const opened = openExternal(d.url)
                  setToast({
                    text: opened
                      ? '新版本 v' + d.latest + '，已打开 Release 说明'
                      : '新版本 v' + d.latest + '，链接已复制到剪贴板',
                    kind: 'info',
                    at: Date.now(),
                  })
                } else {
                  setToast({ text: '已是最新版本 v' + (d.current || '?'), kind: 'ok', at: Date.now() })
                }
              },
              { keepOpen: true, title: '查 GitHub 上的最新 Release；有新版会打开更新说明页' }),
            item(7, '自动更新',
              (prefs.autoRefresh ? '刷新开' : '刷新关') + ' · ' + (prefs.autoCloud ? '云端开' : '云端关'),
              () => setMenuPage('auto'),
              { keepOpen: true, title: '由你决定要不要自动刷新、自动同步云端、自动更新插件' }),
            cloud && cloud.logged_in
              ? item(6, busy === 'logout' ? '清除中…' : '清除登录态', '删除本机 token', doLogout,
                  { busy: busy === 'logout', danger: true, title: '删除本机保存的 passToken / serviceToken' })
              : null,
          ],
      ) : null

      // 不再用全屏 scrim：透明遮罩会盖住胶囊本身，点一下先命中遮罩，
      // 表现就是「闪一下就没了」。改成 document 上的 mousedown 判断「点在不在菜单/胶囊里」。
      // 菜单挂到 body 后位于 .mifit-root 之外，必须自带一层根节点，否则 --mf-* 变量全失效、
      // 背景/边框都会变成 initial（表现为「菜单半透明、字压在聊天记录上」）。
      const portalShell = (node) => h('div', { className: 'mifit-root', 'data-mifit-theme': theme }, node)
      const menuEl = menuNode
        ? (createPortal ? createPortal(portalShell(menuNode), document.body) : menuNode)
        : null

      const cell = (content, extra) => h('td', Object.assign({
        style: { padding: '4px 5px', verticalAlign: 'top', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      }, extra || {}), content)
      const numCell = (content, extra) => cell(content, Object.assign({ style: {
        padding: '4px 5px', textAlign: 'right', fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      } }, extra || {}))

      const detailTr = (kind) => {
        const d = detail
        if (!d) return null
        const row = d.row || {}
        const cloudHit = kind === 'cloud' ? null : rows.find((r) => rowKey(r) === rowKey(row))
        const kcal = row.calories !== null && row.calories !== undefined && row.calories !== ''
          ? row.calories : (cloudHit && cloudHit.calories)
        const fields = [
          ['距离', fmtKm(row.distance_km)],
          ['时长', fmtDur(row.duration_s)],
          ['配速', fmtPace(row.pace_s_per_km)],
          ['心率', fmtHr(row.avg_hr, row.max_hr)],
          ['步频', fmtSpm(row.cadence)],
          ['步幅', row.stride_cm ? row.stride_cm + ' cm' : '—'],
          ['卡路里', fmtKcal(kcal)],
          ['总消耗', row.total_cal ? row.total_cal + ' kcal' : '—'],
          ['步数', row.steps ? String(row.steps) : '—'],
          ['训练效果', row.train_effect ? String(row.train_effect) : '—'],
          ['训练负荷', row.train_load ? String(row.train_load) + (row.train_load_level ? '（' + LOAD_LEVEL[row.train_load_level] + '）' : '') : '—'],
          ['恢复建议', row.recover_time ? row.recover_time + ' 小时' : '—'],
          ['最大摄氧量', row.vo2_max ? String(row.vo2_max) : '—'],
          ['活力值', row.vitality ? String(row.vitality) : '—'],
          ['目标', row.goal_m ? fmtKm(row.goal_m / 1000) : (row.goal_s ? fmtDur(row.goal_s) : '—')],
          ['轨迹', row.has_gpx ? (row.gpx_points || 0) + ' 点 · ' + fmtKm(row.gps_km) + (row.gps_diff_pct !== null && row.gps_diff_pct !== undefined ? '（与记录差 ' + row.gps_diff_pct + '%）' : '') : '无'],
        ]
        // 云端五区时长（本机逐秒也能算，但云端给的是设备口径，直接展示更好对账）。
        const z = row.zones || {}
        const zItems = [['热身', z.warmup, C.dim], ['燃脂', z.fatburn, C.ok], ['有氧', z.aerobic, C.accentLine], ['无氧', z.anaerobic, C.warn], ['极限', z.extreme, C.err]]
        const zTotal = zItems.reduce((s, x) => s + (x[1] || 0), 0)
        const samples = d.points ? seriesToSamples(d.points) : null
        const hrChart = samples ? buildChart(samples.hr) : null
        const paceChart = samples ? buildChart(samples.pace) : null
        // 每公里分段：只要这一课有 1 Hz GPS 轨迹就画出来（和有没有逐秒心率无关）。
        // App 里点开一条运动看到的每公里配速/心率就是这份，来源是导出包 GPX + 云端 1 分钟心率。
        const splitInfo = splitsSummary(d.splits)
        // 有氧解耦（Pa:Hr）：前半 vs 后半的「心率 ÷ 速度」比值差，>5% 说明这次强度高于有氧阈。
        const dec = decouplingOf(d.splits)
        // 海拔剖面：gps 来自同一个 /activity 响应，有 km_profile 才画（室内课没有）。
        const profileBlock = (d.gps && d.gps.available !== false && Array.isArray(d.gps.km_profile) && d.gps.km_profile.length)
          ? h(KmProfile, { gps: d.gps }) : null
        let splitsBlock = null
        if (splitInfo) {
          splitsBlock = h('div', { style: { marginTop: 8 } },
            h('div', { className: 'mf-detail__note', style: { marginBottom: 5, lineHeight: 1.6 } },
              '每公里分段 · ' + splitInfo.n + ' 段'
              + (splitInfo.fast && splitInfo.slow && splitInfo.fast.pace_s !== splitInfo.slow.pace_s
                ? '（最快 ' + fmtPace(splitInfo.fast.pace_s) + '/km，最慢 ' + fmtPace(splitInfo.slow.pace_s) + '/km）' : '')
              + '。配速来自 1 Hz GPS 轨迹；分段心率来自云端 1 分钟序列（每公里 5–7 个点）。'
              + (dec ? ' 有氧解耦 ' + dec.pct.toFixed(1) + '%（' + dec.verdict + '，Pa:Hr 前后半段比值）' : '')),
            h('div', { className: 'mf-tiles' },
              splitInfo.cards.map((c, i) => h('div', {
                key: i,
                title: c.title,
                className: 'mf-tile',
              },
                h('div', { className: 'mf-tile__label' }, c.label),
                h('div', { className: 'mf-tile__value' }, c.pace),
                h('div', { className: 'mf-tile__label' }, c.hr),
                h('div', { className: 'mf-tile__bar', style: { background: C.accentLine, width: c.width + '%' } }))))
          )
        }
        // 没有 GPS 的课次（距离 0 的 HIIT、或 App 侧没生成轨迹的户外跑）：
        // 云端 1 分钟心率照样能画曲线、按 5 分钟切段 —— 237/237 条都有点。
        const hr1 = Array.isArray(d.hr1) ? d.hr1 : []
        // buildChart 吃 {x,y}，所以先过 dayHrToPoints（它同时过滤掉 bpm<25/>240 的坏点）。
        const hr1Pts = dayHrToPoints(hr1)
        const hr1Chart = hr1Pts.length >= 3 ? buildChart(hr1Pts, { h: 78 }) : null
        const tsRows = Array.isArray(d.timeSplits) ? d.timeSplits : []
        let timeSplitBlock = null
        if (tsRows.length) {
          const tMax = Math.max.apply(null, tsRows.map((r) => r.hr || 0))
          const tMin = Math.min.apply(null, tsRows.map((r) => r.hr || 0))
          timeSplitBlock = h('div', { style: { marginTop: 8 } },
            h('div', { className: 'mf-detail__note', style: { marginBottom: 5, lineHeight: 1.6 } },
              '时间分段 · ' + tsRows.length + ' 段（每段约 5 分钟）'
              + (tMax > tMin ? '（最高 ' + tMax + ' / 最低 ' + tMin + ' bpm）' : '')
              + '。这次没有 GPS 轨迹，按时间切段；心率来自云端 1 分钟序列。'),
            h('div', { className: 'mf-tiles' },
              tsRows.map((r, i) => h('div', {
                key: i,
                title: '第 ' + r.idx + ' 段 ' + r.from + '–' + r.to + '：均心 ' + r.hr + ' bpm（' + r.hr_min + '–' + r.hr_max + '），' + r.n + ' 个 1 分钟点',
                className: 'mf-tile',
              },
                h('div', { className: 'mf-tile__label' }, r.from + '–' + r.to),
                h('div', { className: 'mf-tile__value' }, r.hr + ' bpm'),
                h('div', { className: 'mf-tile__label' }, r.hr_min + '–' + r.hr_max),
                h('div', {
                  className: 'mf-tile__bar',
                  style: { background: C.err, width: (tMax > tMin ? 16 + ((r.hr - tMin) / (tMax - tMin)) * 84 : 50) + '%' },
                }))))
          )
        }
        let body
        if (d.loading) {
          body = h('div', { style: { color: C.dim, display: 'flex', alignItems: 'center', gap: 6 } },
            h('span', { className: 'mf-spin' }, ico('spinner')),
            '逐秒序列载入中…')
        } else if (d.error) {
          body = h('div', null,
            h('div', { style: { color: C.err, marginBottom: 6 } }, '逐秒序列读取失败：' + d.error),
            btn('重试读取逐秒序列', retryDetail, { title: '重新请求 /series；只读，不改任何数据' }))
        } else if (!samples || (!samples.hr.length && !samples.pace.length)) {
          // 没有本机逐秒：把云端能给的全画出来（1 分钟心率 / 每公里分段 / 时间分段）
          const hasCloud = !!(splitsBlock || hr1Chart || timeSplitBlock)
          body = h('div', null,
            h('div', { style: { color: C.dim, lineHeight: 1.6, marginBottom: hasCloud ? 8 : 0 } },
              hasCloud
                ? '本机镜像没有这一课的逐秒（1 秒）序列 —— App 只落盘自己保存过的课次。下面是云端能给的全部：'
                : '该条只有云端聚合值：本机镜像没有逐秒序列，云端也没有这一课的心率点'
                  + (d.aggError ? '（分段读取失败：' + d.aggError + '）' : '') + '。'),
            hr1Chart ? h('div', { style: { marginBottom: 8 } },
              h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 2 } },
                '心率 / bpm · 云端 1 分钟 · ' + hr1.length + ' 点（' + hr1[0][0] + '–' + hr1[hr1.length - 1][0] + '）'),
              h(Sparkline, {
                cfg: hr1Chart, color: C.err,
                maxLabel: '最大 ' + Math.round(hr1Chart.max) + ' bpm',
                minLabel: '最小 ' + Math.round(hr1Chart.min) + ' bpm',
                aria: '云端 1 分钟心率曲线，最大 ' + Math.round(hr1Chart.max) + ' bpm，最小 ' + Math.round(hr1Chart.min) + ' bpm',
              }),
              d.hr1Note && d.hr1Note.indexOf('邻近点') >= 0
                ? h('div', { style: { color: C.warn, fontSize: 'var(--mf-fs-1)', marginTop: 3, lineHeight: 1.5 } }, d.hr1Note)
                : null) : null,
            // 注意：splitsBlock 在 detailTr 外层统一渲染一次（见下方 return 前的 splitsBlock），
            // 这里再放一次会重复出现两块一样的每公里分段 —— 用户截图里就是这个重复。
            timeSplitBlock)
        } else {
          body = h('div', null,
            h('div', { style: { color: C.dim, marginBottom: 6, display: 'flex', gap: 10, flexWrap: 'wrap' } },
              h('span', null, '逐秒序列 ' + (d.samples || 0) + ' 个样本 · 每 ' + (d.step || 10) + ' 秒取 1 点'),
              samples.pace.length === 0 ? h('span', { style: { color: C.warn } }, '缺步幅，配速曲线不可用') : null),
            hrChart ? h('div', { style: { marginBottom: 8 } },
              h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 2 } }, '心率 / bpm'),
              h(Sparkline, {
                cfg: hrChart, color: C.err,
                maxLabel: '最大 ' + Math.round(hrChart.max) + ' bpm',
                minLabel: '最小 ' + Math.round(hrChart.min) + ' bpm',
                aria: '心率曲线，最大 ' + Math.round(hrChart.max) + ' bpm，最小 ' + Math.round(hrChart.min) + ' bpm',
              })) : null,
            paceChart ? h('div', null,
              h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 2 } }, '配速 /km（越低越快）'),
              h(Sparkline, {
                cfg: paceChart, color: C.accentLine,
                maxLabel: '最慢 ' + paceShort(paceChart.max) + '/km',
                minLabel: '最快 ' + paceShort(paceChart.min) + '/km',
                aria: '配速曲线，最快 ' + paceShort(paceChart.min) + '/km，最慢 ' + paceShort(paceChart.max) + '/km',
              })) : null,
            d.csv ? h('div', { className: 'mf-detail__csv', title: '原始逐秒 CSV 已缓存到本机，可直接用表格软件打开' },
              '逐秒 CSV：' + d.csv) : null)
        }
        return h('tr', { key: 'detail-' + d.key, className: 'mf-detail' },
          h('td', {
            colSpan: 6,
          },
            h('div', { className: 'mf-detail__head' },
              h('span', { className: 'mf-detail__title' },
                (row.date || '—') + (row.time ? ' ' + row.time : '')),
              h('span', { className: 'mf-detail__meta' }, typeLabel(row.type)),
              h('span', { className: 'mf-detail__source' },
                kind === 'local' ? '本机逐秒'
                  : (hasLocalSeries(row) ? '云端聚合 + 本机逐秒'
                    : (d.splits && d.splits.length ? '云端聚合 + 每公里分段'
                      : (hr1.length ? '云端聚合 + 1 分钟心率' : '云端聚合')))),
            ),
            h('div', { className: 'mf-detail__kv' },
              fields.map((f, i) => h('div', { key: i },
                h('span', { className: 'mf-detail__k' }, f[0]),
                h('span', { className: 'mf-detail__v' }, f[1])))),
            zTotal > 0 ? h('div', { className: 'mf-detail__zone' },
              h('div', { className: 'mf-detail__note', title: '小米手环按储备心率划分的五区时长（设备口径，和本机逐秒统计可能有 ±1 分钟差）' },
                '心率区间 · 共 ' + Math.round(zTotal / 60) + ' 分钟'),
              h('div', { className: 'mf-zone' },
                zItems.filter((x) => x[1]).map((x, i) => h('span', {
                  key: i, title: x[0] + ' ' + Math.round(x[1] / 60) + ' 分钟',
                  style: { width: (100 * x[1] / zTotal) + '%', background: x[2] },
                }))),
              h('div', { className: 'mf-zone__legend' },
                zItems.filter((x) => x[1]).map((x, i) => h('span', { key: i },
                  h('span', { className: 'mf-zone__dot', style: { background: x[2] } }),
                  x[0] + ' ' + Math.round(100 * x[1] / zTotal) + '%')))) : null,
            profileBlock,
            splitsBlock,
            body,
          ))
      }

      const table = (list, kind, emptyText) => {
        if (!list.length) {
          return h('div', { className: 'mf-empty' }, h('div', { className: 'mf-empty__title' }, emptyText))
        }
        return h('div', { className: 'mf-tablewrap' },
          h('table', {
            className: 'mf-table',
            'aria-label': kind === 'cloud' ? '云端运动记录' : '本机镜像运动记录',
          },
            h('thead', null, h('tr', { className: 'mf-head' },
              h('th', { 'aria-sort': sortDir === 'desc' ? 'descending' : 'ascending', title: '开始日期；点按切换排序（默认倒序）' },
                h('button', {
                  type: 'button',
                  onClick: () => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc')),
                  title: '按日期排序：当前' + (sortDir === 'desc' ? '倒序' : '正序') + '，点按切换',
                  'aria-label': '按日期排序，当前' + (sortDir === 'desc' ? '倒序' : '正序'),
                  className: 'mf-th-sort',
                }, '日期 ', ico(sortDir === 'desc' ? 'sortDesc' : 'sortAsc', 11))),
              h('th', { title: '运动类型（户外跑步 / 跑步机 / 骑行 …）' }, '类型'),
              h('th', { title: '距离（公里，保留两位小数）' }, '距离'),
              h('th', { title: '总时长，分:秒' }, '时长'),
              h('th', { title: '平均配速（分钟/公里）' }, '配速'),
              h('th', { title: '平均/最大心率（bpm）' }, '心率'),
            )),
            h('tbody', null, list.map((r, i) => {
              const key = kind + ':' + (r.date || '') + ' ' + (r.time || '') + '#' + i
              const isSel = !!(detail && detail.key === key)
              return h(Fragment, { key },
                h('tr', {
                  className: 'mf-row',
                  tabIndex: 0,
                  role: 'row',
                  'aria-expanded': isSel ? 'true' : 'false',
                  title: '点击展开详情（键盘 Enter / 空格）；' + (r.date || '') + (r.time ? ' ' + r.time : ''),
                  onClick: () => openDetail(key, r, kind),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      openDetail(key, r, kind)
                    }
                  },
                },
                  cell(h('span', { title: r.date || '' },
                    h('span', { className: 'mf-caret' }, ico('chevronRight', 11)),
                    fmtDayShort(r.date))),
                  cell(typeLabel(r.type), { title: r.type || '' }),
                  numCell(fmtKm(r.distance_km)),
                  numCell(fmtDur(r.duration_s)),
                  numCell(fmtPace(r.pace_s_per_km)),
                  numCell(fmtHr(r.avg_hr, r.max_hr)),
                ),
                isSel ? detailTr(kind) : null,
              )
            })),
          ))
      }

      const rangeName = { all: '全部', '30': '30 天', '90': '90 天' }

      const captchaBlock = () => capUrl ? h('div', { style: { marginBottom: 6, display: 'flex', alignItems: 'center' } },
        h('button', {
          type: 'button',
          onClick: () => setCapBust((x) => x + 1),
          title: '小米登录图形验证码 —— 看不清点一下换一张',
          'aria-label': '图形验证码，点按换一张',
          style: { padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', lineHeight: 0 },
        },
          h('img', {
            src: API + '/cloud/captcha?u=' + encodeURIComponent(capUrl) + '&n=' + capBust,
            alt: '图形验证码，点按换一张',
            style: { height: 34, borderRadius: 6, cursor: 'pointer' },
          })),
        h('input', {
          value: cap, onChange: (e) => setCap(e.target.value), placeholder: '图中字符',
          'aria-label': '图形验证码字符',
          title: '照抄图片里的字符（区分大小写）',
          className: 'mf-input is-sm',
          style: { width: 120, marginLeft: 8 },
        }),
      ) : null

      const panelBox = open ? h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '小米运动健康 数据面板',
        className: 'mf-panel',
        ref: attachPanel,
        // 宽高由 applyPanelSize 直接写内联样式（唯一来源），这里只留视口上限。
        // 一旦让 React style 也写 width/height，松手时两个来源交替生效，就会闪。
        style: {
          maxWidth: 'calc(100vw - 24px)',
          maxHeight: 'calc(100vh - 64px)',
        },
      },
        h('div', { className: 'mf-panel__grip is-w', onPointerDown: beginResize('w'), onPointerMove: moveResize, onPointerUp: endResize, onPointerCancel: endResize, title: '拖动左边缘调整宽度（面板贴右边，往左拖变宽）' }),
        h('div', { className: 'mf-panel__grip is-s', onPointerDown: beginResize('y'), onPointerMove: moveResize, onPointerUp: endResize, onPointerCancel: endResize, title: '拖动下边缘调整高度' }),
        h('div', { className: 'mf-panel__grip is-sw', onPointerDown: beginResize('both'), onPointerMove: moveResize, onPointerUp: endResize, onPointerCancel: endResize, title: '拖动左下角同时调整宽高（双击恢复默认 468×自适应）', onDoubleClick: resetPanelSize }),
        // 头部常驻：无论滚到哪，✕ 与标题都在原处（固定在面板顶部，不随内容滚动）。
        h('div', { className: 'mf-panel__head' },
          h('div', { className: 'mf-panel__ident' },
            h('svg', {
              className: 'mf-panel__mark', viewBox: '0 0 20 20', width: 18, height: 18,
              'aria-hidden': 'true', fill: 'none',
            },
              h('rect', { x: 2.5, y: 10.5, width: 3.4, height: 7, rx: 1.7, fill: 'currentColor', opacity: 0.45 }),
              h('rect', { x: 8.3, y: 6, width: 3.4, height: 11.5, rx: 1.7, fill: 'currentColor' }),
              h('rect', { x: 14.1, y: 2.5, width: 3.4, height: 15, rx: 1.7, fill: 'currentColor', opacity: 0.7 }),
            ),
            h('div', { className: 'mf-panel__title' },
              h('div', { className: 'mf-panel__name' },
                h('strong', null, '小米运动健康'),
                h('span', { className: 'mf-panel__ver', title: '插件版本（来自 package.json，服务端每次请求实时读取）' }, scope && scope.version ? 'v' + scope.version : null),
              ),
              h('span', { className: 'mf-panel__sub' },
                (online ? '本机镜像已连接' : '本机镜像未连接')
                + ' · ' + (cloud ? (cloud.logged_in ? '云端已登录' : '云端未登录') : '云端状态未知')
                + (updatedAt ? ' · 读取于 ' + new Date(updatedAt).toTimeString().slice(0, 5) : '')),
            ),
          ),
          h('div', { className: 'mf-panel__actions' },
            h('button', {
              type: 'button', onClick: sync, disabled: !!busy,
              className: 'mf-btn is-quiet is-sm',
              title: '重扫本机 Androws 镜像（不用开 App）',
            }, busy === 'sync' ? '同步中…' : '同步'),
            h('button', {
              type: 'button', onClick: cloudSync, disabled: !!busy,
              className: 'mf-btn is-sm is-primary',
              title: '从 hlth.io.mi.com 增量拉取全部数据，不扫码',
            }, busy === 'cloudsync' ? '云端同步中…' : '云端全量'),
            h('button', {
              type: 'button', onClick: () => load(), disabled: !!busy || loading,
              className: 'mf-btn is-quiet is-sm',
              title: prefs.autoRefresh
                ? '立即重读本机镜像与云端状态（自动刷新已开：面板打开时每 60 秒一次）'
                : '立即重读本机镜像与云端状态（自动刷新已关，只有点这里才更新）',
            }, loading ? '刷新中…' : '刷新'),
            scrolled > 120 ? h('button', {
              type: 'button', onClick: scrollTop,
              className: 'mf-btn is-quiet is-sm',
              title: '回到面板顶部', 'aria-label': '回到面板顶部',
            }, ico('arrowUp', 12), '顶部') : null,
            h('button', {
              type: 'button',
              onClick: closePanel,
              className: 'mf-btn is-quiet is-icon',
              title: '关闭面板（Esc 也可关闭）',
              'aria-label': '关闭面板',
            }, ico('close', 12)),
          ),
        ),

        // 正文区独立滚动，头部因此永远可见。
        h('div', {
          ref: panelBodyRef,
          onScroll: onPanelScroll,
          className: 'mf-panel__body',
        },

        busy ? h('div', { className: 'mf-note is-live', role: 'status', 'aria-live': 'polite' },
          h('div', { className: 'mf-note__row' },
            h('span', { className: 'mf-spin' }, ico('spinner')),
            (BUSY_LABEL[busy] || '处理中'),
            h('span', { className: 'mf-dim' }, ' · 已用 ' + elapsed + 's')),
          h('div', { className: 'mf-bar', 'aria-hidden': 'true' }),
        ) : null,

        note && !busy ? h('div', {
          className: 'mf-banner', 'data-tone': noteKind,
          role: 'status', 'aria-live': 'polite',
        },
          h('span', { className: 'mf-banner__dot', 'aria-hidden': 'true' }),
          h('span', { className: 'mf-banner__text' }, note),
          h('button', {
            type: 'button', className: 'mf-banner__x', 'aria-label': '关闭提示',
            onClick: () => setNote(''),
          }, ico('close', 12)),
        ) : null,

        h('section', { className: 'mf-card' },
          h('div', { className: 'mf-card__head' },
            h('strong', null, '连接'),
            h('span', { className: 'mf-card__meta' }, '本机镜像 · 云端会话'),
          ),
          h('div', { className: 'mf-kv is-list' },
            h('div', { className: 'mf-kv__row' },
              h('span', { className: 'mf-kv__k' }, '云端会话'),
              h('span', { className: 'mf-kv__v' },
                cloud
                  ? (cloud.logged_in
                    ? h(Fragment, null, '已登录',
                      cloud.user_id ? h('span', { className: 'mf-dim' }, ' · ' + String(cloud.user_id)) : null)
                    : h('span', { className: 'mf-warn' }, '未登录'))
                  : (cloudErr ? h('span', { className: 'mf-err' }, '读取失败') : '读取中…'),
              ),
            ),
            showLocal ? h('div', { className: 'mf-kv__row' },
              h('span', { className: 'mf-kv__k' }, '本机镜像'),
              h('span', { className: 'mf-kv__v' },
                health ? (online ? '已连接' : h('span', { className: 'mf-warn' }, '未连接')) : '读取中…',
                online
                  ? h('span', { className: 'mf-dim' }, ' · ' + localCount + ' 条 · 扫描 ' + (health.scan_ms || 0) + 'ms')
                  : (health && health.error ? h('span', { className: 'mf-err' }, ' · ' + health.error) : null),
              ),
            ) : null,
          ),
          h('div', { className: 'mf-note' },
            '本机镜像只落 App 自己保存过的课次（当前 ' + localCount + ' 条），云端有 ' + cloudCount
            + ' 条 —— 条数少不是扫描失败。'),
          localErr ? h('div', { className: 'mf-err' }, '本机读取失败：' + localErr) : null,
          cloudErr ? h('div', { className: 'mf-err' }, '云端状态读取失败：' + cloudErr) : null,
          h('div', { className: 'mf-row-actions' },
            btn(busy === 'cloud' ? '续期中…' : '免扫码续期', relogin, { busy: busy === 'cloud', title: '用本机 passToken 重新换 serviceToken，不用扫码' }),
            btn(loginOpen ? '收起登录' : '登录 / 换账号', () => setLoginOpen(!loginOpen), { title: '手机号 + 密码登录（换人指导时用），或清除本机登录态' }),
          ),
        ),

        loginOpen ? h('section', { className: 'mf-card is-focus' },
          h('div', { className: 'mf-card__head' },
            h('strong', null, '登录小米账号'),
            h('span', { className: 'mf-card__meta' }, '密码只用于这一次请求 · 不落盘 · 不进日志'),
          ),
          h('div', { className: 'mf-seg', role: 'tablist', 'aria-label': '登录方式' },
            btn('手机号验证码', () => { setMode('sms'); setStage(''); setCapUrl(''); setNote('') },
              { primary: mode === 'sms', title: '和小米运动健康 App 一样：填手机号 → 收短信 → 完成登录，不需要密码、不扫码' }),
            btn('账号密码', () => { setMode('pwd'); setStage(''); setCapUrl(''); setNote('') },
              { primary: mode === 'pwd', title: '小米账号或手机号 + 密码（密码只用于这一次请求，不落盘）' }),
          ),

          mode === 'sms' ? h('div', null,
            h('div', { className: 'mf-note' },
              '手机号 → 短信验证码登录（小米官方通道；验证码 10 分钟有效，只存在本机服务内存）'),
            h('input', {
              value: user, onChange: (e) => setUser(e.target.value), placeholder: '手机号，如 13800000000',
              type: 'tel', inputMode: 'tel', autoComplete: 'tel', 'aria-label': '手机号',
              title: '填手机号即可，服务会自动补 +86',
              className: 'mf-input',
            }),
            captchaBlock(),
            stage === 'code' ? h('input', {
              value: smsCode, onChange: (e) => setSmsCode(e.target.value), placeholder: '6 位短信验证码',
              inputMode: 'numeric', autoComplete: 'one-time-code', 'aria-label': '短信验证码',
              title: '短信里的 6 位数字',
              onKeyDown: (e) => { if (e.key === 'Enter' && !busy) doSmsVerify() },
              className: 'mf-input',
            }) : null,
            masked ? h('div', { className: 'mf-dim' }, '号码尾号：' + masked) : null,
            h('div', { className: 'mf-row-actions' },
              btn(busy === 'sms' ? '发送中…' : (capUrl ? '带验证码发送' : '发送验证码'), doSmsSend,
                { busy: busy === 'sms', primary: !capUrl, title: '让小米给这个号发一条登录短信；若弹出图形验证码，先填图里的字符' }),
              stage === 'code' ? btn(busy === 'smsv' ? '登录中…' : '完成登录', doSmsVerify,
                { busy: busy === 'smsv', primary: true, title: '提交短信验证码，成功后自动保存本机登录态' }) : null,
              btn('清除登录态', doLogout, { busy: busy === 'logout', title: '删除本机保存的 passToken / serviceToken（换人时用）' }),
            ),
          ) : h('div', null,
            h('div', { className: 'mf-note' }, '手机号 / 小米账号 + 密码（密码只用于这一次请求，不落盘、不进日志）'),
            h('input', {
              value: user, onChange: (e) => setUser(e.target.value), placeholder: '手机号或邮箱',
              autoComplete: 'username', 'aria-label': '手机号或小米账号',
              className: 'mf-input',
            }),
            h('input', {
              value: pwd, onChange: (e) => setPwd(e.target.value), type: 'password', placeholder: '密码',
              autoComplete: 'current-password', 'aria-label': '密码',
              onKeyDown: (e) => { if (e.key === 'Enter' && !busy) doLogin() },
              className: 'mf-input',
            }),
            captchaBlock(),
            h('div', { className: 'mf-row-actions' },
              btn(busy === 'login' ? '登录中…' : '登录', doLogin, { busy: busy === 'login', primary: true, title: '用账号密码登录小米，换取 miothealth serviceToken' }),
              btn('清除登录态', doLogout, { busy: busy === 'logout', title: '删除本机保存的 passToken / serviceToken' }),
            ),
          ),
        ) : null,

        snap ? h('section', { className: 'mf-card' },
          h('div', { className: 'mf-card__head' },
            h('strong', { title: '云端 = hlth.io.mi.com 官方接口' }, '云端数据'),
            h('span', { className: 'mf-card__meta' }, 'hlth.io.mi.com · ' + (fmtClock(snap.last_sync, '尚未同步'))),
          ),
          h('div', { className: 'mf-kpis is-3' },
            statCell('运动', (snap.activities || 0) + ' 条', (snap.first_date || '—') + ' → ' + (snap.last_date || '—'), '时间段内全部运动条数'),
            statCell('睡眠', (snap.sleep_7d_h || '—') + ' h', '28 天 ' + (snap.sleep_28d_h || '—') + ' h · ' + (snap.sleep_nights || 0) + ' 晚', '近 7 天平均睡眠时长（不含清醒）'),
            statCell('静息心率', (snap.resting_hr_7d || '—') + ' bpm', '28 天 ' + (snap.resting_hr_28d || '—') + ' bpm · 步 ' + Math.round(snap.steps_7d || 0), '近 7 天平均静息心率'),
          ),
          // 第二行：官方导出包才有的三类数据（云端聚合没有）
          h('div', { className: 'mf-kpis is-3' },
            statCell('睡眠结构', (snap.sleep_deep_28d_pct || '—') + '% 深',
              'REM ' + (snap.sleep_rem_28d_pct || '—') + '% · 清醒 ' + (snap.sleep_awake_28d_pct || '—') + '%',
              '近 28 天分期占比（分母=睡着时长，不含清醒）；' + (snap.sleep_staged_nights || 0) + ' 晚有分期'),
            statCell('GPS 轨迹', (snap.gpx_tracks || 0) + ' 条',
              (snap.gpx_points || 0).toLocaleString() + ' 个点',
              '官方导出包里的 GPX，1 Hz 采样；点开可看每公里分段'),
            statCell('周负荷', snap.week_load_sum !== null && snap.week_load_sum !== undefined ? String(Math.round(snap.week_load_sum)) : '—',
              '累计 ' + (snap.load_days || 0) + ' 天',
              '小米 wtl_sum：滚动 7 天训练负荷之和（不是自然周）'),
          ),
          // 第三行：心率变异代理（1 分钟心率算的，不是 R-R 间期的真 HRV）
          snap.hrv_proxy_nights ? h('div', { className: 'mf-kpis is-3' },
            statCell('心率变异代理', snap.hrv_rmssd_proxy_7d !== null && snap.hrv_rmssd_proxy_7d !== undefined ? String(snap.hrv_rmssd_proxy_7d) : '—',
              '28 天 ' + (snap.hrv_rmssd_proxy_28d === null || snap.hrv_rmssd_proxy_28d === undefined ? '—' : snap.hrv_rmssd_proxy_28d)
                + ' · ' + (snap.hrv_proxy_nights || 0) + ' 晚',
              '睡眠期相邻分钟心率的均方根差（RMSSD 代理）。'
                + '真 HRV 要逐拍 R-R 间期，这里只有 1 分钟均值，'
                + '所以绝对值不可与文献 RMSSD 比较，只看自己的趋势'),
            statCell('睡眠均心', (snap.hrv_sleep_hr_7d === null || snap.hrv_sleep_hr_7d === undefined ? '—' : snap.hrv_sleep_hr_7d) + ' bpm',
              '28 天 ' + (snap.hrv_sleep_hr_28d === null || snap.hrv_sleep_hr_28d === undefined ? '—' : snap.hrv_sleep_hr_28d) + ' bpm',
              '睡着期间的平均心率（1 分钟点求均值）。比 28 天均值高 3 bpm 以上算恢复不足的信号'),
            statCell('直立反应', (snap.hrv_orthostatic_7d === null || snap.hrv_orthostatic_7d === undefined ? '—' : snap.hrv_orthostatic_7d) + ' bpm',
              '28 天 ' + (snap.hrv_orthostatic_28d === null || snap.hrv_orthostatic_28d === undefined ? '—' : snap.hrv_orthostatic_28d) + ' bpm',
              '醒后 30 分钟均值 − 睡眠均值。正常 15–25；明显变大说明起身时心率冲得高（脱水/疲劳/睡眠不足）'),
          ) : null,
          // 第四行：云端 13 个可用 key 的落盘量（2026-11-17 二轮补齐 steps/calories/intensity/stand/vo2max/load/vitality）
          snap.fine_keys ? h('div', { className: 'mf-card__foot' },
            h('div', { className: 'mf-card__title',
              title: '云端所有能拿到数据的 key 与已落盘行数。剩下 67 个 key（HRV、睡眠明细、体温、呼吸率、跑姿等）服务端返回空数组，就是没有' },
              '云端数据面 · ' + Object.keys(snap.fine_keys).length + ' 类'),
            h('div', { className: 'mf-chips' },
              Object.keys(snap.fine_keys).map((k, i) => h('span', {
                key: i,
                className: 'mf-tag',
                title: k + '：' + snap.fine_keys[k].toLocaleString() + ' 行（已落盘到 cloud_finest/）',
              }, k + ' ' + snap.fine_keys[k].toLocaleString()))),
            snap.single_hr_note ? h('div', { className: 'mf-note is-tight' }, snap.single_hr_note) : null,
          ) : null,
        ) : snapErr ? h('div', { className: 'mf-errbox' },
          '云端汇总读取失败：' + snapErr,
          h('div', { className: 'mf-row-actions' }, btn('重试', load, { title: '重新读取云端汇总；不会触发云端同步' })))
          : loading ? h('div', { style: { color: C.dim, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }, role: 'status' },
            h('span', { className: 'mf-spin' }, ico('spinner')), '云端汇总载入中…') : null,

        // ---- 训练：本周量 / 负荷比 / 强度分布（口径见 trainingModel 注释）----
        tr.ok ? h('section', { className: 'mf-card' },
          h('div', { className: 'mf-card__head' },
            h('strong', null, '训练'),
            h('span', { className: 'mf-card__meta' }, '本周 vs 近四周 · 负荷比 ACWR · 强度分布'),
            h('div', { className: 'mf-loadpick', role: 'group', 'aria-label': '负荷口径' },
              LOAD_METRICS.map((m) => h('button', {
                key: m.id,
                type: 'button',
                className: 'mf-loadpick__btn' + (loadKind === m.id ? ' is-on' : ''),
                'aria-pressed': loadKind === m.id ? 'true' : 'false',
                title: m.hint,
                onClick: () => setPref('loadMetric', m.id),
              }, m.label))),
          ),
          h('div', { className: 'mf-kpis is-4' },
            statCell('本周跑量', tr.w.km.toFixed(1) + ' km',
              '目标 ' + tr.target[0] + '–' + tr.target[1] + ' · ' + tr.w.n + ' 次',
              '最近 7 天（含今天）的距离合计'),
            statCell('本周负荷' + (loadKind === 'mi' ? '' : '（' + (LOAD_METRICS.find((m) => m.id === loadKind) || {}).label + '）'),
              String(Math.round(tr.w.load)),
              '4 周均 ' + Math.round(tr.avgLoad) + ' · 上周 ' + Math.round(tr.prev[0].load),
              loadKind === 'mi'
                ? '小米每条运动自带的 train_load 之和；越大越累，跨周比较才有效'
                : '按所选口径重算的负荷之和（见卡片右上的口径切换）；换口径后只与本口径的历史比较'),
            statCell('ACWR', tr.acwr === null ? '—' : tr.acwr.toFixed(2),
              tr.acwr === null ? '样本不足' : (tr.acwrKnown ? '7 天 : 28 天日均' : '28 天不足 6 次，仅供参考'),
              '急性:慢性负荷比。0.8–1.3 是常见舒适区，>1.5 受伤风险上升'),
            statCell('强度分布', tr.highPct === null ? '—' : tr.highPct + '%',
              '低 ' + fmtHours(tr.lowSec) + ' h · 高 ' + fmtHours(tr.highSec) + ' h',
              '按小米五区间：热身+燃脂+有氧=低，无氧+极限=高。80/20 训练法要求高强度 ≤20%'),
          ),
          h('div', { className: 'mf-weeks', role: 'img', 'aria-label': '近 8 周跑量柱状图' },
            tr.weeks.map((w, i) => h('div', {
              key: i,
              className: 'mf-weeks__col' + (w.now ? ' is-now' : ''),
              title: w.label + '：' + w.km.toFixed(1) + ' km · ' + w.n + ' 次',
            },
              h('div', { className: 'mf-weeks__bar', style: { height: Math.max(2, Math.round(w.pct * 0.36)) + 'px' } }),
              h('div', { className: 'mf-weeks__lab' }, w.lab)))),
          // 体能与疲劳：Strava Fitness & Freshness 的曲线化表达。
          // 数字解释在 tooltip，曲线负责回答「最近是不是加得太快」。
          h('div', { className: 'mf-card__foot' },
            h('div', {
              className: 'mf-card__title',
              title: '按天把 train_load 做指数衰减：体能 CTL 时间常数 42 天，疲劳 ATL 7 天，状态 = 体能 − 疲劳。实线体能、虚线疲劳、底部彩带是每天的状态分带',
            }, '体能与疲劳 · ' + tr.fit.span + ' 天'),
            dualTrend(tr.fit.ctl, tr.fit.atl, { w: 560, h: 88, aria: '体能 84 天曲线（实线）、疲劳曲线（虚线）与状态色带' }),
            h('div', { className: 'mf-chips' },
              h('span', { className: 'mf-tag' }, '体能 ' + Math.round(tr.fit.ctlNow)),
              h('span', { className: 'mf-tag' }, '疲劳 ' + Math.round(tr.fit.atlNow)),
              h('span', { className: 'mf-tag' }, '状态 ' + (tr.fit.form >= 0 ? '+' : '') + Math.round(tr.fit.form)),
              h('span', {
                className: 'mf-tag',
                'data-tone': tr.fit.formZone.tone,
                title: '状态分带：' + tr.fit.formZone.hint + '（阈值 −30 / −10 / 5 / 25，取自 Elevate）',
              }, tr.fit.formZone.label)),
            h('div', { className: 'mf-chips' },
              h('span', {
                className: 'mf-tag',
                title: '荷升 = 7 天内体能（CTL）的净变化。常见的加量红线是每周 +5～8 点，超过就属于激进加量',
              }, '荷升 ' + (tr.fit.ramp7 === null ? '—' : (tr.fit.ramp7 >= 0 ? '+' : '') + tr.fit.ramp7.toFixed(1) + '/周')),
              h('span', {
                className: 'mf-tag',
                title: '单调性 = 7 天日负荷均值 ÷ 标准差（Foster）。>2 说明每天训练量太雷同，容易积累疲劳与伤病',
              }, '单调性 ' + (tr.fit.monotony === null ? '—' : tr.fit.monotony.toFixed(1))),
              h('span', {
                className: 'mf-tag',
                title: '压力 = 周负荷 × 单调性（Foster strain）。同一周量下，单调性越高，压力越大',
              }, '压力 ' + (tr.fit.strain === null ? '—' : Math.round(tr.fit.strain))))),
          // 有氧效率趋势：跑量之外的另一条「练到了没有」的证据。
          eff.ok ? h(EfCard, { eff }) : null,
          tr.race ? h('div', { className: 'mf-card__foot' },
            h('div', {
              className: 'mf-card__title',
              title: '按 Riegel 公式 t₂ = t₁ × (d₂/d₁)^1.06，用近 90 天每条 4.5 km 以上的跑外推后取最好值；只作参考，不等于实测成绩',
            }, '比赛预测 · 样本 ' + tr.race.from),
            h('div', { className: 'mf-chips' },
              tr.race.list.map((p, i) => h('span', { key: i, className: 'mf-tag' }, p.k + ' ' + p.time))),
          ) : null,
          tr.flags.length ? h('div', { className: 'mf-card__foot' },
            tr.flags.map((f, i) => h('div', {
              key: i,
              className: 'mf-note is-tight',
              style: { color: f.tone === 'err' ? C.err : C.warn, marginTop: i ? 4 : 0 },
            }, f.text)),
          ) : null,
          h('div', { className: 'mf-card__foot' },
            '本月 ' + tr.totals.month.km.toFixed(1) + ' km · ' + tr.totals.month.n + ' 次' +
            ' · 本年 ' + tr.totals.year.km.toFixed(0) + ' km · ' + tr.totals.year.n + ' 次' +
            ' · 近 4 周周均 ' + tr.avgKm.toFixed(1) + ' km' +
            (tr.streak > 0 ? ' · 连续训练 ' + tr.streak + ' 天' : '') +
            (tr.last ? ' · 上次 ' + tr.last.date.slice(5) + ' ' + Number(tr.last.distance_km || 0).toFixed(1) + ' km' +
              (tr.last.pace ? ' @' + tr.last.pace : '') : '')),
        ) : null,

        // ---- 历史：12 周日历热力格 + 本周 vs 上周 + 个人最佳（参考 Strava / Garmin Connect）----
        hist.ok ? h('section', { className: 'mf-card' },
          h('div', { className: 'mf-card__head' },
            h('strong', { className: 'mf-card__title', title: '每天一格，颜色越深 train_load 越大；点有训练的格子跳到那天' }, '日历 · 近 12 周'),
            h('span', { className: 'mf-card__meta' }, hist.cmp.now.n + ' 次 / 近 7 天'),
          ),
          h('div', { className: 'mf-heat', role: 'img', 'aria-label': '近 12 周训练热力图，颜色深浅表示当天负荷' },
            hist.heat.map((col, ci) => h('div', { key: ci, className: 'mf-heat__col' },
              col.map((c) => h('span', {
                key: c.date,
                className: 'mf-heat__cell' + (c.future ? ' is-future' : ' is-on') + (c.load ? ' is-hit' : '') + (c.today ? ' is-today' : ''),
                style: c.level ? { opacity: [0, .22, .42, .66, .92][c.level] } : undefined,
                title: c.date + (c.n ? '：' + c.n + ' 次 · ' + c.km.toFixed(1) + ' km · 负荷 ' + Math.round(c.load) : '：没练'),
                onClick: c.future ? undefined : () => {
                  setDayDate(c.date)
                  setTimeout(() => {
                    const el = document.getElementById('mf-day')
                    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' })
                  }, 80)
                },
              })))),
          ),
          h('div', { className: 'mf-legend', style: { marginBottom: 10 } },
            h('span', null, '浅=轻，深=重；空心=没练'),
            h('span', null, '最大单日 ' + Math.round(hist.maxLoad))),
          (function () {
            const pct = (a, b) => (b > 0 ? Math.round(((a - b) / b) * 100) : (a > 0 ? 100 : 0))
            const del = (a, b) => {
              const p = pct(a, b)
              if (!a && !b) return '两周都没数据'
              if (!p) return '与上周持平'
              return (p > 0 ? '▲ ' : '▼ ') + Math.abs(p) + '% 较上周'
            }
            return h('div', { className: 'mf-kpis is-4' },
              statCell('次数', hist.cmp.now.n + ' 次', del(hist.cmp.now.n, hist.cmp.prev.n), '本周（近 7 天）vs 上周'),
              statCell('距离', hist.cmp.now.km.toFixed(1) + ' km', del(hist.cmp.now.km, hist.cmp.prev.km), '本周 vs 上周里程'),
              statCell('时长', fmtHours(hist.cmp.now.sec) + ' h', del(hist.cmp.now.sec, hist.cmp.prev.sec), '本周 vs 上周总时长'),
              statCell('负荷', String(Math.round(hist.cmp.now.load)), del(hist.cmp.now.load, hist.cmp.prev.load), 'train_load 合计；跨周比较才有效'),
            )
          })(),
          hist.pb.length ? h('div', { className: 'mf-card__foot' },
            h('div', { className: 'mf-card__title', title: '本地全部历史里的最好值；不是分段纪录（不算 5 km PB 那种）' }, '个人最佳'),
            h('div', { className: 'mf-chips' },
              hist.pb.map((p, i) => h('span', { key: i, className: 'mf-tag', title: p.k + '：' + p.sub }, p.k + ' ' + p.v)))) : null,
        ) : null,

        // ---- 「这一天」：1 分钟心率曲线 + 睡眠分期色带 + 静息心率 + 当天课次 ----
        // 云端最细粒度就是 1 分钟；逐秒只在「本机镜像」里，所以这里标题写明粒度，避免误解。
        h('section', { className: 'mf-card', id: 'mf-day' },
          h('div', { className: 'mf-card__head' },
            h('strong', { className: 'mf-card__title', title: '云端 1 分钟心率 + 睡眠分期 + 静息心率 + 当天课次' }, '这一天'),
            h('span', { className: 'mf-card__meta', title: '云端心率原始粒度 1 分钟；1 秒级只有本机 record 能给' },
              snap && snap.hr_1min_points ? snap.hr_1min_points.toLocaleString() + ' 点 / ' + snap.hr_1min_days + ' 天' : ''),
          ),
          h('div', { className: 'mf-row-actions', style: { marginTop: 0, marginBottom: 8, flexWrap: 'wrap' } },
            h('button', {
              type: 'button', className: 'mf-btn is-icon is-sm', title: '前一天', 'aria-label': '前一天',
              onClick: () => setDayDate((d) => shiftDate(d || dayDate, -1)),
            }, ico('chevronLeft', 12)),
            h('input', {
              value: dayDate, onChange: (e) => setDayDate(e.target.value.trim()),
              type: 'date', 'aria-label': '选择日期',
              title: '选一天，看当天的 1 分钟心率曲线与睡眠分期',
              className: 'mf-input is-sm',
              style: { width: 128 },
            }),
            h('button', {
              type: 'button', className: 'mf-btn is-icon is-sm', title: '后一天', 'aria-label': '后一天',
              onClick: () => setDayDate((d) => shiftDate(d || dayDate, 1)),
            }, ico('chevronRight', 12)),
            dayData ? btn('导出 CSV', () => {
              const ok = downloadText('mifit-' + dayDate + '.csv', dayCsv(dayData, dayDate), 'text/csv')
              setToast({ text: ok ? '已导出 ' + dayDate + ' 的 CSV' : '导出失败：当前环境不支持本地下载', kind: ok ? 'ok' : 'err', at: Date.now() })
            }, { small: true, title: '把这一天的心率（1 分钟一点）与睡眠分期导出为 CSV，本地生成、不上传' }) : null,
            dayLoading ? h('span', { className: 'mf-dim', role: 'status' }, '载入中…') : null,
          ),

          dayErr ? h('div', { style: { color: C.err, lineHeight: 1.5 } },
            '这一天读取失败：' + dayErr,
            h('span', { style: { marginLeft: 6 } }, btn('重试', () => loadDay(dayDate), { title: '重新读取这一天' }))) : null,

          dayData ? (function () {
            const hrPts = dayHrToPoints(dayData.hr && dayData.hr.points)
            const hrCfg = buildChart(hrPts, { h: 78 })
            const tl = stageTimeline(dayData.sleep_stages)
            const acts = dayData.activities || []
            // 当天心率区间：小米五区（热身/燃脂/有氧/无氧/极限），按秒汇总
            const ZONE_KEYS = [['warmup', '热身', .18], ['fatburn', '燃脂', .34], ['aerobic', '有氧', .52], ['anaerobic', '无氧', .74], ['extreme', '极限', 1]]
            const zoneSec = {}
            acts.forEach((a) => {
              const z = (a && a.zones) || {}
              ZONE_KEYS.forEach((kk) => { zoneSec[kk[0]] = (zoneSec[kk[0]] || 0) + (Number(z[kk[0]]) || 0) })
            })
            const zoneTotal = ZONE_KEYS.reduce((s, kk) => s + (zoneSec[kk[0]] || 0), 0)
            const zoneParts = zoneTotal > 0 ? ZONE_KEYS.map((kk) => ({
              label: kk[1], sec: zoneSec[kk[0]] || 0, opacity: kk[2], pct: ((zoneSec[kk[0]] || 0) / zoneTotal) * 100,
            })).filter((p) => p.sec > 0) : null
            return h('div', null,
              hrCfg ? h('div', { style: { marginBottom: 8 } },
                h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 2 } },
                  '心率 / bpm · ' + hrPts.length + ' 点（每分钟一点）'),
                h(Sparkline, {
                  cfg: hrCfg, color: C.err,
                  maxLabel: '最大 ' + Math.round(hrCfg.max) + ' bpm',
                  minLabel: '最小 ' + Math.round(hrCfg.min) + ' bpm',
                  aria: '当天心率曲线，最大 ' + Math.round(hrCfg.max) + '，最小 ' + Math.round(hrCfg.min) + ' bpm',
                })) : h('div', { style: { color: C.dim, marginBottom: 8 } },
                (!hrCfg && cov && cov.heart_rate && cov.heart_rate.last_date && dayDate && cov.heart_rate.last_date < dayDate)
                  ? h('span', null,
                    '本机逐分钟心率只补到 ' + cov.heart_rate.last_date + '，这天还没拉过。',
                    h('span', { style: { marginLeft: 6 } }, btn('补拉（增量）', () => pullFinest(14, true), { title: '只补本地 CSV 之后的点，通常几秒' })),
                    h('span', { style: { marginLeft: 4 } }, btn('整段重拉 14 天', () => pullFinest(14, false), { title: '按 14 天窗口重拉一遍，较慢（1 天窗口也要 1~2 分钟）', kind: 'quiet' })))
                  : '这一天没有心率点（手环没戴或没同步）。'),

              zoneParts ? h('div', { style: { marginBottom: 8 } },
                h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 1 }, title: '小米五区间按当天课次时长汇总；空条说明这天没有课次' },
                  '心率区间 · ' + fmtDur(zoneTotal) + '（课次内）'),
                h('div', { className: 'mf-zonebar', role: 'img', 'aria-label': zoneParts.map((p) => p.label + ' ' + Math.round(p.pct) + '%').join('，') },
                  zoneParts.map((p, i) => h('span', {
                    key: i, style: { width: p.pct + '%', opacity: p.opacity },
                    title: p.label + ' ' + fmtDur(p.sec) + ' · ' + p.pct.toFixed(0) + '%',
                  }))),
                h('div', { className: 'mf-legend' },
                  zoneParts.map((p, i) => h('span', { key: i },
                    h('i', { style: { opacity: p.opacity } }),
                    p.label + ' ' + Math.round(p.pct) + '%')))) : null,

              tl ? h('div', { style: { marginBottom: 8 } },                h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 3 }, title: '按真实钟点定位；一天可能有多个 session（含午睡）' },
                  '睡眠分期 · ' + tl.total_min + ' 分钟（' + tl.clock[0] + ' → ' + tl.clock[1] + '）'),
                h('div', { style: { display: 'flex', height: 12, borderRadius: 4, overflow: 'hidden', marginBottom: 4, border: '1px solid ' + C.line } },
                  tl.items.map((x, i) => h('span', {
                    key: i, title: x.title,
                    style: { width: x.width + '%', background: x.color, display: 'inline-block' },
                  }))),
                h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 'var(--mf-fs-2)' } },
                  tl.legend.map((x, i) => h('span', { key: i, style: { color: C.dim }, title: x.state + ' 共 ' + x.min + ' 分钟' },
                    h('span', { 'aria-hidden': 'true', style: { display: 'inline-block', width: 7, height: 7, borderRadius: 2, background: x.color, marginRight: 4 } }),
                    x.state + ' ' + x.min + '′ · ' + x.pct + '%')))) : h('div', { style: { color: C.dim, marginBottom: 8, lineHeight: 1.6 } },
                '这一晚没有分期数据（云端只有总时长，没有 segment_details）。',
                cov && cov.sleep && cov.sleep.last_night
                  ? h('span', { style: { marginLeft: 6 } }, '本地分期已补到 ' + cov.sleep.last_night + '。')
                  : null,
                h('span', { style: { marginLeft: 6 } },
                  btn('补拉最近 30 天分期', pullSleep, { small: true, title: '从云端拉最近 30 天的睡眠分期（含每段起止），通常 10~30 秒；不覆盖本地更早的数据' }))),

              h('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 'var(--mf-fs-3)', marginBottom: acts.length ? 8 : 0 } },
                h('span', { style: { color: C.dim } }, '静息心率 ',
                  h('span', { style: { color: C.fg, fontVariantNumeric: 'tabular-nums' } },
                    dayData.resting_hr !== null && dayData.resting_hr !== undefined ? dayData.resting_hr + ' bpm' : '—')),
                h('span', { style: { color: C.dim } }, '课次 ',
                  h('span', { style: { color: C.fg } }, acts.length + ' 条')),
              ),

              acts.length ? h('div', null,
                acts.map((a, i) => h('div', { key: i, className: 'mf-day-act' + (i ? ' is-sep' : '') },
                  h('span', { className: 'mf-day-act__time' }, a.time || ''),
                  h('span', null, typeLabel(a.type)),
                  h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, fmtKm(a.distance_km)),
                  h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, fmtDur(a.duration_s)),
                  h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, fmtPace(a.pace_s_per_km)),
                  h('span', { style: { fontVariantNumeric: 'tabular-nums', color: C.dim } }, fmtHr(a.avg_hr, a.max_hr))))) : null,

              // GPS 轨迹：官方导出包里的 1 Hz 经纬度，离线画成折线（不请求任何地图瓦片）。
              (function () {
                const tp = trackPath(dayData.track && dayData.track.points, { w: 520, h: 150 })
                if (!tp) return null
                return h('div', { style: { marginTop: 8 } },
                  h('div', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)', marginBottom: 2 }, title: '来自官方导出包的 GPX，1 Hz；形状等比，不带地图底图' },
                    'GPS 轨迹 · ' + tp.n + ' 点 · 南北 ' + (tp.latSpan * 111).toFixed(2) + ' km / 东西 '
                    + (tp.lonSpan * 111 * Math.cos((28 * Math.PI) / 180)).toFixed(2) + ' km'),
                  h('svg', {
                    viewBox: '0 0 ' + tp.W + ' ' + tp.H, width: tp.W, height: tp.H, role: 'img',
                    'aria-label': '当天 GPS 轨迹，' + tp.n + ' 个点',
                    style: { display: 'block', width: '100%', maxWidth: tp.W, height: 'auto', border: '1px solid ' + C.line, borderRadius: 6 },
                  },
                    h('title', null, '当天 GPS 轨迹，' + tp.n + ' 个点'),
                    h('path', { d: tp.d, fill: 'none', stroke: C.accentLine, strokeWidth: 1.4, strokeLinejoin: 'round', strokeLinecap: 'round' }),
                    h('circle', { cx: tp.start.x, cy: tp.start.y, r: 3, fill: C.ok }),
                    h('circle', { cx: tp.end.x, cy: tp.end.y, r: 3, fill: C.err })))
              })(),
            )
          })() : null,
        ),


        h('div', { style: { borderTop: '1px solid ' + C.line, paddingTop: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap', gap: 6 } },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              h('div', { className: 'mf-seg', role: 'group', 'aria-label': '数据来源' },
                btn('云端 ' + cloudCount + ' 条', () => setTab('cloud'), { primary: tab === 'cloud', title: '显示 hlth.io.mi.com 的全历史（推荐）' }),
                showLocal ? btn('本机 ' + localCount + ' 条', () => setTab('local'), { primary: tab === 'local', title: '显示本机镜像里 App 保存过的课次' }) : null,
              ),
              loading ? h('span', { className: 'mf-dim', role: 'status' }, '刷新中…') : null,
            ),
            btn(busy === 'check' ? '校验中…' : '校验一致性', runCheck, { busy: busy === 'check', title: '把本机逐秒统计的均值与云端聚合值逐条对照' }),
            btn('复制摘要', () => {
              const lines = ['# 小米运动健康 · 摘要', '- 生成时间：' + new Date().toLocaleString()]
              const svc = scope && scope.service
              if (svc) lines.push('- 本机服务：' + (svc.up ? '运行中' : svc.state + (svc.reason ? '（' + svc.reason + '）' : '')))
              lines.push('- 云端记录：' + cloudCount + ' 条' + (rowsTotal > rows.length ? '（当前载入 ' + rows.length + ' 条）' : ''))
              if (showLocal) lines.push('- 本机镜像：' + localCount + ' 条')
              if (dayData) {
                const hrN = dayData.hr && Array.isArray(dayData.hr.points) ? dayData.hr.points.length : 0
                const stN = Array.isArray(dayData.sleep_stages) ? dayData.sleep_stages.length : 0
                lines.push('- 这一天 ' + dayDate + '：心率 ' + hrN + ' 点，睡眠 ' + stN + ' 段')
              }
              const text = lines.join('\n')
              const done = (ok) => setToast({ text: ok ? '摘要已复制到剪贴板' : '复制失败：浏览器没有授权剪贴板', kind: ok ? 'ok' : 'err', at: Date.now() })
              try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                  navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(false))
                  return
                }
              } catch (e) { /* 不支持就报错，不静默 */ }
              done(false)
            }, { title: '把当前状态拼成 Markdown 摘要，复制到剪贴板' }),
          ),

          (tab === 'cloud') ? h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' },
            role: 'group', 'aria-label': '云端记录日期范围筛选',
          },
            h('span', { className: 'mf-dim' }, '日期范围'),
            h('div', { className: 'mf-seg', role: 'group', 'aria-label': '云端记录日期范围筛选' },
              ['all', '30', '90'].map((k) => btn(rangeName[k], () => setRange(k), {
                key: 'range-' + k,
                primary: range === k,
                title: k === 'all' ? '不按日期过滤（载入范围内）' : '只显示最近 ' + k + ' 天的记录',
              })),
            ),
            h('span', { className: 'mf-dim', style: { marginLeft: 4 } }, '类型'),
            h('div', { className: 'mf-seg', role: 'group', 'aria-label': '云端记录类型筛选' },
              [['all', '全部'], ['run', '跑步'], ['walk', '健走'], ['cycle', '骑行'], ['other', '其它']].map((pair) => btn(pair[1], () => setTypeFilter(pair[0]), {
                key: 'type-' + pair[0],
                small: true,
                pressed: typeFilter === pair[0],
                primary: typeFilter === pair[0],
                title: pair[0] === 'all' ? '不按类型过滤' : '只看' + pair[1] + '（跑步含跑步机）',
              })),
            ),
            h('span', { style: { color: C.dim, marginLeft: 'auto', fontSize: 'var(--mf-fs-2)' }, title: '已一次性载入全部记录，筛选在本地做' },
              '已载入 ' + rows.length + (rowsTotal > rows.length ? ' / ' + rowsTotal : '') + ' 条'),
            btn('导出 CSV', () => {
              const ok2 = downloadText('mifit-activities.csv', recordsCsv(cloudFiltered))
              setToast({
                text: ok2
                  ? '已导出 ' + cloudFiltered.length + ' 条记录'
                  : '导出失败：当前环境不支持本地下载',
                kind: ok2 ? 'ok' : 'err',
                at: Date.now(),
              })
            }, {
              small: true,
              title: '把当前筛选（' + cloudFiltered.length + ' 条）导出成 CSV：日期 / 类型 / 距离 / 时长 / 配速 / 心率，本地拼装、不上传',
            }),
          ) : null,

          (tab === 'cloud' && rowsErr) ? h('div', { style: { color: C.err, marginBottom: 6, lineHeight: 1.5 } },
            '云端列表读取失败：' + rowsErr,
            rows.length ? h('span', { style: { color: C.dim } }, '（下面是上次载入的数据）') : null,
            h('span', { style: { marginLeft: 6 } }, btn('重试', load, { title: '重新读取云端列表；不会触发云端同步' }))) : null,

          (tab === 'local' && localErr) ? h('div', { style: { color: C.err, marginBottom: 6, lineHeight: 1.5 } },
            '本机读取失败：' + localErr,
            local.length ? h('span', { style: { color: C.dim } }, '（下面是上次载入的数据）') : null,
            h('span', { style: { marginLeft: 6 } }, btn('重试', load, { title: '重新读取本机镜像；不会触发重新扫描' }))) : null,

          (tab === 'local' && prefetch.total > 0 && prefetch.done < prefetch.total) ? h('div', {
            style: { color: C.dim, marginBottom: 6, lineHeight: 1.5 },
          }, '正在后台导入本机明细 ' + prefetch.done + ' / ' + prefetch.total + ' …（不用逐条点开）') : null,

          (tab === 'local' && prefetch.total > 0 && prefetch.done >= prefetch.total) ? h('div', {
            style: { color: C.dim, marginBottom: 6, lineHeight: 1.5 },
          }, '本机明细已全部导入（' + prefetch.total + ' 条）：点任意一行秒开，不用再一条条点。') : null,

          (tab === 'local' && local.length > 0 && health && health.records > local.length) ? h('div', {
            style: { color: C.dim, marginBottom: 6, lineHeight: 1.5 },
            title: '/cloud/check 只返回本机与云端能配对的课次，未配对的不会出现在表格里',
          }, '本机扫描到 ' + health.records + ' 条，表格只显示能在云端配对的 ' + local.length + ' 条。') : null,

          tab === 'cloud'
            ? (loading && !rows.length
              ? h('div', { style: { color: C.dim, padding: '6px 2px' }, role: 'status' },
                  h('span', { className: 'mf-spin', style: { marginRight: 6 } }, ico('spinner')), '云端记录载入中…')
              : table(cloudView, 'cloud', rowsErr
                ? '云端列表读取失败，上方有错误说明和重试。'
                : range === 'all'
                  ? '云端还没有数据：点「云端全量」拉一次'
                  : '所选日期范围内没有记录，点「全部」看看'))
            : (loading && !local.length
              ? h('div', { style: { color: C.dim, padding: '6px 2px' } }, '本机记录载入中…')
              : table(localView, 'local', localErr
                ? '本机记录读取失败，上方有错误说明和重试。'
                : health && health.records > local.length
                  ? '本机扫描到 ' + health.records + ' 条，但没有能在云端配对的记录（/cloud/check 只返回配对记录）'
                  : '本机镜像没有记录：先在 App 里同步手环，再点「同步」')),

          tab === 'cloud' && cloudFiltered.length > 0 ? h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' },
          },
            cloudView.length < cloudFiltered.length
              ? btn('显示更多（+' + Math.min(60, cloudFiltered.length - cloudView.length) + '）',
                  () => setVisibleCount((c) => Math.min(c + 60, cloudFiltered.length)),
                  { title: '每次多显示 60 行；全部 ' + cloudFiltered.length + ' 条都在本地，可一直展开到底' })
              : null,
            h('span', { style: { color: C.dim, fontSize: 'var(--mf-fs-2)' } },
              '已显示 ' + cloudView.length + ' / ' + cloudFiltered.length + ' 条'
              + (range === 'all' ? '' : '（' + rangeName[range] + '内）')
              + (rowsTotal > rows.length ? ' · 已载入 ' + rows.length + ' 条，云端共 ' + rowsTotal + ' 条' : '')),
          ) : null,
        ),

        check && check.pairs ? h('div', { style: { marginTop: 10, borderTop: '1px solid ' + C.line, paddingTop: 8 } },
          h('div', { style: { color: C.dim, marginBottom: 4 } }, '数据一致性（本机逐秒统计 vs 云端聚合）'),
          check.pairs.length === 0
            ? h('div', { style: { color: C.dim } }, '本机与云端没有可配对的课次（App 还没把这次记录落盘）')
            : h('div', null, check.pairs.map((p, i) => {
              const keys = Object.keys(p.diff || {})
              return h('div', { key: i, style: { marginBottom: 3 } },
                p.key + ' · ',
                keys.length === 0
                  ? h('span', { style: { color: C.ok } }, '一致')
                  : h('span', { style: { color: C.warn } }, keys.map((k) => k + ' 本机 ' + p.diff[k][0] + ' / 云端 ' + p.diff[k][1]).join('；')),
              )
            })),
          h('div', { style: { color: C.dim, marginTop: 4, lineHeight: 1.5 } }, check.note || ''),
        ) : null,

        h('div', { style: { marginTop: 10, color: C.dim, lineHeight: 1.6 } },
          '数据来源：hlth.io.mi.com 官方接口（运动 / 睡眠 / 静息心率 / 步数全历史），本机镜像只补逐秒细节。',
          '「云端全量」是增量刷新，不扫码、不导出、不抢焦点。',
        ),
        ),
      ) : null

      // 抽屉外壳：一层薄遮罩 + 右侧整高面板。点遮罩 = 关闭，Esc 也关。
      const panel = open ? h('div', { className: 'mf-panel-layer' },
        h('div', { className: 'mf-scrim', onClick: closePanel, 'aria-hidden': 'true' }),
        panelBox,
      ) : null
      // 和菜单一样必须挂到 body：composer 容器带 transform，留在树里的话
      // position: fixed 会以那个 30px 高的输入框为包含块（抽屉被压成一条）。
      const panelEl = panel && createPortal ? createPortal(portalShell(panel), document.body) : panel

      const busyToast = busy
        ? (BUSY_LABEL[busy] || '处理中')
        : (toast ? toast.text : '')
      const toastKind = busy ? 'info' : (toast ? toast.kind : 'info')
      const toastColor = toastKind === 'err' ? C.err : toastKind === 'ok' ? C.ok : toastKind === 'warn' ? C.warn : C.dim
      const toastNode = (!open && busyToast) ? h('div', {
        ref: toastRef,
        role: 'status', 'aria-live': 'polite', 'data-mifit-toast': '1',
        title: busy ? '' : (toastPin ? '已固定：点别处或按 Esc 关闭' : '点击固定，否则 3 秒后自动消失'),
        onMouseDown: (e) => e.stopPropagation(),
        onClick: (e) => { e.stopPropagation(); if (busy) return; if (toastPin) { setToastPin(false); setToast(null); return } setToastPin(true) },
        className: 'mf-toast',
        'data-tone': toastKind,
        'data-pinned': toastPin ? '1' : undefined,
        'data-busy': busy ? '1' : undefined,
        style: { right: toastPos.right, bottom: toastPos.bottom },
      },
        busy ? h('div', { className: 'mf-toast__row' },
          h('span', { className: 'mf-spin' }, ico('spinner')),
          h('span', { className: 'mf-toast__text' }, busyToast,
            h('span', { className: 'mf-toast__age' }, ' · 已用 ' + elapsed + 's'))) : h('div', {
          className: 'mf-toast__row',
        },
          h('span', { className: 'mf-toast__dot', 'aria-hidden': 'true' }),
          h('span', { className: 'mf-toast__text' }, busyToast),
          toastPin ? h('button', {
            type: 'button', 'aria-label': '关闭提示',
            className: 'mf-toast__close',
            onClick: (e) => { e.stopPropagation(); setToastPin(false); setToast(null) },
          }, ico('close', 12)) : null,
        ),
        busy ? h('div', { className: 'mf-bar', 'aria-hidden': 'true' }) : null,
      ) : null
      // 外壳 composer 容器带 transform，里面的 fixed 会以它为包含块 —— 和菜单一样挂到 body，
      // 才能真正按视口定位（不然 bottom 是相对 composer 量出来的，必然压住输入框）。
      const toastEl = toastNode && createPortal ? createPortal(portalShell(toastNode), document.body) : toastNode

      return h('div', {
        className: 'mifit-root',
        'data-mifit-theme': theme,
        style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 },
      },
        h('style', null, CSS),
        toastEl, menuEl, chip, panelEl,
      )
    }

    // 给验收脚本一个纯函数入口（不参与运行时渲染，也不污染 React 树）。
    try {
      if (typeof window !== 'undefined') {
        window.__mifitPure = {
      gapModel,
          fmtKm, fmtDur, fmtPace, fmtHr, fmtSpm, fmtKcal,
          filterByRange, sortByDate, seriesToSamples, buildChart, typeLabel,
          dayHrToPoints, stageTimeline, shiftDate, clockLabel, parseClock, trackPath,
          splitsSummary, kmProfileModel, gradeTone,
          trainingModel, efficiencyModel, formZoneOf, fmtHours,
          loadProfileOf, loadOf, withLoadMetric, decouplingOf, LOAD_METRICS,
          historyModel, dualTrend,
      toCsv, dayCsv,
        }
        // 组件也给验收脚本一份：react-dom/server 直接渲染字符串，不必开整个面板。
        window.__mifitComponents = { KmProfile, Sparkline, EfCard }
      }
    } catch (e) { /* 只读环境忽略 */ }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 只登记「怎么取」，不立刻取值：uiWorkspace 在 apply 阶段常常还没就绪。
        wsRef = () => {
          try { return ctx.get('uiWorkspace') } catch (e) { return null }
        }
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'mifit-connector', order: 20,
        }, Connector))
      },
    }
  },
})
