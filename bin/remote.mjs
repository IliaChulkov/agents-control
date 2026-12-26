import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { request } from 'node:http'
import { isIP } from 'node:net'
import { agcHome, parseArgs } from './cli.mjs'
import { getLang, t } from './i18n.mjs'

const LABEL = 'com.agents-control.tunnel'
const SERVICE_LABEL = 'com.agents-control'
const TUNNEL_USER = 'agc-tunnel'
const ALLOW_FILE = '/etc/caddy/agc-allow.conf'
const SITES_DIR = '/etc/caddy/agc'
const FIRST_PORT = 17788
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const HOST_RE = /^([a-z_][a-z0-9_-]*@)?[a-z0-9][a-z0-9.-]*$/i
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,23}$/i
const USER_RE = /^[a-z][a-z0-9_.-]{0,31}$/i

export const REMOTE_HELP = t(`agc remote setup --ssh <root@сервер> --domain <домен> --name <имя машины> [--color #rrggbb]
                   [--https-port 443|8443] [--port 17788] [--allow ip,ip,..] [--user agc]
  agc remote status
  agc remote allow <ip>.. | agc remote deny <ip>..
  agc remote password [--rotate]
  agc remote remove [--force]`)

export const REMOTE_NEEDS = () => t('Сервер для remote setup: Debian или Ubuntu с apt-get и systemd, вход по ssh под root.')

function dir() {
  return join(agcHome(), 'remote')
}

function configPath() {
  return join(agcHome(), 'config.json')
}

export function readConfig() {
  if (!existsSync(configPath())) return {}
  try {
    return JSON.parse(readFileSync(configPath(), 'utf8'))
  } catch (e) {
    throw new Error(t('{file} не читается ({error}). Почини файл, иначе настройки потеряются', { file: configPath(), error: e.message }))
  }
}

/** config.json can hold tokens (ntfy, YouTrack): only the user reads it. `writeFileSync` keeps the mode of an existing file, so set it again. */
export function writeConfig(cfg) {
  mkdirSync(agcHome(), { recursive: true, mode: 0o700 })
  writeFileSync(configPath(), `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 })
  chmodSync(configPath(), 0o600)
}

function localPort(cfg) {
  return Number.isInteger(cfg.port) ? cfg.port : 7788
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts })
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`)
  return r
}

function ssh(host, script) {
  const r = run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'bash -s'], { input: script })
  if (r.status !== 0) throw new Error(`ssh ${host}: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-8).join('\n')}`)
  return r.stdout
}

function pinHostKeys(host) {
  const file = join(dir(), 'known_hosts')
  rmSync(file, { force: true })
  const keys = ssh(host, 'cat /etc/ssh/ssh_host_*_key.pub 2>/dev/null || true')
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2 && /^(ssh-|ecdsa-)/.test(p[0]))
  const opts = Object.fromEntries(
    run('ssh', ['-G', `${TUNNEL_USER}@${sshHost(host)}`])
      .stdout.split('\n')
      .map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1).trim()]),
  )
  const alias = opts.hostkeyalias && opts.hostkeyalias !== 'none' ? opts.hostkeyalias : null
  const name = alias ?? (opts.port && opts.port !== '22' ? `[${opts.hostname}]:${opts.port}` : opts.hostname)
  if (!keys.length || !name) return
  writeFileSync(file, keys.map(([type, key]) => `${name} ${type} ${key}`).join('\n') + '\n', { mode: 0o600 })
}

function sshHost(host) {
  return host.includes('@') ? host.split('@')[1] : host
}

export function ips(list) {
  const out = list
    .flatMap((s) => s.split(','))
    .map((s) => s.trim())
    .filter(Boolean)
  for (const ip of out) {
    const [addr, prefix, extra] = ip.split('/')
    const v = isIP(addr)
    const max = v === 4 ? 32 : 128
    if (!v || extra !== undefined || (prefix !== undefined && !(/^\d{1,3}$/.test(prefix) && Number(prefix) <= max))) throw new Error(t('не похоже на IP: {ip}', { ip }))
  }
  return out
}

function remoteOf(cfg) {
  const r = cfg.remote
  if (!r || !r.ssh || !r.domain) throw new Error(t('remote не настроен: agc remote setup ..'))
  if (!HOST_RE.test(r.ssh) || !DOMAIN_RE.test(r.domain)) throw new Error(t('в config.json кривой remote.ssh или remote.domain: agc remote setup ..'))
  return r
}

