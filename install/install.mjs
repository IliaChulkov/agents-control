#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { t, setLang, addEnglish, isLang } from '../bin/i18n.mjs'
import { EN } from './en.mjs'
import { configureStatusLine } from './statusline.mjs'

addEnglish(EN)

const FLAGS = ['--uninstall', '--dry-run', '--no-launchd', '--force', '--links-only', '--with-style-rules', '--no-style-rules', '--help']
const args = new Set()
let LANG_FLAG = null
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--lang' || a.startsWith('--lang=')) {
      const value = a === '--lang' ? argv[++i] : a.slice('--lang='.length)
      if (!isLang(value)) fail(t('--lang ждет ru или en, получено: {value}', { value: value ?? '' }))
      LANG_FLAG = value
      setLang(value)
      continue
    }
    if (!FLAGS.includes(a)) fail(t('неизвестный флаг {flag}', { flag: a }))
    args.add(a)
  }
}
const UNINSTALL = args.has('--uninstall')
const DRY = args.has('--dry-run')
const NO_LAUNCHD = args.has('--no-launchd')
const FORCE = args.has('--force')
const LINKS_ONLY = args.has('--links-only')
const STYLE_FLAG = args.has('--with-style-rules') ? true : args.has('--no-style-rules') ? false : null

if (args.has('--help')) {
  console.log('node install/install.mjs [--lang ru|en] [--with-style-rules | --no-style-rules] [--links-only] [--uninstall] [--dry-run] [--no-launchd] [--force]')
  console.log(t('  --lang ru|en   язык скиллов, правил и сообщений; пишется в config.json'))
  console.log(t('  --with-style-rules  поставить и правила стиля: как писать пользователю, скриншоты до и после правок UI, бэклог, AskUserQuestion, /vote-page, блок правил Codex; пишется в config.json'))
  console.log(t('  --no-style-rules    убрать правила стиля и блок правил Codex, оставить только то, что нужно доске; пишется в config.json'))
  console.log(t('  --links-only   только язык, скиллы, правила и блок правил Codex: без проверок, хуков и launchd'))
  console.log(t('  --uninstall    убрать свои ссылки, хуки и launchd-сервис'))
  console.log(t('  --dry-run      показать, что будет сделано, и ничего не менять'))
  console.log(t('  --no-launchd   не трогать launchctl'))
  console.log(t('  --force        ставить, даже если обязательного чего то нет'))
  process.exit(0)
}
if (LINKS_ONLY && UNINSTALL) fail(t('--links-only и --uninstall вместе не работают'))
if (args.has('--with-style-rules') && args.has('--no-style-rules')) fail(t('--with-style-rules и --no-style-rules вместе не работают'))

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = homedir()
const AGC_HOME = process.env.AGC_HOME || join(HOME, '.agents-control')
const CLAUDE_DIR = join(HOME, '.claude')
const CODEX_DIR = process.env.CODEX_HOME || join(HOME, '.codex')
const CODEX_AGENTS = join(CODEX_DIR, 'AGENTS.md')
const CODEX_SKILLS = join(HOME, '.agents', 'skills')
const CONFIG = join(AGC_HOME, 'config.json')
const REPO_RULES = join(REPO, 'rules')
const SKILL_FILES = ['SKILL.md', 'SKILL.ru.md']
const BOARD_SKILLS = ['ag-review', 'ag-test', 'release-note']
const SETTINGS = join(CLAUDE_DIR, 'settings.json')
const AGC_BIN = join(AGC_HOME, 'bin', 'agc')
const PLIST = join(HOME, 'Library', 'LaunchAgents', 'com.agents-control.plist')
const TUNNEL_PLIST = join(HOME, 'Library', 'LaunchAgents', 'com.agents-control.tunnel.plist')
const LABEL = 'com.agents-control'
const MAIN_JS = join(REPO, 'server', 'dist', 'server', 'src', 'main.js')
const HOOK_SH = join(REPO, 'hooks', 'agc-hook.sh')
const HOOK_MARK = 'agc-hook.sh'
const STAMP = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
const BACKUP_DIR = join(AGC_HOME, 'backup', STAMP)
const DEFAULT_PORT = 7788
const NODE_MIN = [22, 12]
const CLAUDE_SETUP_URL = 'https://code.claude.com/docs/en/setup'

const HOOK_EVENTS = [
  { event: 'SessionStart' },
  { event: 'UserPromptSubmit' },
  { event: 'PreToolUse', matcher: 'AskUserQuestion|ExitPlanMode' },
  { event: 'PostToolUse' },
  { event: 'PreCompact' },
  { event: 'Notification' },
  { event: 'Stop' },
  { event: 'SubagentStop' },
  { event: 'SessionEnd' },
]

