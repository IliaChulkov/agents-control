import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { t } from './i18n.mjs'

export const DEFAULT_COLOR = '#e5252a'

export function imageSize(buf) {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), mime: 'image/png' }
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), mime: 'image/gif' }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++
        continue
      }
      const m = buf[i + 1]
      if (m === 0xff) {
        i++
        continue
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2
        continue
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5), mime: 'image/jpeg' }
      i += 2 + buf.readUInt16BE(i + 2)
    }
    return null
  }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const kind = buf.toString('ascii', 12, 16)
    if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), mime: 'image/webp' }
    if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, mime: 'image/webp' }
    if (kind === 'VP8L') {
      const b = buf.readUInt32LE(21)
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, mime: 'image/webp' }
    }
  }
  return null
}

function numbers(text, count, flag) {
  const parts = text.split(',').map((p) => Number(p.trim()))
  if (parts.length !== count || parts.some((n) => !Number.isFinite(n))) throw new Error(t('--{flag}: нужно {count} числа через запятую, получено "{text}"', { flag, count, text }))
  return parts
}

function withLabel(value) {
  const i = value.indexOf(':')
  return i < 0 ? [value, ''] : [value.slice(0, i), value.slice(i + 1).trim()]
}

export function parseMarkArgs(argv) {
  const out = { input: null, output: null, rects: [], arrows: [], texts: [], crop: null, frame: null, color: DEFAULT_COLOR }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('-')) {
      if (out.input) throw new Error(t('лишний аргумент: {arg}', { arg: a }))
      out.input = a
      continue
    }
    const v = argv[++i]
    if (v === undefined) throw new Error(t('флагу {flag} нужно значение', { flag: a }))
    if (a === '--rect') {
      const [nums, label] = withLabel(v)
      out.rects.push({ box: numbers(nums, 4, 'rect'), label })
    } else if (a === '--arrow') {
      const [nums, label] = withLabel(v)
      out.arrows.push({ line: numbers(nums, 4, 'arrow'), label })
    } else if (a === '--text') {
      const [nums, label] = withLabel(v)
      if (!label) throw new Error(t('--text: нужно x,y:текст'))
      out.texts.push({ at: numbers(nums, 2, 'text'), label })
    } else if (a === '--crop') out.crop = numbers(v, 4, 'crop')
    else if (a === '--frame') {
      const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(v.trim())
      if (!m) throw new Error(t('--frame: нужно ШИРИНАxВЫСОТА, например 1568x737, получено "{value}"', { value: v }))
      out.frame = [Number(m[1]), Number(m[2])]
    } else if (a === '--color') {
      if (!/^(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)$/.test(v)) throw new Error(t('--color: нужен цвет вида #e5252a или red'))
      out.color = v
    } else if (a === '-o' || a === '--out') out.output = v
    else throw new Error(t('неизвестный флаг {flag}', { flag: a }))
  }
  if (!out.input) throw new Error(t('нужен файл картинки'))
  return out
}

