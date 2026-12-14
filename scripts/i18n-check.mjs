#!/usr/bin/env node
// Checks the two-language setup: no Russian text outside t()/plural(), every key has English.
// Run: node scripts/i18n-check.mjs [--unused]
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ts = createRequire(join(ROOT, 'server', 'package.json'))('typescript')
const CYR = /[Ѐ-ӿ]/
const SHOW_UNUSED = process.argv.includes('--unused')

function walk(dir, keep, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== 'dist') walk(p, keep, out)
    } else if (keep(p)) out.push(p)
  }
  return out
}

const isTest = (p) => /\.test\.[a-z]+$/.test(p)
const code = (p) => /\.(ts|tsx|mjs)$/.test(p) && !isTest(p)

// Each area: its source files and the dictionaries that must cover its keys.
const AREAS = [
  { name: 'web', files: walk(join(ROOT, 'web', 'src'), (p) => code(p) && !p.includes('/i18n/en')), dicts: ['shared/en.ts', ...walk(join(ROOT, 'web', 'src', 'i18n', 'en'), () => true).map((p) => relative(ROOT, p))] },
  { name: 'server', files: walk(join(ROOT, 'server', 'src'), (p) => code(p) && !p.includes('/i18n/')), dicts: ['shared/en.ts', 'server/src/i18n/en.ts'] },
  { name: 'shared', files: walk(join(ROOT, 'shared'), (p) => code(p) && !/\/(en|i18n)\.ts$/.test(p)), dicts: ['shared/en.ts'] },
  { name: 'cli', files: [...walk(join(ROOT, 'bin'), (p) => (code(p) || p.endsWith('/agc')) && !/\/(en|i18n)\.mjs$/.test(p))], dicts: ['bin/en.mjs'] },
  { name: 'install', files: [join(ROOT, 'install', 'install.mjs')], dicts: ['install/en.mjs'] },
]

async function loadDict(rel) {
  let src = readFileSync(join(ROOT, rel), 'utf8')
  src = src.replace(/^import .*$/gm, '').replace(/^addEnglish\(.*$/gm, '')
  const js = ts.transpileModule(src, { compilerOptions: { module: 'ESNext', target: 'ES2022' } }).outputText
  const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
  const dict = mod.default ?? mod.EN ?? mod.SHARED_EN
  if (!dict || typeof dict !== 'object') throw new Error(`${rel}: no dictionary export`)
  return dict
}

// A string literal; `n` is the number of its quote group in the whole pattern.
const lit = (n) => '([\'"`])((?:\\\\[\\s\\S]|(?!\\' + n + ')[^\\\\])*)\\' + n
const T_CALL = new RegExp(String.raw`(?<![\w.$])t\(\s*${lit(1)}`, 'g')
const PLURAL_CALL = new RegExp(String.raw`(?<![\w$])plural\(\s*[^,]+?,\s*${lit(1)}\s*,\s*${lit(3)}\s*,\s*${lit(5)}\s*\)`, 'g')

function unquote(quote, body, file) {
  if (quote === '`' && body.includes('${')) throw new Error(`${file}: t() key has \${...}, use {name} and vars: ${body.slice(0, 60)}`)
  return Function(`return ${quote}${body}${quote}`)()
}

let failed = false
const problem = (msg) => {
  failed = true
  console.log(msg)
}

for (const area of AREAS) {
  const dict = {}
  const dup = []
  for (const rel of area.dicts) {
    for (const [k, v] of Object.entries(await loadDict(rel))) {
      if (k in dict && dict[k] !== v) dup.push(`${k} -> "${dict[k]}" and "${v}" (${rel})`)
      dict[k] = v
    }
  }
  const used = new Set()
  const loose = []
  const missing = new Map()
  for (const file of area.files) {
    const rel = relative(ROOT, file)
    let src = readFileSync(file, 'utf8')
    const need = (key) => {
      used.add(key)
      if (!(key in dict) && CYR.test(key)) missing.set(key, rel)
    }
    try {
      src = src.replace(PLURAL_CALL, (m, q1, a, q2, b, q3, c) => {
        need(`${unquote(q1, a, rel)}|${unquote(q2, b, rel)}|${unquote(q3, c, rel)}`)
        return 'plural()'
      })
      src = src.replace(T_CALL, (m, q, body) => {
        need(unquote(q, body, rel))
        return 't('
      })
    } catch (err) {
      problem(err.message)
      continue
    }
    src.split('\n').forEach((line, i) => {
      if (CYR.test(line) && !line.includes('i18n-ok')) loose.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`)
    })
  }
  const unused = Object.keys(dict).filter((k) => !used.has(k))
  console.log(`${area.name}: ${used.size} keys, ${missing.size} without English, ${loose.length} lines with Russian outside t()`)
  if (missing.size) problem([...missing].map(([k, f]) => `  no English (${f}): ${k}`).join('\n'))
  if (loose.length) problem(loose.map((l) => `  outside t(): ${l}`).join('\n'))
  if (dup.length) console.log(dup.map((d) => `  warning, two translations: ${d}`).join('\n'))
  if (SHOW_UNUSED && area.name !== 'shared' && unused.length) console.log(unused.map((k) => `  unused: ${k}`).join('\n'))
}
process.exit(failed ? 1 : 0)
