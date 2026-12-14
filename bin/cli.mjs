import { homedir } from 'node:os'
import { join } from 'node:path'
import { t } from './i18n.mjs'

export function agcHome() {
  return process.env.AGC_HOME || join(homedir(), '.agents-control')
}

export function parseArgs(argv, spec = {}) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      if (spec[key] === 'bool') {
        flags[key] = true
      } else {
        const v = argv[i + 1]
        if (v === undefined) throw new Error(t('флагу --{key} нужно значение', { key }))
        flags[key] = v
        i++
      }
    } else {
      positional.push(a)
    }
  }
  return { positional, flags }
}