const log = (msg) => console.log(DRY ? `[dry-run] ${msg}` : msg)

function readConfig() {
  if (!existsSync(CONFIG)) return null
  let data
  try {
    data = JSON.parse(readFileSync(CONFIG, 'utf8'))
  } catch (e) {
    if (UNINSTALL) return null
    fail(t('{file} невалидный JSON ({error}), ничего не изменено', { file: CONFIG, error: e.message }))
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) fail(t('{file} не JSON объект, ничего не изменено', { file: CONFIG }))
  return data
}

function defaultsRead(key) {
  try {
    const r = spawnSync('defaults', ['read', '-g', key], { encoding: 'utf8', timeout: 5000 })
    return r.status === 0 ? r.stdout || '' : ''
  } catch {
    return ''
  }
}

/** System language: the first of AppleLanguages, AppleLocale, LC_ALL, LANG that has a value. `ru*` is Russian, the rest is English. */
function detectLang() {
  const found = [
    () => /[A-Za-z][\w-]*/.exec(defaultsRead('AppleLanguages'))?.[0],
    () => defaultsRead('AppleLocale').trim(),
    () => process.env.LC_ALL,
    () => process.env.LANG,
  ]
  for (const get of found) {
    const value = get()
    if (value) return /^ru/i.test(value) ? 'ru' : 'en'
  }
  return 'en'
}

const CONFIG_FILE = readConfig()
const ENV_LANG = isLang(process.env.AGC_LANG) ? process.env.AGC_LANG : null
const LANG = LANG_FLAG ?? ENV_LANG ?? (isLang(CONFIG_FILE?.lang) ? CONFIG_FILE.lang : null) ?? detectLang()
setLang(LANG)

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Style rules are opt-in: a flag wins, then `rules.style` of config.json. A config without the key means off. */
const STYLE = STYLE_FLAG ?? (isObject(CONFIG_FILE?.rules) && CONFIG_FILE.rules.style === true)
const PORT = Number.isInteger(CONFIG_FILE?.port) && CONFIG_FILE.port > 0 && CONFIG_FILE.port < 65536 ? CONFIG_FILE.port : DEFAULT_PORT

/**
 * Writes `lang` into config.json when --lang is given or the file has no `lang` yet, and `rules.style` when a style flag is given
 * or the file is new. `withDefaults` - a new file also gets the service defaults. The file always ends with mode 0600.
 */
function saveConfig(withDefaults) {
  const next = { ...(CONFIG_FILE ?? {}) }
  if (!CONFIG_FILE && withDefaults) {
    next.port = DEFAULT_PORT
    next.launch = { cwd: '~', dirs: [], pickRoots: ['~'], agent: 'claude' }
  }
  if (LANG_FLAG || !isLang(next.lang)) next.lang = LANG
  const styleSaved = isObject(CONFIG_FILE?.rules) && CONFIG_FILE.rules.style === STYLE
  if ((STYLE_FLAG !== null || !CONFIG_FILE) && !styleSaved) next.rules = { ...(isObject(next.rules) ? next.rules : {}), style: STYLE }
  const out = JSON.stringify(next, null, 2) + '\n'
  if (!CONFIG_FILE) {
    mkdirPrivate(AGC_HOME)
    if (!DRY) writeFileSync(CONFIG, out, { mode: 0o600 })
    log(t('создан {path}', { path: CONFIG }))
  } else {
    const changed = []
    if (next.lang !== CONFIG_FILE.lang) changed.push(`lang = ${LANG}`)
    if (next.rules !== CONFIG_FILE.rules) changed.push(`rules.style = ${STYLE}`)
    if (!DRY) {
      if (changed.length) writeFileSync(CONFIG, out, { mode: 0o600 })
      chmodSync(CONFIG, 0o600)
    }
    log(changed.length ? `${CONFIG}: ${changed.join(', ')}` : t('ок {path}', { path: CONFIG }))
  }
  log(t('Язык: {lang}. Сменить: Настройки → Общие → Язык, agc lang ru|en или node install/install.mjs --lang ru|en', { lang: LANG }))
  if (ENV_LANG && ENV_LANG !== LANG) log(t('внимание: в окружении AGC_LANG={env}, сервис и agc берут язык оттуда, а не из config.json', { env: ENV_LANG }))
}

function printRuleSets() {
  log(
    STYLE
      ? t('Правила: обязательные (нужны доске) и правила стиля. Убрать правила стиля: node install/install.mjs --no-style-rules')
      : t('Правила: только обязательные (нужны доске). Добавить правила стиля (как писать, скриншоты UI, бэклог, блок Codex): node install/install.mjs --with-style-rules'),
  )
}

function fail(msg) {
  console.error(t('ошибка: {msg}', { msg }))
  process.exit(1)
}

