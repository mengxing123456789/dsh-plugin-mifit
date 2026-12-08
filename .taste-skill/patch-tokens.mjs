import fs from 'node:fs'

const file = 'client.js'
let s = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
let n = 0

const swap = (from, to) => {
  const c = s.split(from).length - 1
  if (c) {
    s = s.split(from).join(to)
    n += c
  }
}

// 内联字号统一到令牌
swap('fontSize: 9.5', "fontSize: 'var(--mf-fs-1)'")
swap('fontSize: 10,', "fontSize: 'var(--mf-fs-1)',")
swap('fontSize: 10 }', "fontSize: 'var(--mf-fs-1)' }")
swap('fontSize: 11,', "fontSize: 'var(--mf-fs-2)',")
swap('fontSize: 11 }', "fontSize: 'var(--mf-fs-2)' }")
swap('fontSize: 12,', "fontSize: 'var(--mf-fs-3)',")
swap('fontSize: 12 }', "fontSize: 'var(--mf-fs-3)' }")
swap('fontSize: 13,', "fontSize: 'var(--mf-fs-4)',")
swap('fontSize: 15,', "fontSize: 'var(--mf-fs-5)',")

// 虚线分隔统一成实线细线
swap("'1px dotted ' + C.line", "'1px solid ' + C.line")

fs.writeFileSync(file, s, 'utf8')
console.log('replacements=' + n)