export function allowScript(add, drop) {
  return `[ -s ${ALLOW_FILE} ] || echo 'remote_ip 127.0.0.1/32 ::1' > ${ALLOW_FILE}
for ip in ${add.join(' ')}; do awk -v ip="$ip" 'NR == 1 { for (i = 2; i <= NF; i++) if ($i == ip) found = 1 } END { exit !found }' ${ALLOW_FILE} || sed -i "1 s|$| $ip|" ${ALLOW_FILE}; done
for ip in ${drop.join(' ')}; do awk -v ip="$ip" 'NR == 1 { out = $1; for (i = 2; i <= NF; i++) if ($i != ip) out = out " " $i; print out; next } { print }' ${ALLOW_FILE} > ${ALLOW_FILE}.new && mv ${ALLOW_FILE}.new ${ALLOW_FILE}; done
`
}

const VALIDATE = 'caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile'

/** Prints what the setup script needs and the server lacks, one word per line. Nothing is changed on the server. */
export const SERVER_CHECK = `[ "$(id -u)" = 0 ] || echo root
command -v systemctl >/dev/null 2>&1 || echo systemctl
command -v caddy >/dev/null 2>&1 || command -v apt-get >/dev/null 2>&1 || echo apt-get
echo checked
`

/** Turns the output of SERVER_CHECK into the list of missing things. Throws when the check itself did not finish. */
export function serverMissing(out) {
  const words = String(out).split('\n').map((l) => l.trim()).filter(Boolean)
  if (words.at(-1) !== 'checked') throw new Error(`${t('сервер не подтвердил настройку:')}\n${out}`)
  return words.slice(0, -1).filter((w) => ['root', 'systemctl', 'apt-get'].includes(w))
}

function checkServer(host) {
  const missing = serverMissing(ssh(host, SERVER_CHECK))
  if (!missing.length) return
  const names = missing.map((w) => (w === 'root' ? t('вход по ssh под root') : w)).join(', ')
  throw new Error(t('сервер {host} не подходит, на нем ничего не изменено. Нужен Debian или Ubuntu с apt-get и systemd и вход по ssh под root. Не хватает: {missing}', { host, missing: names }))
}

function ensureKey() {
  mkdirSync(dir(), { recursive: true, mode: 0o700 })
  const key = join(dir(), 'tunnel_ed25519')
  if (!existsSync(key)) {
    const r = run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'agents-control-tunnel', '-f', key])
    if (r.status !== 0) throw new Error(`ssh-keygen: ${r.stderr.trim()}`)
  }
  return { key, pub: readFileSync(`${key}.pub`, 'utf8').trim().split(' ').slice(0, 2).join(' ') }
}

function passwordFile() {
  return join(dir(), 'password')
}