function mkdir(p) {
  if (DRY) return
  mkdirSync(p, { recursive: true })
}

/** A folder only the user can read: it holds config.json, the database and backups of settings. */
function mkdirPrivate(p) {
  if (DRY) return
  mkdirSync(p, { recursive: true, mode: 0o700 })
  chmodSync(p, 0o700)
}

function mkBackupDir() {
  mkdirPrivate(join(AGC_HOME, 'backup'))
  mkdirPrivate(BACKUP_DIR)
}

function lstatOrNull(p) {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}

function linkTarget(p) {
  const target = readlinkSync(p)
  return resolve(dirname(p), target)
}

function inRepo(target, root = REPO) {
  return target === root || target.startsWith(root + '/')
}

function isOurLink(p, root = REPO) {
  const st = lstatOrNull(p)
  return !!st && st.isSymbolicLink() && inRepo(linkTarget(p), root)
}

function skillMarker(file) {
  return '.agc-' + createHash('sha256').update(readFileSync(file)).digest('hex')
}

function isSkillCopy(dir) {
  const file = join(dir, 'SKILL.md')
  return lstatOrNull(file)?.isFile() && isOurLink(join(dir, skillMarker(file)))
}

function isOurDir(p) {
  const st = lstatOrNull(p)
  return !!st && st.isDirectory() && (isOurLink(join(p, 'SKILL.md')) || isSkillCopy(p))
}

function isOurs(p) {
  return isOurLink(p) || isOurDir(p)
}

function moveToBackup(p, rel) {
  const dest = join(BACKUP_DIR, rel)
  mkBackupDir()
  mkdir(dirname(dest))
  if (!DRY) {
    try {
      renameSync(p, dest)
    } catch {
      cpSync(p, dest, { recursive: true, dereference: false })
      rmSync(p, { recursive: true, force: true })
    }
  }
  return dest
}

function noteBackup(line) {
  if (DRY) return
  mkBackupDir()
  appendFileSync(join(BACKUP_DIR, 'backup.log'), line + '\n', { mode: 0o600 })
}

/** Removes what stands at `dest` if it is not ours: a foreign symlink is dropped with a note, a file or a folder goes to the backup. */
function clearForeign(dest, backupRel) {
  const st = lstatOrNull(dest)
  if (!st) return
  if (st.isSymbolicLink()) {
    const note = t('заменен симлинк {dest} -> {target}', { dest, target: readlinkSync(dest) })
    log(note)
    noteBackup(note)
    if (!DRY) unlinkSync(dest)
  } else {
    const moved = moveToBackup(dest, backupRel)
    const note = t('перенесено {from} -> {to}', { from: dest, to: moved })
    log(note)
    noteBackup(note)
  }
}

/** `fresh` - nothing stands at `dest` (or will not, in a dry run), `quiet` - no line for an unchanged link. */
function ensureLink(src, dest, backupRel, { quiet = false, fresh = false } = {}) {
  const st = fresh ? null : lstatOrNull(dest)
  if (st) {
    if (st.isSymbolicLink() && linkTarget(dest) === src) {
      if (!quiet) log(t('ок {path}', { path: dest }))
      return false
    }
    if (isOurLink(dest)) {
      if (!DRY) unlinkSync(dest)
    } else clearForeign(dest, backupRel)
  }
  mkdir(dirname(dest))
  if (!DRY) symlinkSync(src, dest)
  if (!quiet) log(t('симлинк {dest} -> {src}', { dest, src }))
  return true
}

/** Removes our symlink or our folder of symlinks. Files in the folder that are not our links go to the backup. */
function removeOurs(dest, backupRel, quiet = false) {
  if (isOurLink(dest)) {
    if (!DRY) unlinkSync(dest)
    if (!quiet) log(t('удален {path}', { path: dest }))
    return true
  }
  if (!isOurDir(dest)) return false
  const copy = isSkillCopy(dest)
  let foreign = 0
  for (const n of readdirSync(dest)) {
    const p = join(dest, n)
    if (isOurLink(p) || (copy && n === 'SKILL.md')) {
      if (!DRY) unlinkSync(p)
    } else foreign++
  }
  if (foreign) {
    const moved = moveToBackup(dest, backupRel)
    const note = t('перенесено {from} -> {to}', { from: dest, to: moved })
    log(note)
    noteBackup(note)
  } else {
    if (!DRY) rmdirSync(dest)
    if (!quiet) log(t('удален {path}', { path: dest }))
  }
  return true
}

function skillEntries(src) {
  return readdirSync(src).filter((n) => !n.startsWith('.') && !SKILL_FILES.includes(n))
}

