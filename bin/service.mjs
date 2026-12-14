import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { agcHome, parseArgs } from './cli.mjs'
import { getLang, t } from './i18n.mjs'

const LABEL = 'com.agents-control'
const EXIT_OFFLINE = 10

export const SERVICE_HELP = 'agc service start|stop|restart|status [--open]'

function repoRoot() {
  return resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), '..')
}

/** Runs the script of the /agents-start or /agents-stop skill, so the CLI and the skills do the same thing. */
function runScript(rel, env = {}) {
  const script = join(repoRoot(), 'skills', rel)
  if (!existsSync(script)) throw new Error(t('нет файла {path}', { path: script }))
  const r = spawnSync('/bin/bash', [script], { stdio: 'inherit', env: { ...process.env, AGC_HOME: agcHome(), AGC_LANG: getLang(), ...env } })
  if (r.error) throw new Error(`${script}: ${r.error.message}`)
  return r.status ?? 1
}

function launchdState() {
  const plist = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
  if (!existsSync(plist)) return t('не установлен (нет {plist})', { plist })
  const r = spawnSync('launchctl', ['print', `gui/${process.getuid()}/${LABEL}`], { encoding: 'utf8' })
  if (r.error || r.status !== 0) return t('не загружен')
  const state = (r.stdout.match(/^\s*state = (\S+)/m) || [])[1] || 'loaded'
  const pid = (r.stdout.match(/^\s*pid = (\d+)/m) || [])[1]
  return pid ? `${state}, pid ${pid}` : state
}

async function status(health) {
  console.log(`launchd  ${launchdState()}`)
  const answer = await health()
  console.log(answer.ok ? `health   ${answer.text}` : t('health   не отвечает ({error})', { error: answer.text }))
  return answer.ok ? 0 : EXIT_OFFLINE
}

/** `health` asks the running service: `{ ok, text }`. `status` prints it, `start` does nothing when the service already answers. */
export async function cmdService(sub, argv, health) {
  if (sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(`${SERVICE_HELP}\n\n${t('start запускает launchd-сервис и ждет health, на работающем сервисе ничего не делает. stop останавливает. restart перезапускает. status печатает состояние launchd и health, код выхода 0 - сервис отвечает, 10 - нет. start и restart с --open открывают UI.')}`)
    return 0
  }
  const { flags, positional } = parseArgs(argv, { open: 'bool' })
  if (positional.length || Object.keys(flags).some((k) => k !== 'open')) throw new Error(SERVICE_HELP)
  const open = flags.open ? {} : { AGC_NO_OPEN: '1' }
  switch (sub) {
    case 'start': {
      const answer = await health()
      if (answer.ok) {
        console.log(t('сервис уже работает: {health}', { health: answer.text }))
        return 0
      }
      return runScript('agents-start/scripts/start.sh', open)
    }
    case 'restart':
      return runScript('agents-start/scripts/start.sh', open)
    case 'stop':
      return runScript('agents-stop/scripts/stop.sh')
    case 'status':
      return status(health)
    default:
      throw new Error(SERVICE_HELP)
  }
}