function ensurePassword(rotate = false) {
  mkdirSync(dir(), { recursive: true, mode: 0o700 })
  const file = passwordFile()
  if (rotate || !existsSync(file)) writeFileSync(file, `${randomBytes(18).toString('base64url')}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
  return readFileSync(file, 'utf8').trim()
}

function siteFile(domain) {
  return `${SITES_DIR}/${domain}.caddy`
}

function offlineFile(domain) {
  return `${SITES_DIR}/${domain}.offline.html`
}

function offlinePage(name) {
  return `<!doctype html>
<html lang="${getLang()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="20">
<title>${t('agents {name}: нет связи', { name })}</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 -apple-system,system-ui,sans-serif;background:#f1f3f7;color:#1f2531}
main{max-width:22rem;padding:1.5rem;text-align:center}
h1{font-size:1.25rem;margin:0 0 .5rem}
p{margin:0 0 1.25rem;color:#5b6477}
a{display:inline-block;padding:.65rem 1.25rem;border-radius:.6rem;background:#1f2531;color:#fff;text-decoration:none}
@media (prefers-color-scheme:dark){body{background:#14171d;color:#e6e9ef}p{color:#9aa6c4}a{background:#e6e9ef;color:#14171d}}
</style>
</head>
<body>
<main>
<h1>${t('Мак {name} не отвечает', { name })}</h1>
<p>${t('Он спит, выключен или сервис agents-control остановлен. Страница сама попробует еще раз через 20 секунд.')}</p>
<a href="">${t('Повторить')}</a>
</main>
</body>
</html>
`
}

function siteConfig({ domain, port, httpsPort, host }) {
  return `${domain}:${httpsPort} {
	@public {
		method GET
		path /manifest.webmanifest /icon.svg /icon-192.png /icon-512.png /icon-maskable-512.png /apple-touch-icon.png
	}
	handle @public {
		reverse_proxy 127.0.0.1:${port}
	}
	@allowed {
		import ${ALLOW_FILE}
	}
	handle @allowed {
		encode {
			zstd
			gzip
			match {
				header Content-Type text/html*
				header Content-Type text/css*
				header Content-Type text/javascript*
				header Content-Type application/json*
				header Content-Type application/manifest+json*
				header Content-Type image/svg+xml*
			}
		}
		reverse_proxy /api/speech 127.0.0.1:${port}
		reverse_proxy 127.0.0.1:${port} {
			flush_interval -1
			health_uri /icon.svg
			health_headers {
				Host ${host}
			}
			health_interval 10s
			health_timeout 5s
			health_fails 2
		}
	}
	handle {
		respond "forbidden" 403
	}
	handle_errors {
		@down expression \`{err.status_code} in [502, 503, 504]\`
		handle @down {
			root * ${SITES_DIR}
			rewrite * /${domain}.offline.html
			header Cache-Control no-store
			file_server {
				status 503
			}
		}
	}
}
`
}

function serverScript({ domain, name, port, httpsPort, pub, allow }) {
  const site = siteFile(domain)
  return `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
fresh=0
if ! command -v caddy >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg >/dev/null
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy >/dev/null
  fresh=1
fi
if [ "$fresh" = 1 ]; then printf 'import ${SITES_DIR}/*.caddy\\n' > /etc/caddy/Caddyfile; fi
grep -qF 'import ${SITES_DIR}/*.caddy' /etc/caddy/Caddyfile || printf '\\nimport ${SITES_DIR}/*.caddy\\n' >> /etc/caddy/Caddyfile
mkdir -p ${SITES_DIR}

port=${port ?? ''}
if [ -z "$port" ] && [ -f ${site} ]; then port=$(grep -oE 'reverse_proxy 127\\.0\\.0\\.1:[0-9]+' ${site} | grep -oE '[0-9]+$' | head -1 || true); fi
if [ -z "$port" ]; then
  port=${FIRST_PORT}
  while grep -qsE "reverse_proxy 127\\.0\\.0\\.1:$port( |$)" ${SITES_DIR}/*.caddy || ss -ltnH "sport = :$port" | grep -q .; do port=$((port + 1)); done
fi

https=${httpsPort ?? ''}
if [ -z "$https" ] && [ -f ${site} ]; then https=$(head -1 ${site} | grep -oE ':[0-9]+' | tr -d ':' || true); fi
if [ -z "$https" ]; then
  owner=$(ss -ltnpH 'sport = :443' | grep -oE 'users:\\(\\("[^"]+' | head -1 | cut -d'"' -f2 || true)
  if [ -z "$owner" ] || [ "$owner" = caddy ]; then https=443; else https=8443; fi
fi

backup=$(mktemp -d)
cp -a ${ALLOW_FILE} $backup/allow 2>/dev/null || true
cp -a ${site} $backup/site 2>/dev/null || true
restore() {
  if [ -f $backup/allow ]; then cp -a $backup/allow ${ALLOW_FILE}; fi
  if [ -f $backup/site ]; then cp -a $backup/site ${site}; else rm -f ${site}; fi
}
${allowScript(allow, [])}
id ${TUNNEL_USER} >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin ${TUNNEL_USER}
install -d -m 700 -o ${TUNNEL_USER} -g ${TUNNEL_USER} /home/${TUNNEL_USER}/.ssh
keys=/home/${TUNNEL_USER}/.ssh/authorized_keys
touch $keys
grep -v ' agc:${domain}$' $keys > $keys.tmp || true
echo "restrict,port-forwarding,permitlisten=\\"127.0.0.1:$port\\",permitopen=\\"127.0.0.1:1\\",command=\\"/usr/sbin/nologin\\" ${pub} agc:${domain}" >> $keys.tmp
mv $keys.tmp $keys
chown ${TUNNEL_USER}:${TUNNEL_USER} $keys
chmod 600 $keys

cat > ${offlineFile(domain)} <<'AGC_OFFLINE'
${offlinePage(name)}AGC_OFFLINE
cat > ${site} <<'AGC_SITE'
${siteConfig({ domain, port: 'AGC_PORT', httpsPort: 'AGC_HTTPS', host: 'AGC_HOST' })}AGC_SITE
host=${domain}
[ "$https" = 443 ] || host="${domain}:$https"
sed -i "s/AGC_PORT/$port/g; s/AGC_HTTPS/$https/g; s/AGC_HOST/$host/g" ${site}
chmod 644 ${site} ${offlineFile(domain)}

if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null
  ufw allow $https/tcp >/dev/null
fi
if ! ${VALIDATE} >/dev/null 2>&1; then ${VALIDATE} 2>&1 | tail -3; restore; rm -rf $backup; exit 1; fi
rm -rf $backup
systemctl enable caddy >/dev/null 2>&1
systemctl reload caddy 2>/dev/null || systemctl restart caddy
echo "port=$port"
echo "https=$https"
echo ok
`
}

function cleanupScript(domain) {
  return `set -e
rm -f ${siteFile(domain)} ${offlineFile(domain)}
sed -i '/ agc:${domain.replace(/\./g, '\\.')}$/d' /home/${TUNNEL_USER}/.ssh/authorized_keys 2>/dev/null || true
systemctl reload caddy 2>/dev/null || true
`
}

function plistPath() {
  return join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function tunnelPlist({ key, host, port, entryPort }) {
  const args = [
    '/usr/bin/ssh',
    '-N',
    '-i',
    key,
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=20',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ConnectTimeout=20',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile=${join(dir(), 'known_hosts')}`,
    '-R',
    `127.0.0.1:${port}:127.0.0.1:${entryPort}`,
    `${TUNNEL_USER}@${sshHost(host)}`,
  ]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardErrorPath</key>
  <string>${esc(join(agcHome(), 'logs', 'tunnel.err.log'))}</string>
</dict>
</plist>
`
}

function launchctl(args) {
  return run('launchctl', args)
}

function gui() {
  return `gui/${process.getuid()}`
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function reloadTunnel(plist) {
  launchctl(['bootout', `${gui()}/${LABEL}`])
  for (let i = 0; i < 40 && launchctl(['print', `${gui()}/${LABEL}`]).status === 0; i++) await sleep(250)
  if (!plist) return
  mkdirSync(join(agcHome(), 'logs'), { recursive: true })
  writeFileSync(plistPath(), plist)
  let r = launchctl(['bootstrap', gui(), plistPath()])
  for (let i = 0; i < 5 && r.status !== 0; i++) {
    await sleep(1000)
    r = launchctl(['bootstrap', gui(), plistPath()])
  }
  if (r.status !== 0) throw new Error(`launchctl bootstrap: ${(r.stderr || r.stdout).trim()}`)
}

function restartService() {
  const r = launchctl(['kickstart', '-k', `${gui()}/${SERVICE_LABEL}`])
  if (r.status !== 0) throw new Error(t('сервис не перезапущен через launchd ({error}). Запусти /agents-start', { error: (r.stderr || r.stdout).trim() }))
}

async function waitEntry(r) {
  const auth = `Basic ${Buffer.from(`${r.user || 'agc'}:${readFileSync(passwordFile(), 'utf8').trim()}`).toString('base64')}`
  let last = ''
  for (let i = 0; i < 40; i++) {
    last = await probeEntry(r.entryPort, { host: new URL(r.url).host, authorization: auth })
    if (last === 'HTTP 200') return
    await sleep(250)
  }
  throw new Error(
    t('вход 127.0.0.1:{port} не отвечает как agents-control ({state}). Порт занят другим приложением? Поменяй remote.entryPort в config.json и повтори', {
      port: r.entryPort,
      state: last,
    }),
  )
}

function publicUrl(domain, httpsPort) {
  return `https://${domain}${Number(httpsPort) === 443 ? '' : `:${httpsPort}`}`
}

function number(value, name, min) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > 65535) throw new Error(t('--{name}: порт от {min} до 65535', { name, min }))
  return n
}

async function setup(argv) {
  const { flags } = parseArgs(argv)
  const cfg = readConfig()
  const prev = cfg.remote || {}
  const host = flags.ssh || prev.ssh
  const domain = String(flags.domain || prev.domain || '').toLowerCase()
  const name = flags.name || prev.name
  const color = flags.color || prev.color || null
  const user = flags.user || prev.user || 'agc'
  const sameSite = prev.domain === domain && prev.ssh === host
  const port = number(flags.port, 'port', 1024) ?? (sameSite ? number(prev.port, 'port', 1024) : null)
  const httpsPort = number(flags['https-port'], 'https-port', 1) ?? (sameSite ? number(prev.httpsPort, 'https-port', 1) : null)
  const local = localPort(cfg)
  const entryPort = number(prev.entryPort, 'entryPort', 1024) ?? local + 1
  if (!host || !HOST_RE.test(host)) throw new Error(t('нужен --ssh root@сервер'))
  if (!DOMAIN_RE.test(domain)) throw new Error(t('нужен --domain, например agents-mbp.example.com'))
  if (!name || !NAME_RE.test(name)) throw new Error(t('нужен --name: латиница, цифры, дефис, до 24 символов'))
  if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(t('--color в формате #rrggbb'))
  if (!USER_RE.test(user)) throw new Error(t('--user: латиница, цифры, дефис'))
  const allow = ips(flags.allow ? [flags.allow] : [])
  checkServer(host)
  const { key, pub } = ensureKey()
  ensurePassword()
  console.log(t('сервер {host}: Caddy, пользователь {user}, сайт {domain}', { host, user: TUNNEL_USER, domain }))
  const out = ssh(host, serverScript({ domain, name, port, httpsPort, pub, allow }))
  const got = Object.fromEntries(
    out
      .trim()
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => l.split('=')),
  )
  if (!out.trim().endsWith('ok') || !got.port || !got.https) throw new Error(`${t('сервер не подтвердил настройку:')}\n${out}`)
  if (prev.domain && prev.ssh && !sameSite) {
    try {
      ssh(prev.ssh, cleanupScript(prev.domain))
      console.log(t('старый сайт {domain} убран с {host}', { domain: prev.domain, host: prev.ssh }))
    } catch (e) {
      console.log(t('старый сайт {domain} не убран: {error}', { domain: prev.domain, error: e.message }))
    }
  }
  cfg.remote = { url: publicUrl(domain, got.https), name, ...(color ? { color } : {}), user, entryPort, ssh: host, domain, port: Number(got.port), httpsPort: Number(got.https) }
  writeConfig(cfg)
  restartService()
  await waitEntry(cfg.remote)
  pinHostKeys(host)
  await reloadTunnel(tunnelPlist({ key, host, port: got.port, entryPort }))
  console.log(t('готово: {url}', { url: cfg.remote.url }))
  console.log(t('логин {user}, пароль: agc remote password (копирует в буфер)', { user }))
  console.log(t('DNS: A-запись {domain} -> {host}. Сертификат Caddy выпустит сам, когда запись появится', { domain, host: sshHost(host) }))
  return 0
}

function editAllow(argv, add) {
  const r = remoteOf(readConfig())
  const list = ips(argv)
  if (!list.length) throw new Error(add ? 'agc remote allow <ip>..' : 'agc remote deny <ip>..')
  const out = ssh(
    r.ssh,
    `set -e
cp -a ${ALLOW_FILE} ${ALLOW_FILE}.bak 2>/dev/null || true
${allowScript(add ? list : [], add ? [] : list)}if ! ${VALIDATE} >/dev/null 2>&1; then [ -f ${ALLOW_FILE}.bak ] && mv ${ALLOW_FILE}.bak ${ALLOW_FILE}; echo '${t('caddy не принял список, вернул как было')}' >&2; exit 1; fi
rm -f ${ALLOW_FILE}.bak
systemctl reload caddy
cat ${ALLOW_FILE}
`,
  )
  console.log(out.trim())
  return 0
}

async function probe(url, headers) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000), redirect: 'manual' })
    return `HTTP ${res.status}`
  } catch (e) {
    return t('не отвечает: {error}', { error: e.cause?.code || e.message })
  }
}

function probeEntry(port, headers) {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path: '/api/health', headers, timeout: 5000 }, (res) => {
      res.resume()
      resolve(`HTTP ${res.statusCode}`)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (e) => resolve(t('не отвечает: {error}', { error: e.code || e.message })))
    req.end()
  })
}