function ensureSkill(name, root) {
  const src = join(REPO, 'skills', name)
  const dest = join(root, name)
  const backupRel = join('skills', name)
  const ru = join(src, 'SKILL.ru.md')
  if (LANG !== 'ru' || !existsSync(ru)) {
    const wasDir = isOurDir(dest)
    if (wasDir) removeOurs(dest, backupRel, true)
    ensureLink(src, dest, backupRel, { fresh: wasDir && DRY })
    return
  }
  let fresh = !lstatOrNull(dest)
  if (!fresh && !isOurDir(dest)) {
    if (isOurLink(dest)) {
      if (!DRY) unlinkSync(dest)
    } else clearForeign(dest, backupRel)
    fresh = true
  }
  mkdir(dest)
  const want = new Map(skillEntries(src).map((n) => [n, join(src, n)]))
  const codexDir = join(CODEX_SKILLS, name)
  const shared = lstatOrNull(codexDir)?.isSymbolicLink() && linkTarget(codexDir) === dest
  const copy = BOARD_SKILLS.includes(name) && (root === CODEX_SKILLS || shared)
  const marker = copy ? skillMarker(ru) : 'SKILL.md'
  want.set(marker, ru)
  let changed = fresh
  const file = join(dest, 'SKILL.md')
  if (copy && (fresh || !isSkillCopy(dest) || !isOurLink(join(dest, marker)))) {
    if (!DRY) {
      if (!fresh) unlinkSync(file)
      writeFileSync(file, readFileSync(ru), { flag: 'wx' })
    }
    changed = true
  } else if (!copy && !fresh && isSkillCopy(dest)) {
    if (!DRY) unlinkSync(file)
    changed = true
  }
  if (!fresh) {
    for (const n of readdirSync(dest)) {
      const p = join(dest, n)
      if (!want.has(n) && isOurLink(p)) {
        if (!DRY) unlinkSync(p)
        changed = true
      }
    }
  }
  for (const [n, target] of want) {
    if (ensureLink(target, join(dest, n), join(backupRel, n), { quiet: true, fresh })) changed = true
  }
  log(changed ? t('скилл {dest} из {ru}', { dest, ru }) : t('ок {path}', { path: dest }))
}

function repoSkills() {
  return listRepo('skills', (p) => isDir(p))
}

function linkSkills() {
  for (const n of repoSkills()) ensureSkill(n, join(CLAUDE_DIR, 'skills'))
  for (const n of BOARD_SKILLS) {
    const dest = join(CODEX_SKILLS, n)
    if (!lstatOrNull(dest) || isOurs(dest)) ensureSkill(n, CODEX_SKILLS)
  }
}

function unlinkSkills() {
  for (const n of BOARD_SKILLS) removeOurs(join(CODEX_SKILLS, n), join('codex-skills', n))
  for (const n of repoSkills()) removeOurs(join(CLAUDE_DIR, 'skills', n), join('skills', n))
}

/** Removes our links in ~/.claude/rules that point into the repo `rules/` folder, except the names in `keep`: ensureLink retargets those. */
function dropRuleLinks(keep = new Map()) {
  const dir = join(CLAUDE_DIR, 'rules')
  if (!isDir(dir)) return
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (keep.has(n) || !isOurLink(p, REPO_RULES)) continue
    if (!DRY) unlinkSync(p)
    log(t('удален {path}', { path: p }))
  }
}

function ruleFiles(dir) {
  if (!isDir(dir)) return []
  return readdirSync(dir)
    .filter((n) => !n.startsWith('.') && n.endsWith('.md'))
    .map((n) => [n, join(dir, n)])
}

/** `rules/<lang>/*.md` is the required set. `rules/<lang>/style/*.md` is linked only when style rules are on. Our other links are removed. */
function linkRules() {
  const dir = join(REPO_RULES, LANG)
  if (!isDir(dir)) fail(t('нет папки правил {dir}', { dir }))
  const want = new Map([...ruleFiles(dir), ...(STYLE ? ruleFiles(join(dir, 'style')) : [])])
  dropRuleLinks(want)
  for (const [n, src] of want) ensureLink(src, join(CLAUDE_DIR, 'rules', n), join('rules', n))
}

function listRepo(dir, filter) {
  const d = join(REPO, dir)
  if (!existsSync(d)) return []
  return readdirSync(d).filter((n) => !n.startsWith('.') && filter(join(d, n), n))
}

function isDir(p) {
  return lstatOrNull(p)?.isDirectory() ?? false
}

function chmodExec(p) {
  if (DRY || !existsSync(p)) return
  chmodSync(p, 0o755)
}

