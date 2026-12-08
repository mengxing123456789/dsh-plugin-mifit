// 打包一致性守卫：这些检查对应曾经在 CI 上真实炸过一次的坑。
// 1) package.json 必须能被 JSON.parse 直接读（带 BOM 会炸 CI 的组装步骤）
// 2) 关键文件必须在包里
// 3) 仓库文本文件不许带 BOM（BOM 会让 JSON/属性文件解析出意外）
// 4) .gitattributes 必须固定 LF，否则 Windows 上 git archive 的包与仓库字节不一致
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.dirname(fileURLToPath(import.meta.url))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fails.push(name); console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

const read = (f) => fs.readFileSync(path.join(DIR, f))
const text = (f) => read(f).toString('utf8')
const hasBom = (f) => {
  const b = read(f)
  return b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF
}

// 1. package.json
let pkg = null
try { pkg = JSON.parse(text('package.json')) } catch (e) { /* 下面统一报 */ }
ok('package.json 可被 JSON.parse 直接读取', !!pkg)
ok('包名固定为 dsh-plugin-mifit', pkg?.name === 'dsh-plugin-mifit', String(pkg?.name))
ok('版本号符合 semver', /^\d+\.\d+\.\d+$/.test(pkg?.version || ''), String(pkg?.version))
ok('许可证为 MIT', pkg?.license === 'MIT', String(pkg?.license))
ok('声明了 main 入口且文件存在', !!pkg?.main && fs.existsSync(path.join(DIR, pkg.main)), String(pkg?.main))

// 2. 关键文件
for (const f of ['client.js', 'index.js', 'update.mjs', 'README.md', 'LICENSE', 'CHANGELOG.md', '.gitattributes', 'config.example.json']) {
  ok(`存在 ${f}`, fs.existsSync(path.join(DIR, f)))
}

// 3. 不许带 BOM（.ps1 例外：Windows PowerShell 5.1 需要 BOM 才能正确读 UTF-8）
const noBom = ['package.json', 'client.js', 'index.js', 'README.md', 'CHANGELOG.md', 'LICENSE', '.gitattributes']
for (const f of fs.readdirSync(path.join(DIR, 'docs')).filter((x) => x.endsWith('.md')).map((x) => 'docs/' + x)) noBom.push(f)
for (const f of noBom) {
  if (!fs.existsSync(path.join(DIR, f))) continue
  ok(`${f} 无 BOM`, !hasBom(f))
}

// 4. 换行符策略
const attr = text('.gitattributes')
ok('.gitattributes 固定 LF', /\*\s+text=auto\s+eol=lf/.test(attr))
ok('.gitattributes 让 ps1 保持 CRLF', /\*\.ps1\s+text\s+eol=crlf/.test(attr))

// 5. 测试脚本自身被登记
ok('npm test 覆盖本文件', /test_packaging\.mjs/.test(pkg?.scripts?.test || ''))

console.log(fails.length ? `\nFAILED (${fails.length})` : `\nALL PASS (${pass})`)
process.exit(fails.length ? 1 : 0)