async function probeStream(url, auth) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 6000)
  const started = Date.now()
  try {
    const res = await fetch(url, { headers: { authorization: auth, accept: 'text/event-stream' }, signal: ctrl.signal })
    if (res.status !== 200) return `HTTP ${res.status}`
    const reader = res.body.getReader()
    const { value } = await reader.read()
    ctrl.abort()
    return value && new TextDecoder().decode(value).includes('data:') ? t('события идут, первое через {ms} мс', { ms: Date.now() - started }) : t('пустой ответ')
  } catch (e) {
    return ctrl.signal.aborted ? t('за 6 с ни одного события: прокси буферизует поток') : t('ошибка: {error}', { error: e.cause?.code || e.message })
  } finally {
    clearTimeout(timer)
  }
}

async function status() {
  const cfg = readConfig()
  const r = cfg.remote
  if (!r || !r.domain) {
    console.log(t('remote не настроен'))
    return 0
  }
  const lc = launchctl(['print', `${gui()}/${LABEL}`])
  const state = lc.status === 0 ? (lc.stdout.match(/state = (\S+)/) || [])[1] || 'loaded' : t('не загружен')
  console.log(`url      ${r.url}`)
  console.log(t('машина   {name}', { name: r.name }))
  console.log(t('туннель  {state} ({route})', { state, route: `${TUNNEL_USER}@${sshHost(r.ssh)}:${r.port} -> 127.0.0.1:${r.entryPort}` }))
  if (!existsSync(passwordFile())) {
    console.log(t('пароля нет: agc remote setup'))
    return 0
  }
  const auth = `Basic ${Buffer.from(`${r.user || 'agc'}:${readFileSync(passwordFile(), 'utf8').trim()}`).toString('base64')}`
  const entry = await probeEntry(r.entryPort, { host: new URL(r.url).host, authorization: auth })
  console.log(entry === 'HTTP 200' ? t('вход     {state}', { state: entry }) : t('вход     {state} (сервис не слушает вход для туннеля, перезапусти /agents-start)', { state: entry }))
  const outside = await probe(`${r.url}/api/health`, { authorization: auth })
  console.log(outside === 'HTTP 403' ? t('снаружи  {state} (IP этого мака не в allowlist, это нормально)', { state: outside }) : t('снаружи  {state}', { state: outside }))
  if (outside === 'HTTP 200') console.log(t('поток    {state}', { state: await probeStream(`${r.url}/api/stream`, auth) }))
  return 0
}

