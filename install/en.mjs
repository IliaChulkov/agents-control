/** Russian text of the installer -> English. */
export const EN = {
  '--lang ждет ru или en, получено: {value}': '--lang needs ru or en, got: {value}',
  'неизвестный флаг {flag}': 'unknown flag {flag}',
  '  --lang ru|en   язык скиллов, правил и сообщений; пишется в config.json': '  --lang ru|en   language of skills, rules and messages; saved to config.json',
  '  --links-only   только язык, скиллы, правила и блок правил Codex: без проверок, хуков и launchd':
    '  --links-only   only the language, skills, rules and the Codex rule block: no checks, hooks or launchd',
  '  --uninstall    убрать свои ссылки, хуки и launchd-сервис': '  --uninstall    remove our links, hooks and the launchd service',
  '  --dry-run      показать, что будет сделано, и ничего не менять': '  --dry-run      show what would be done and change nothing',
  '  --no-launchd   не трогать launchctl': '  --no-launchd   do not touch launchctl',
  '  --force        ставить, даже если обязательного чего то нет': '  --force        install even if something required is missing',
  '--links-only и --uninstall вместе не работают': '--links-only and --uninstall do not work together',
  '--with-style-rules и --no-style-rules вместе не работают': '--with-style-rules and --no-style-rules do not work together',
  '  --with-style-rules  поставить и правила стиля: как писать пользователю, скриншоты до и после правок UI, бэклог, AskUserQuestion, /vote-page, блок правил Codex; пишется в config.json':
    '  --with-style-rules  also install the style rules: how to write to the user, before and after screenshots of UI changes, the backlog, AskUserQuestion, /vote-page, the Codex rule block; saved to config.json',
  '  --no-style-rules    убрать правила стиля и блок правил Codex, оставить только то, что нужно доске; пишется в config.json':
    '  --no-style-rules    remove the style rules and the Codex rule block, keep only what the board needs; saved to config.json',
  'Правила: обязательные (нужны доске) и правила стиля. Убрать правила стиля: node install/install.mjs --no-style-rules':
    'Rules: the required set (the board needs it) and the style rules. To remove the style rules: node install/install.mjs --no-style-rules',
  'Правила: только обязательные (нужны доске). Добавить правила стиля (как писать, скриншоты UI, бэклог, блок Codex): node install/install.mjs --with-style-rules':
    'Rules: the required set only (the board needs it). To add the style rules (how to write, UI screenshots, the backlog, the Codex block): node install/install.mjs --with-style-rules',
  'Пробный запуск (--dry-run): ничего не изменено. Выше то, что сделает установка.': 'Dry run (--dry-run): nothing changed. The lines above show what the install would do.',
  'Пробный запуск (--dry-run): ничего не изменено. Выше то, что уберет удаление.': 'Dry run (--dry-run): nothing changed. The lines above show what the uninstall would remove.',
  '{file} невалидный JSON ({error}), ничего не изменено': '{file} is not valid JSON ({error}), nothing changed',
  '{file} не JSON объект, ничего не изменено': '{file} is not a JSON object, nothing changed',
  'создан {path}': 'created {path}',
  'ок {path}': 'ok {path}',
  'Язык: {lang}. Сменить: Настройки → Общие → Язык, agc lang ru|en или node install/install.mjs --lang ru|en':
    'Language: {lang}. To change it: Settings → General → Language, agc lang ru|en or node install/install.mjs --lang ru|en',
  'внимание: в окружении AGC_LANG={env}, сервис и agc берут язык оттуда, а не из config.json':
    'warning: AGC_LANG={env} is set in the environment, the service and agc take the language from it, not from config.json',
  'ошибка: {msg}': 'error: {msg}',
  'заменен симлинк {dest} -> {target}': 'replaced symlink {dest} -> {target}',
  'перенесено {from} -> {to}': 'moved {from} -> {to}',
  'симлинк {dest} -> {src}': 'symlink {dest} -> {src}',
  'удален {path}': 'removed {path}',
  'скилл {dest} из {ru}': 'skill {dest} from {ru}',
  'нет папки правил {dir}': 'no rules folder {dir}',
  '{file}: поле hooks не объект, ничего не изменено': '{file}: the hooks field is not an object, nothing changed',
  '{file}: hooks.{event} не массив, ничего не изменено': '{file}: hooks.{event} is not an array, nothing changed',
  'settings.json без изменений': 'settings.json unchanged',
  'бэкап {file} -> {dest}': 'backup {file} -> {dest}',
  'внимание: {override} имеет приоритет над {file}': 'warning: {override} takes priority over {file}',
  '{file}: правила Codex добавлены/обновлены': '{file}: Codex rules added/updated',
  '{file}: правила Codex удалены': '{file}: Codex rules removed',
  'в шаблоне plist неизвестная переменная {name}': 'unknown variable {name} in the plist template',
  'Бэкапы заменённых скиллов и правил (можно вернуть руками):': 'Backups of replaced skills and rules (you can restore them by hand):',
  'нет Google Chrome, а без него не будет Claude in Chrome: https://www.google.com/chrome':
    'Google Chrome is missing, and Claude in Chrome does not work without it: https://www.google.com/chrome',
  'Claude Code не подключен к Chrome: запусти claude и выполни /chrome': 'Claude Code is not connected to Chrome: start claude and run /chrome',
  'в Chrome нет расширения Claude in Chrome: поставь его https://claude.ai/chrome и войди в тот же аккаунт':
    'Chrome has no Claude in Chrome extension: install it from https://claude.ai/chrome and sign in to the same account',
  'Claude in Chrome не включен по умолчанию: в claude выполни /chrome и включи "Enabled by default"':
    'Claude in Chrome is not enabled by default: run /chrome in claude and turn on "Enabled by default"',
  'не прочитал ~/.claude.json: проверь в claude через /chrome, что Claude in Chrome включен по умолчанию':
    'could not read ~/.claude.json: check with /chrome in claude that Claude in Chrome is enabled by default',
  'нужен macOS: сервис работает через launchd, osascript и open': 'macOS is required: the service works through launchd, osascript and open',
  'не найден agtermctl. agterm - терминал для macOS, в его вкладках работают агенты, без него сервис не запускает сессии. Поставь: brew install --cask umputun/apps/agterm (Apple Silicon, macOS 14+), или скачай .dmg с https://github.com/umputun/agterm/releases и в agterm выбери Help > Install Command Line Tool. Подробности: https://github.com/umputun/agterm':
    'agtermctl not found. agterm is a macOS terminal, the agents work in its tabs, and without it the service cannot start sessions. Install it: brew install --cask umputun/apps/agterm (Apple Silicon, macOS 14+), or download the .dmg from https://github.com/umputun/agterm/releases and choose Help > Install Command Line Tool in agterm. Details: https://github.com/umputun/agterm',
  'не найден claude в PATH login-zsh (/bin/zsh -lic). Поставь Claude Code: {url}': 'claude not found in the PATH of login zsh (/bin/zsh -lic). Install Claude Code: {url}',
  'нужен Node {min} или новее, установщик запущен на {version} ({path}). Этот node попадет в launchd-сервис. Обнови и запусти снова, с nvm: {hint}':
    'Node {min} or newer is required, the installer runs on {version} ({path}). This node goes into the launchd service. Update it and run again, with nvm: {hint}',
  'в login-zsh (/bin/zsh -lic) нет node. Агенты и скрипты, которых запускает сервис, берут node оттуда. Нужен Node {min} или новее, с nvm: {hint}':
    'login zsh (/bin/zsh -lic) has no node. Agents and scripts started by the service take node from there. Node {min} or newer is required, with nvm: {hint}',
  'в login-zsh (/bin/zsh -lic) node {version}, а нужен {min} или новее. Агенты и скрипты, которых запускает сервис, берут node оттуда. С nvm: {hint}':
    'login zsh (/bin/zsh -lic) has node {version}, but {min} or newer is required. Agents and scripts started by the service take node from there. With nvm: {hint}',
  'не найден git: xcode-select --install': 'git not found: xcode-select --install',
  'нет плагина agterm в Claude Code, он нужен /ag-test: claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm':
    'the agterm plugin is missing in Claude Code, /ag-test needs it: claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm',
  '{issue}. Claude in Chrome нужен /ag-test и проверкам в браузере': '{issue}. /ag-test and browser checks need Claude in Chrome',
  'нет jq, без него не работают /ag-review и /ag-test: brew install jq': 'jq is missing, /ag-review and /ag-test do not work without it: brew install jq',
  'нет codex: запуск codex-сессий и /ag-review --codex работать не будут. https://github.com/openai/codex':
    'codex is missing: codex sessions and /ag-review --codex will not work. https://github.com/openai/codex',
  'нет python3, офлайн-режим /vote-page и /status-page не заработает: xcode-select --install':
    'python3 is missing, the offline mode of /vote-page and /status-page will not work: xcode-select --install',
  'внимание: {msg}': 'warning: {msg}',
  'окружение не готово, поправь и запусти снова (или --force, чтобы ставить все равно)':
    'the environment is not ready, fix it and run again (or use --force to install anyway)',
  'нет {file}. Сначала собери проект: npm run build': '{file} is missing. Build the project first: npm run build',
  'хуки и statusLine добавлены/обновлены': 'hooks and statusLine added/updated',
  'ок хуки в settings.json': 'ok hooks in settings.json',
  'launchd пропущен (--no-launchd)': 'launchd skipped (--no-launchd)',
  'launchd: сервис {label} загружен': 'launchd: service {label} loaded',
  'Жду 3с и проверяю health...': 'Waiting 3s, then checking health...',
  'health ок: {out}': 'health ok: {out}',
  'Если выполняли git pull, сверьте изменения по AGENTS.md. Предложите настройку только для новых функций, которым она нужна.':
    'If you ran git pull, review the changes as described in AGENTS.md. Offer setup only for new features that need it.',
  'health не ответил ({status}): {out}\nЛоги: {logs}': 'health did not answer ({status}): {out}\nLogs: {logs}',
  'Готово.': 'Done.',
  '  репо:   {path}': '  repo:   {path}',
  '  данные: {path}': '  data:   {path}',
  '  бэкап:  {path}': '  backup: {path}',
  'хуки и интеграция statusLine agents-control удалены': 'agents-control hooks and statusLine integration removed',
  'хуков agents-control в settings.json нет': 'no agents-control hooks in settings.json',
  'туннель остановлен, удален {path}. Сайт на сервере остался: до удаления его убирает agc remote remove':
    'tunnel stopped, removed {path}. The site on the server stays: agc remote remove deletes it, run it before the uninstall',
  'Удалено. БД, config.json и бэкапы не тронуты.': 'Removed. The database, config.json and backups are untouched.',
}
