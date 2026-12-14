import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EN } from './en.mjs'

const english = { ...EN }

/** Registers more English texts, for a script with its own dictionary (the installer). */
export function addEnglish(dict) {
  Object.assign(english, dict)
}

/** Language of an install without `lang` in config.json. */
export const DEFAULT_LANG = 'en'

export function isLang(v) {
  return v === 'ru' || v === 'en'
}

/** `AGC_LANG` wins over `lang` of config.json, the same rule as in the service. */
export function readLang(home = process.env.AGC_HOME || join(homedir(), '.agents-control')) {
  if (isLang(process.env.AGC_LANG)) return process.env.AGC_LANG
  try {
    const file = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
    if (isLang(file?.lang)) return file.lang
  } catch {
    // no config yet
  }
  return DEFAULT_LANG
}

let current = readLang()

export function getLang() {
  return current
}

export function setLang(next) {
  current = next
}

/**
 * Translates a CLI string. `ru` is the Russian text and the key of `bin/en.mjs`, `{name}` placeholders
 * are filled from `vars`. A text without a translation stays Russian.
 */
export function t(ru, vars) {
  const s = current === 'en' ? (english[ru] ?? ru) : ru
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s
}