function esc(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const r = (n) => Math.round(n * 10) / 10

export function markSvg(buf, spec) {
  const size = imageSize(buf)
  if (!size || !size.width || !size.height) throw new Error(t('не понял формат картинки: нужен png, jpg, gif или webp'))
  const { width: W, height: H, mime } = size
  const sx = spec.frame ? W / spec.frame[0] : 1
  const sy = spec.frame ? H / spec.frame[1] : 1
  const [cx, cy, cw, ch] = spec.crop
    ? (() => {
        const x = Math.max(0, spec.crop[0] * sx)
        const y = Math.max(0, spec.crop[1] * sy)
        return [x, y, Math.min(W - x, spec.crop[2] * sx), Math.min(H - y, spec.crop[3] * sy)]
      })()
    : [0, 0, W, H]
  if (cw <= 0 || ch <= 0) throw new Error(t('--crop вне картинки'))
  const sw = Math.max(3, Math.round(Math.min(cw, ch) / 220))
  const fs = Math.max(14, Math.round(cw / 60))
  const color = spec.color || DEFAULT_COLOR
  const label = (x, y, text, below) => {
    const tw = Math.ceil([...text].length * fs * 0.6) + fs
    const th = Math.round(fs * 1.5)
    const lx = Math.min(Math.max(cx, x), cx + cw - tw)
    const ly = below ? y : Math.max(cy, y - th)
    return `<g><rect x="${r(lx)}" y="${r(ly)}" width="${tw}" height="${th}" rx="${Math.round(fs / 4)}" fill="${color}"/><text x="${r(lx + fs / 2)}" y="${r(ly + th * 0.72)}" font-size="${fs}" fill="#fff">${esc(text)}</text></g>`
  }
  const parts = []
  for (const { box, label: text } of spec.rects) {
    const [x, y, w, h] = [box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy]
    parts.push(`<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="${sw}" fill="none" stroke="${color}" stroke-width="${sw}"/>`)
    if (!text) continue
    const room = y - sw / 2 - Math.round(fs * 1.5) >= cy
    parts.push(label(x - sw / 2, room ? y - sw / 2 : y + h + sw / 2, text, !room))
  }
  for (const { line, label: text } of spec.arrows) {
    const [x1, y1, x2, y2] = [line[0] * sx, line[1] * sy, line[2] * sx, line[3] * sy]
    const ang = Math.atan2(y2 - y1, x2 - x1)
    const head = sw * 5
    const p = (a) => `${r(x2 - head * Math.cos(ang + a))},${r(y2 - head * Math.sin(ang + a))}`
    const bx = x2 - head * 0.8 * Math.cos(ang)
    const by = y2 - head * 0.8 * Math.sin(ang)
    parts.push(`<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(bx)}" y2="${r(by)}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"/>`)
    parts.push(`<polygon points="${r(x2)},${r(y2)} ${p(0.45)} ${p(-0.45)}" fill="${color}"/>`)
    if (text) parts.push(label(x1, y1, text, y1 - fs * 1.5 < cy))
  }
  for (const { at, label: text } of spec.texts) parts.push(label(at[0] * sx, at[1] * sy, text, true))
  const data = `data:${mime};base64,${buf.toString('base64')}`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${r(cw)}" height="${r(ch)}" viewBox="${r(cx)} ${r(cy)} ${r(cw)} ${r(ch)}" font-family="-apple-system, Helvetica, Arial, sans-serif" font-weight="600">`,
    `<image href="${data}" x="0" y="0" width="${W}" height="${H}"/>`,
    ...parts,
    '</svg>',
    '',
  ].join('\n')
}

export function cmdImg(sub, argv) {
  if (sub === 'size') {
    const file = argv[0]
    if (!file) throw new Error(t('img size <файл>'))
    const size = imageSize(readFileSync(resolve(file)))
    if (!size) throw new Error(t('не понял формат картинки'))
    console.log(`${size.width}x${size.height}`)
    return 0
  }
  if (sub !== 'mark') throw new Error('img: mark | size')
  const spec = parseMarkArgs(argv)
  const input = resolve(spec.input)
  if (!existsSync(input)) throw new Error(t('нет файла {path}', { path: input }))
  if (!spec.rects.length && !spec.arrows.length && !spec.texts.length && !spec.crop) throw new Error(t('нечего рисовать: добавь --rect, --arrow, --text или --crop'))
  const svg = markSvg(readFileSync(input), spec)
  const output = resolve(spec.output || join(dirname(input), `${basename(input, extname(input))}-marked.svg`))
  if (extname(output).toLowerCase() !== '.svg') throw new Error(t('-o: результат пишется в .svg'))
  writeFileSync(output, svg)
  console.log(output)
  console.log(/[\s()<>]/.test(output) ? `![](<${output}>)` : `![](${output})`)
  return 0
}
