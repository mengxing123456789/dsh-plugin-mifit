import fs from 'node:fs'

const file = 'client.js'
let s = fs.readFileSync(file, 'utf8')

const cssStart = s.indexOf('      .mf-kpis { display: grid;')
const cssEnd = s.indexOf('      .mf-kv { display: grid;')
if (cssStart < 0 || cssEnd < 0 || cssEnd < cssStart) {
  console.error('CSS-ANCHOR-MISS', cssStart, cssEnd)
  process.exit(1)
}

const newCss = `      .mf-kpis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
      .mf-kpi {
        display: grid; grid-template-rows: auto auto auto; row-gap: 1px;
        padding: 9px 11px 10px; min-width: 0;
        background: var(--mf-surface-2); border: 0; border-radius: var(--mf-r-md);
      }
      .mf-kpi:last-child:nth-child(odd) { grid-column: 1 / -1; }
      .mf-kpi__label {
        color: var(--mf-text-3); font-size: var(--mf-fs-1); letter-spacing: .02em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .mf-kpi__value {
        display: flex; align-items: baseline; gap: 3px;
        font-size: 20px; font-weight: 600; line-height: 1.12; letter-spacing: -.02em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .mf-kpi__unit { font-size: var(--mf-fs-1); font-weight: 500; color: var(--mf-text-3); letter-spacing: 0; }
      .mf-kpi__sub {
        color: var(--mf-text-3); font-size: var(--mf-fs-1); min-height: 12px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
`
s = s.slice(0, cssStart) + newCss + s.slice(cssEnd)

const oldFn = `    function statCell(label, value, sub, title) {
      return h('div', { className: 'mf-kpi', title },
        h('div', { className: 'mf-kpi__label' }, label),
        h('div', { className: 'mf-kpi__value' }, value),
        h('div', { className: 'mf-kpi__sub' }, sub || ''),
      )
    }`

const newFn = `    function statCell(label, value, sub, title) {
      const raw = String(value === null || value === undefined || value === '' ? '—' : value)
      const m = raw.match(/^([0-9.,+-]+(?:\\s*[%‰])?)\\s*(.*)$/)
      const num = m ? m[1] : raw
      const unit = m ? m[2] : ''
      return h('div', { className: 'mf-kpi', title },
        h('div', { className: 'mf-kpi__label' }, label),
        h('div', { className: 'mf-kpi__value' }, num, unit ? h('span', { className: 'mf-kpi__unit' }, unit) : null),
        h('div', { className: 'mf-kpi__sub' }, sub || ''),
      )
    }`

if (!s.includes(oldFn)) {
  console.error('FN-ANCHOR-MISS')
  process.exit(1)
}
s = s.replace(oldFn, () => newFn)
fs.writeFileSync(file, s, 'utf8')
console.log('patched; lines=' + s.split('\n').length)
