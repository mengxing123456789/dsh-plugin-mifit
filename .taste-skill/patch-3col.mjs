import fs from 'node:fs'

const file = 'client.js'
let s = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

const needle = "className: 'mf-kpis'"
const before = s.split(needle).length - 1
s = s.split(needle).join("className: 'mf-kpis is-3'")

const cssAnchor = '      .mf-kv { display: grid;'
const add = `      .mf-kpis.is-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
      .mf-kpis.is-3 .mf-kpi { padding: 7px 9px 8px; }
      .mf-kpis.is-3 .mf-kpi__value { font-size: 17px; letter-spacing: -.015em; }
      .mf-kpis.is-3 .mf-kpi__sub { font-size: 10px; }
`
if (!s.includes(cssAnchor)) {
  console.error('CSS-ANCHOR-MISS')
  process.exit(1)
}
s = s.replace(cssAnchor, () => add + cssAnchor)
fs.writeFileSync(file, s, 'utf8')
console.log('kpis containers marked=' + before)