function readSettings() {
  if (!existsSync(SETTINGS)) return { exists: false, data: {}, raw: null }
  const raw = readFileSync(SETTINGS, 'utf8')
  let data
  try {
    data = JSON.parse(raw)
  } catch (e) {
    fail(t('{file} невалидный JSON ({error}), ничего не изменено', { file: SETTINGS, error: e.message }))
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    fail(t('{file} не JSON объект, ничего не изменено', { file: SETTINGS }))
  }
  if (data.hooks !== undefined && (data.hooks === null || typeof data.hooks !== 'object' || Array.isArray(data.hooks))) {
    fail(t('{file}: поле hooks не объект, ничего не изменено', { file: SETTINGS }))
  }
  return { exists: true, data, raw }
}

function hookCommand(event) {
  return `"${HOOK_SH}" ${event}`
}

function ourHookEntries(group) {
  if (!group || !Array.isArray(group.hooks)) return []
  return group.hooks.filter((h) => h && typeof h.command === 'string' && h.command.includes(HOOK_MARK))
}

function patchHooks(data) {
  let changed = false
  if (data.hooks === undefined) {
    data.hooks = {}
    changed = true
  }
  for (const { event, matcher } of HOOK_EVENTS) {
    if (data.hooks[event] !== undefined && !Array.isArray(data.hooks[event])) {
      fail(t('{file}: hooks.{event} не массив, ничего не изменено', { file: SETTINGS, event }))
    }
    const groups = data.hooks[event] ?? (data.hooks[event] = [])
    const command = hookCommand(event)
    let found = false
    for (const group of groups) {
      for (const h of ourHookEntries(group)) {
        found = true
        if (h.command !== command) {
          h.command = command
          changed = true
        }
        if (h.type !== 'command') {
          h.type = 'command'
          changed = true
        }
        if (h.async !== true) {
          h.async = true
          changed = true
        }
        if (h.timeout !== 5) {
          h.timeout = 5
          changed = true
        }
      }
    }
    if (!found) {
      const group = {}
      if (matcher) group.matcher = matcher
      group.hooks = [{ type: 'command', command, async: true, timeout: 5 }]
      groups.push(group)
      changed = true
    }
  }
  return changed
}

function stripHooks(data) {
  if (!data.hooks) return false
  let changed = false
  for (const event of Object.keys(data.hooks)) {
    const groups = data.hooks[event]
    if (!Array.isArray(groups)) continue
    const kept = []
    let eventChanged = false
    for (const group of groups) {
      if (!group || !Array.isArray(group.hooks)) {
        kept.push(group)
        continue
      }
      const rest = group.hooks.filter((h) => !(h && typeof h.command === 'string' && h.command.includes(HOOK_MARK)))
      if (rest.length === group.hooks.length) {
        kept.push(group)
        continue
      }
      changed = true
      eventChanged = true
      if (rest.length > 0) kept.push({ ...group, hooks: rest })
    }
    if (eventChanged) {
      if (kept.length === 0) delete data.hooks[event]
      else data.hooks[event] = kept
    }
  }
  if (changed && Object.keys(data.hooks).length === 0) delete data.hooks
  return changed
}

function writeSettings(state, data, label) {
  const out = JSON.stringify(data, null, 2) + '\n'
  if (state.raw !== null && state.raw === out) {
    log(t('settings.json без изменений'))
    return
  }
  if (state.exists) {
    const dest = join(BACKUP_DIR, 'settings.json')
    mkBackupDir()
    if (!DRY) writeFileSync(dest, state.raw, { mode: 0o600 })
    log(t('бэкап {file} -> {dest}', { file: 'settings.json', dest }))
  }
  mkdir(dirname(SETTINGS))
  if (!DRY) writeFileSync(SETTINGS, out)
  log(`settings.json: ${label}`)
}

function updateCodexInstructions(installRule) {
  const exists = existsSync(CODEX_AGENTS)
  const current = exists ? readFileSync(CODEX_AGENTS, 'utf8') : ''
  const userText = current.replace(/^<!-- agents-control screenshots -->\r?\n[\s\S]*?^<!-- \/agents-control screenshots -->(?:\r?\n){0,2}/m, '')
  let next = userText
  if (installRule) {
    const rule = readFileSync(join(REPO, 'install', LANG === 'ru' ? 'codex-agents.ru.md' : 'codex-agents.md'), 'utf8').trim()
    const block = `<!-- agents-control screenshots -->\n${rule}\n<!-- /agents-control screenshots -->\n`
    next = userText ? `${block}\n${userText}` : block
    const override = join(CODEX_DIR, 'AGENTS.override.md')
    if (existsSync(override) && readFileSync(override, 'utf8').trim()) {
      log(t('внимание: {override} имеет приоритет над {file}', { override, file: CODEX_AGENTS }))
    }
  }
  if (next === current) return
  if (exists && !LINKS_ONLY) {
    const dest = join(BACKUP_DIR, 'codex-AGENTS.md')
    mkBackupDir()
    if (!DRY) writeFileSync(dest, current, { mode: 0o600 })
    log(t('бэкап {file} -> {dest}', { file: CODEX_AGENTS, dest }))
  }
  mkdir(CODEX_DIR)
  if (!DRY) writeFileSync(CODEX_AGENTS, next, { mode: 0o600 })
  log(installRule ? t('{file}: правила Codex добавлены/обновлены', { file: CODEX_AGENTS }) : t('{file}: правила Codex удалены', { file: CODEX_AGENTS }))
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function renderPlist() {
  const tmpl = readFileSync(join(REPO, 'install', 'launchd.plist.tmpl'), 'utf8')
  const pathParts = [
    dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/Applications/agterm.app/Contents/MacOS',
  ]
  const PATH = [...new Set(pathParts)].join(':')
  const vars = {
    NODE: process.execPath,
    MAIN: MAIN_JS,
    REPO,
    AGC_HOME,
    PATH,
    OUT_LOG: join(AGC_HOME, 'logs', 'server.out.log'),
    ERR_LOG: join(AGC_HOME, 'logs', 'server.err.log'),
  }
  return tmpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) fail(t('в шаблоне plist неизвестная переменная {name}', { name: k }))
    return xmlEscape(vars[k])
  })
}