function password(argv) {
  const { flags } = parseArgs(argv, { rotate: 'bool' })
  if (!flags.rotate && !existsSync(passwordFile())) throw new Error(t('пароля нет: сначала agc remote setup'))
  const value = ensurePassword(flags.rotate === true)
  if (flags.rotate) restartService()
  const r = run('pbcopy', [], { input: value })
  if (r.status !== 0) throw new Error(t('pbcopy не сработал'))
  const user = readConfig().remote?.user || 'agc'
  console.log(flags.rotate ? t('новый пароль создан, все устройства разлогинены. пароль в буфере обмена, логин {user}', { user }) : t('пароль в буфере обмена, логин {user}', { user }))
  return 0
}

async function remove(argv) {
  const { flags } = parseArgs(argv, { force: 'bool' })
  const cfg = readConfig()
  const r = remoteOf(cfg)
  try {
    ssh(r.ssh, cleanupScript(r.domain))
  } catch (e) {
    if (!flags.force) throw new Error(
        t('сервер не почищен, ничего не удалено: {error}\nПовтори, когда сервер доступен, или agc remote remove --force, чтобы убрать только локальную часть', {
          error: e.message,
        }),
      )
    console.log(t('сервер не почищен: {error}', { error: e.message }))
  }
  await reloadTunnel(null)
  rmSync(plistPath(), { force: true })
  rmSync(passwordFile(), { force: true })
  rmSync(join(dir(), 'known_hosts'), { force: true })
  delete cfg.remote
  writeConfig(cfg)
  restartService()
  console.log(t('remote {domain} удален: сайт и ключ на сервере, туннель, пароль', { domain: r.domain }))
  console.log(
    t('на сервере остались Caddy, пользователь {user}, {file} и правила ufw: они общие для всех машин. Ключ {key} остался для повторной настройки', {
      user: TUNNEL_USER,
      file: ALLOW_FILE,
      key: join(dir(), 'tunnel_ed25519'),
    }),
  )
  return 0
}

export async function cmdRemote(sub, argv) {
  switch (sub) {
    case 'setup':
      return setup(argv)
    case 'status':
      return status()
    case 'allow':
      return editAllow(argv, true)
    case 'deny':
      return editAllow(argv, false)
    case 'password':
      return password(argv)
    case 'remove':
      return remove(argv)
    default:
      throw new Error(`${REMOTE_HELP}\n\n${REMOTE_NEEDS()}`)
  }
}
