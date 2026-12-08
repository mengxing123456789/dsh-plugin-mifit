import fs from 'node:fs'

// ── DESIGN.md：读数网格改成 3 列瓷砖 ─────────────────────────────
{
  const f = 'docs/DESIGN.md'
  let d = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
  d = d.replace(
    '| `.mf-kpis` / `.mf-kpi` | 读数网格：标签在左、数值右对齐、下方补充说明；不做大数字瓷砖 |',
    '| `.mf-kpis` / `.mf-kpi` | 指标网格：3 列（9 项正好三行），每格是 surface-2 底、9px 圆的瓷砖；标签 10.5px 在上、数值 17px/600 + 单位 10.5px 在下、补充说明 10px 截断 |',
  )
  d = d.replace(
    '### 空状态与错误',
    `### 类型尺度的坑（务必遵守）

\`.mifit-root button, .mifit-root input, .mifit-root select\` **不能写 \`font: inherit\` 简写**——
简写会把 \`font-size\` 一起重置成父级（宿主 16px），而且选择器权重 (0,1,1) 高于 \`.mf-btn\` (0,1,0)，
整套令牌字号就全被盖掉，按钮和菜单会「胖一圈」。只能写 \`font-family: inherit\`。

### 空状态与错误`,
  )
  fs.writeFileSync(f, d, 'utf8')
  console.log('design ok')
}

// ── package.json ────────────────────────────────────────────
{
  const j = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  j.version = '1.4.1'
  fs.writeFileSync('package.json', JSON.stringify(j, null, 2) + '\n', 'utf8')
  console.log('version ' + j.version)
}

// ── CHANGELOG ───────────────────────────────────────────────
{
  const f = 'CHANGELOG.md'
  let t = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
  const i = t.indexOf('## [1.4.0]')
  const entry = `## [1.4.1] — 2026-12-08

### 修复（这次是根因，不是调样式）
- **整个界面的字号被宿主 16px 盖掉**：\`.mifit-root button, input, select { font: inherit }\` 这个 \`font\` 简写会把 \`font-size\` 一起重置，且权重 (0,1,1) 高于 \`.mf-btn\`/\`.mf-menu__item\` (0,1,0)——所以按钮、菜单项、分段控件全都按 16px 渲染，令牌里的 10.5–13.5 从来没生效。改为只继承 \`font-family\`，一改之下整屏回正常比例。
- **指标区出现「空位」**：9 个指标是 3+3+3 三组，2 列布局每组都留一个空洞。改成 3 列后 9 项正好三行，无空洞。
- 内联字号（29 处 9.5/10/11/12/13/15）统一到 \`--mf-fs-*\` 令牌；记录列表的 1px 虚线分隔改成实线细线。

### 变更
- 指标格从「标签左 / 数值右」的读数行改成**瓷砖**：surface-2 底、9px 圆角、标签在上、17px 数值 + 10.5px 单位、10px 补充说明——对齐 Apple Health / Withings / Oura 的指标格做法（数字大、单位小、说明更小），而不是把标签和数字拉到两端。
- \`docs/DESIGN.md\` 增补「类型尺度的坑」，把 \`font\` 简写这条写进规范。

### 测试
- \`test_toast\` 22、\`test_profile\` 19、\`test_export\` 19 全过；真 GUI 截图核对菜单、面板、表格三处。

`
  t = t.slice(0, i) + entry + t.slice(i)
  fs.writeFileSync(f, t, 'utf8')
  console.log('changelog ok')
}