function launchctl(argv) {
  return spawnSync('launchctl', argv, { encoding: 'utf8' })
}

function uid() {
  return process.getuid ? process.getuid() : Number(spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim())
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function printBackups() {
  const root = join(AGC_HOME, 'backup')
  if (!existsSync(root)) return
  const found = []
  for (const ts of readdirSync(root)) {
    for (const sub of ['skills', 'rules']) {
      const d = join(root, ts, sub)
      if (existsSync(d)) for (const n of readdirSync(d)) found.push(join(d, n))
    }
  }
  if (found.length) {
    console.log('\n' + t('Бэкапы заменённых скиллов и правил (можно вернуть руками):'))
    for (const f of found) console.log(`  ${f}`)
  }
}

function loginWhich(bin) {
  const r = spawnSync('/bin/zsh', ['-lic', `command -v ${bin}`], { encoding: 'utf8', timeout: 15000 })
  return (r.stdout || '').split('\n').map((l) => l.trim()).find((l) => l.startsWith('/')) || null
}

function hasAgtermPlugin() {
  try {
    const data = JSON.parse(readFileSync(join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'), 'utf8'))
    return Object.keys(data.plugins ?? data).some((k) => k.startsWith('agterm@'))
  } catch {
    return false
  }
}

const CHROME_DIR = join(HOME, 'Library', 'Application Support', 'Google', 'Chrome')
const CHROME_HOST = join(CHROME_DIR, 'NativeMessagingHosts', 'com.anthropic.claude_code_browser_extension.json')

function claudeInChromeIssues() {
  if (!['/Applications/Google Chrome.app', join(HOME, 'Applications', 'Google Chrome.app')].some((p) => existsSync(p))) {
    return [t('нет Google Chrome, а без него не будет Claude in Chrome: https://www.google.com/chrome')]
  }
  const issues = []
  let host = null
  try {
    host = JSON.parse(readFileSync(CHROME_HOST, 'utf8'))
  } catch {
    host = null
  }
  if (!host || typeof host.path !== 'string' || !existsSync(host.path)) {
    issues.push(t('Claude Code не подключен к Chrome: запусти claude и выполни /chrome'))
  }
  const ids = (Array.isArray(host?.allowed_origins) ? host.allowed_origins : [])
    .map((o) => /^chrome-extension:\/\/([a-p]{32})\/?$/.exec(String(o))?.[1])
    .filter(Boolean)
  let profiles = []
  try {
    profiles = readdirSync(CHROME_DIR).filter((d) => d === 'Default' || d.startsWith('Profile '))
  } catch {
    profiles = []
  }
  if (!ids.length || !profiles.some((p) => ids.some((id) => isDir(join(CHROME_DIR, p, 'Extensions', id))))) {
    issues.push(t('в Chrome нет расширения Claude in Chrome: поставь его https://claude.ai/chrome и войди в тот же аккаунт'))
  }
  try {
    const cfg = JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8'))
    if (cfg.claudeInChromeDefaultEnabled !== true) issues.push(t('Claude in Chrome не включен по умолчанию: в claude выполни /chrome и включи "Enabled by default"'))
  } catch {
    issues.push(t('не прочитал ~/.claude.json: проверь в claude через /chrome, что Claude in Chrome включен по умолчанию'))
  }
  return issues
}

function nodeVersion(text) {
  const m = /v?(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''))
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function nodeTooOld(v) {
  return v[0] < NODE_MIN[0] || (v[0] === NODE_MIN[0] && v[1] < NODE_MIN[1])
}

/** `node -v` of the login shell: agents and scripts started by the service use that node, not the one stored in the launchd plist. */
function loginNodeVersion() {
  const r = spawnSync('/bin/zsh', ['-lic', 'node -v'], { encoding: 'utf8', timeout: 15000 })
  const line = (r.stdout || '').split('\n').map((l) => l.trim()).find((l) => /^v\d+\.\d+\.\d+$/.test(l))
  return line ? nodeVersion(line) : null
}

function preflight() {
  const errors = []
  const warnings = []
  const min = NODE_MIN.join('.')
  const hint = 'nvm install 22 && nvm alias default 22'
  if (process.platform !== 'darwin') errors.push(t('нужен macOS: сервис работает через launchd, osascript и open'))
  if (nodeTooOld(nodeVersion(process.version))) {
    errors.push(t('нужен Node {min} или новее, установщик запущен на {version} ({path}). Этот node попадет в launchd-сервис. Обнови и запусти снова, с nvm: {hint}', { min, version: process.version, path: process.execPath, hint }))
  }
  const loginNode = loginNodeVersion()
  if (!loginNode) {
    warnings.push(t('в login-zsh (/bin/zsh -lic) нет node. Агенты и скрипты, которых запускает сервис, берут node оттуда. Нужен Node {min} или новее, с nvm: {hint}', { min, hint }))
  } else if (nodeTooOld(loginNode)) {
    warnings.push(t('в login-zsh (/bin/zsh -lic) node {version}, а нужен {min} или новее. Агенты и скрипты, которых запускает сервис, берут node оттуда. С nvm: {hint}', { version: `v${loginNode.join('.')}`, min, hint }))
  }
  const agtermctl = ['/opt/homebrew/bin/agtermctl', '/usr/local/bin/agtermctl', '/Applications/agterm.app/Contents/MacOS/agtermctl'].find((p) => existsSync(p)) || loginWhich('agtermctl')
  if (!agtermctl) errors.push(t('не найден agtermctl. agterm - терминал для macOS, в его вкладках работают агенты, без него сервис не запускает сессии. Поставь: brew install --cask umputun/apps/agterm (Apple Silicon, macOS 14+), или скачай .dmg с https://github.com/umputun/agterm/releases и в agterm выбери Help > Install Command Line Tool. Подробности: https://github.com/umputun/agterm'))
  if (!loginWhich('claude')) errors.push(t('не найден claude в PATH login-zsh (/bin/zsh -lic). Поставь Claude Code: {url}', { url: CLAUDE_SETUP_URL }))
  if (!loginWhich('git')) errors.push(t('не найден git: xcode-select --install'))
  if (!hasAgtermPlugin()) warnings.push(t('нет плагина agterm в Claude Code, он нужен /ag-test: claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm'))
  for (const issue of claudeInChromeIssues()) warnings.push(t('{issue}. Claude in Chrome нужен /ag-test и проверкам в браузере', { issue }))
  if (!loginWhich('jq')) warnings.push(t('нет jq, без него не работают /ag-review и /ag-test: brew install jq'))
  if (!loginWhich('codex')) warnings.push(t('нет codex: запуск codex-сессий и /ag-review --codex работать не будут. https://github.com/openai/codex'))
  if (!loginWhich('python3')) warnings.push(t('нет python3, офлайн-режим /vote-page и /status-page не заработает: xcode-select --install'))
  for (const w of warnings) console.log(t('внимание: {msg}', { msg: w }))
  if (!errors.length) return
  for (const e of errors) console.error(t('ошибка: {msg}', { msg: e }))
  if (!FORCE) fail(t('окружение не готово, поправь и запусти снова (или --force, чтобы ставить все равно)'))
}

async function install() {
  preflight()
  if (!NO_LAUNCHD && !existsSync(MAIN_JS)) {
    fail(t('нет {file}. Сначала собери проект: npm run build', { file: MAIN_JS }))
  }
  readSettings()

  mkdirPrivate(AGC_HOME)
  mkdir(join(AGC_HOME, 'logs'))
  mkdirPrivate(join(AGC_HOME, 'backup'))
  mkdir(join(AGC_HOME, 'overrides'))
  mkdir(join(AGC_HOME, 'bin'))
  saveConfig(true)

  chmodExec(join(REPO, 'bin', 'agc'))
  chmodExec(HOOK_SH)
  for (const n of listRepo('skills', (p) => isDir(p))) {
    const scripts = join(REPO, 'skills', n, 'scripts')
    if (isDir(scripts)) for (const f of readdirSync(scripts)) if (/\.(sh|py)$/.test(f)) chmodExec(join(scripts, f))
  }

  ensureLink(join(REPO, 'bin', 'agc'), AGC_BIN, 'bin/agc')

  linkSkills()
  linkRules()
  updateCodexInstructions(STYLE)
  printRuleSets()

  const state = readSettings()
  const changed = patchHooks(state.data)
  const statusChanged = configureStatusLine(state.data, AGC_BIN)
  if (changed || statusChanged || !state.exists) writeSettings(state, state.data, t('хуки и statusLine добавлены/обновлены'))
  else log(t('ок хуки в settings.json'))

  const plist = renderPlist()
  mkdir(dirname(PLIST))
  if (!DRY) writeFileSync(PLIST, plist)
  log(`plist ${PLIST}`)

  if (NO_LAUNCHD) {
    log(t('launchd пропущен (--no-launchd)'))
  } else if (!DRY) {
    const domain = `gui/${uid()}`
    launchctl(['bootout', `${domain}/${LABEL}`])
    for (let i = 0; i < 40 && launchctl(['print', `${domain}/${LABEL}`]).status === 0; i++) await sleep(250)
    let r = launchctl(['bootstrap', domain, PLIST])
    for (let i = 0; i < 5 && r.status !== 0; i++) {
      await sleep(1000)
      r = launchctl(['bootstrap', domain, PLIST])
    }
    if (r.status !== 0) fail(`launchctl bootstrap: ${(r.stderr || r.stdout || '').trim()}`)
    log(t('launchd: сервис {label} загружен', { label: LABEL }))
  } else {
    log('launchctl bootout + bootstrap')
  }

  if (!NO_LAUNCHD && !DRY) {
    console.log('\n' + t('Жду 3с и проверяю health...'))
    await sleep(3000)
    const res = spawnSync(process.execPath, [join(REPO, 'bin', 'agc'), 'health'], {
      encoding: 'utf8',
      env: { ...process.env, AGC_HOME },
    })
    const out = (res.stdout || res.stderr || '').trim()
    console.log(res.status === 0 ? t('health ок: {out}', { out }) : t('health не ответил ({status}): {out}\nЛоги: {logs}', { status: res.status, out, logs: join(AGC_HOME, 'logs') }))
    if (CONFIG_FILE && res.status === 0) {
      console.log(t('Если выполняли git pull, сверьте изменения по AGENTS.md. Предложите настройку только для новых функций, которым она нужна.'))
    }
  }

  console.log('\n' + (DRY ? t('Пробный запуск (--dry-run): ничего не изменено. Выше то, что сделает установка.') : t('Готово.')))
  console.log(t('  репо:   {path}', { path: REPO }))
  console.log(t('  данные: {path}', { path: AGC_HOME }))
  console.log(`  UI:     http://127.0.0.1:${PORT}`)
  if (existsSync(BACKUP_DIR)) console.log(t('  бэкап:  {path}', { path: BACKUP_DIR }))
}

/** After a language switch: only the language, the skills, the rules and the Codex rule block. */
function linksOnly() {
  saveConfig(false)
  linkSkills()
  linkRules()
  updateCodexInstructions(STYLE)
  printRuleSets()
}

async function uninstall() {
  unlinkSkills()
  dropRuleLinks()
  removeOurs(AGC_BIN, 'bin/agc')
  updateCodexInstructions(false)

  const state = readSettings()
  if (state.exists) {
    const changed = stripHooks(state.data)
    const statusChanged = configureStatusLine(state.data, AGC_BIN, true)
    if (changed || statusChanged) writeSettings(state, state.data, t('хуки и интеграция statusLine agents-control удалены'))
    else log(t('хуков agents-control в settings.json нет'))
  }

  if (!NO_LAUNCHD) {
    if (!DRY) launchctl(['bootout', `gui/${uid()}/${LABEL}`])
    log(`launchd: bootout ${LABEL}`)
  }
  if (existsSync(PLIST)) {
    if (!DRY) rmSync(PLIST)
    log(t('удален {path}', { path: PLIST }))
  }
  if (existsSync(TUNNEL_PLIST)) {
    if (!DRY) {
      launchctl(['bootout', `gui/${uid()}/${LABEL}.tunnel`])
      rmSync(TUNNEL_PLIST)
    }
    log(t('туннель остановлен, удален {path}. Сайт на сервере остался: до удаления его убирает agc remote remove', { path: TUNNEL_PLIST }))
  }

  console.log('\n' + (DRY ? t('Пробный запуск (--dry-run): ничего не изменено. Выше то, что уберет удаление.') : t('Удалено. БД, config.json и бэкапы не тронуты.')))
  console.log(t('  данные: {path}', { path: AGC_HOME }))
  printBackups()
}

try {
  if (UNINSTALL) await uninstall()
  else if (LINKS_ONLY) linksOnly()
  else await install()
} catch (e) {
  fail(e && e.message ? e.message : String(e))
}
