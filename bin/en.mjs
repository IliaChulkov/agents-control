/** Russian text of the CLI and the installer -> English. */
export const EN = {
  // bin/agc: help
  [`agc - CLI agents-control

Использование:
  agc health
  agc open [path]
  agc vote create <file.vote.json> [--open]
  agc vote update <id> <file.vote.json>
  agc vote delete <id>
  agc vote wait <id> [--timeout 1800]
  agc vote get <id>
  agc vote list
  agc vote tasks <id> [--decision approve]
  agc card [--title ..] [--issue PROJ-123|none] [--summary ..] [--emoji ..] [--stage planning|working|testing|review|done|auto]
  agc tasks push <status.json>
  agc task set <extId> [--title ..] [--state ..] [--branch ..] [--browser true|false|n/a|<text>]
               [--browser-note ..] [--ag-review ..] [--review-note ..] [--agent ..] [--note ..]
  agc launch [--cwd <папка>] [--prompt <текст> | --prompt-file <file|->] [--name ..] [--agent claude|codex|kilo]
             [--model ..] [--effort ..] [--no-wait]
  agc backlog add --title .. [--prompt <текст> | --prompt-file <file|->] [--cwd <папка> | --project <имя>]
  agc backlog projects
  agc backlog list
  agc shot add <file.png> --before|--after [--label <экран>] [--task <S1>] [--card <id>]
  agc artifact add <file|url> [--title ..]
  agc sessions
  agc mailbox [--all | set "<task>"]
  agc statusline [--pipe]
  agc child-register
  agc ask-parent "<вопрос>" [--option "<вариант>"]...
  agc child reply <S1> "<ответ>"
  agc child escalate <S1> [--note "<почему>"]
  agc review reply <номер|qN> "<текст>" [--round <n>]
  agc img mark <shot.png> [--rect x,y,w,h[:подпись]]... [--arrow x1,y1,x2,y2[:подпись]]... [--text x,y:текст]...
               [--crop x,y,w,h] [--frame ШxВ] [--color #e5252a] [-o out.svg]
  agc img size <file>
  {remote}
  agc push test
  agc lang [ru|en]
  agc service start|stop|restart|status [--open]
  agc --help

card без флагов печатает текущую карточку, с флагами меняет название, саммари или стадию (auto возвращает автостадию).
--issue привязывает карточку к задаче YouTrack: она появится на доске YouTrack, номер встанет в начало названия. --issue none отвязывает.
vote update меняет пункты еще не отвеченного голосования на месте: id и ссылка те же, открытая страница обновится сама. vote delete удаляет голосование.
vote tasks превращает пункты ответа в подзадачи карточки (по умолчанию группа approve).
tasks push и task set пишут подзадачи в карточку текущей сессии (у дочернего агента - в карточку родителя).
img mark рисует рамки, стрелки и подписи поверх скриншота и пишет svg с картинкой внутри, печатает путь и ![](путь) для ответа или голосования. Координаты в пикселях картинки (img size), а с --frame - в системе координат скриншота ШxВ, например от Claude in Chrome. Работает без сервиса.
launch запускает новую сессию в отдельной вкладке agterm, как форма "Новая сессия": на доске появится отдельная карточка, не дочерняя. Папка по умолчанию текущая, агент, модель и effort из настроек формы. Задача до 12000 символов, длинную положи в файл и дай агенту путь к нему. Ждет карточку до 45 с и печатает ссылку, --no-wait не ждет.
backlog add откладывает задачу без запуска. Для другого проекта укажи --cwd с папкой запуска или --project с именем папки, репозитория origin или колонки с папкой. Без них используется репо текущей сессии. backlog projects показывает имена и папки, backlog list печатает открытые задачи.
shot add прикрепляет скриншот к карточке для блока "До / после": --before до правки UI, --after после, с одинаковым --label для одного экрана. Файл копируется, временную папку можно чистить. У дочернего агента подзадача определяется автоматически. Если подходят несколько карточек, укажи --card <id>.
artifact add показывает файл или ссылку в карточке, в списке "Артефакты". Документы (md, html, pdf, pptx, docx, xlsx, csv), которые агент пишет инструментом Write, и страницы Artifact попадают туда сами. Команда нужна для файла, который сделал скрипт, и для внешней ссылки. Файл не копируется.
remote setup открывает этот мак с телефона: на сервере ставит Caddy с HTTPS и allowlist по IP, на маке поднимает launchd-туннель ssh -R на отдельный вход сервиса, где нужен пароль. У каждой машины свой домен и своя PWA. Сервер: Debian или Ubuntu с apt-get и systemd, вход по ssh под root.
push test шлет пробный пуш в ntfy, тап по нему открывает входящие.
lang без аргумента печатает язык (ru или en). С аргументом переключает язык интерфейса, CLI, скиллов и правил. Работает и без сервиса.
service управляет сервисом без Claude: start запускает launchd-сервис и ждет health, stop останавливает, restart перезапускает, status печатает состояние launchd и health (код 0 - отвечает, 10 - нет). start и restart с --open открывают UI.
ask-parent из подзадачи: вопрос печатается во вкладку родителя, после команды закончи ход и жди ответ новым сообщением. Родитель отвечает child reply или отдает вопрос пользователю child escalate. Без ответа 15 минут вопрос сам уходит пользователю.
review reply отвечает в тред замечания из диффа: номер - номер замечания в последнем раунде ревью ("1.", "2." в сообщении), --round - раунд постарше. qN - номер вопроса к куску, его пишет сообщение с вопросом. Ответ виден пользователю в диффе под замечанием. Карточка - сессия этой вкладки.
child-register помечает текущую вкладку agterm служебной (AGC_PARENT_SESSION, AGC_ROLE, AGC_TASK), нужно для агентов без хуков Claude, например codex.

Env: AGC_PORT, AGC_HOME, AGC_LANG, CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID, AGTERM_SESSION_ID, AGTERM_PANE
Коды выхода: 0 ок, 1 ошибка, 2 таймаут ожидания, 3 нет ответа, 10 сервис недоступен`]: `agc - the agents-control CLI

Usage:
  agc health
  agc open [path]
  agc vote create <file.vote.json> [--open]
  agc vote update <id> <file.vote.json>
  agc vote delete <id>
  agc vote wait <id> [--timeout 1800]
  agc vote get <id>
  agc vote list
  agc vote tasks <id> [--decision approve]
  agc card [--title ..] [--issue PROJ-123|none] [--summary ..] [--emoji ..] [--stage planning|working|testing|review|done|auto]
  agc tasks push <status.json>
  agc task set <extId> [--title ..] [--state ..] [--branch ..] [--browser true|false|n/a|<text>]
               [--browser-note ..] [--ag-review ..] [--review-note ..] [--agent ..] [--note ..]
  agc launch [--cwd <dir>] [--prompt <text> | --prompt-file <file|->] [--name ..] [--agent claude|codex|kilo]
             [--model ..] [--effort ..] [--no-wait]
  agc backlog add --title .. [--prompt <text> | --prompt-file <file|->] [--cwd <dir> | --project <name>]
  agc backlog projects
  agc backlog list
  agc shot add <file.png> --before|--after [--label <screen>] [--task <S1>] [--card <id>]
  agc artifact add <file|url> [--title ..]
  agc sessions
  agc mailbox [--all | set "<task>"]
  agc statusline [--pipe]
  agc child-register
  agc ask-parent "<question>" [--option "<option>"]...
  agc child reply <S1> "<answer>"
  agc child escalate <S1> [--note "<why>"]
  agc review reply <number|qN> "<text>" [--round <n>]
  agc img mark <shot.png> [--rect x,y,w,h[:label]]... [--arrow x1,y1,x2,y2[:label]]... [--text x,y:text]...
               [--crop x,y,w,h] [--frame WxH] [--color #e5252a] [-o out.svg]
  agc img size <file>
  {remote}
  agc push test
  agc lang [ru|en]
  agc service start|stop|restart|status [--open]
  agc --help

card without flags prints the current card; with flags it changes the title, the summary or the stage (auto brings the automatic stage back).
--issue links the card to a YouTrack issue: the card shows up on the YouTrack board and the issue number goes first in the title. --issue none unlinks it.
vote update changes the items of a vote that has no answer yet, in place: the id and the link stay the same, an open page refreshes itself. vote delete deletes the vote.
vote tasks turns the items of the answer into subtasks of the card (the approve group by default).
tasks push and task set write subtasks to the card of the current session (for a child agent, to the card of its parent).
img mark draws frames, arrows and labels over a screenshot and writes an svg with the image inside; it prints the path and ![](path) for a reply or a vote. Coordinates are in image pixels (img size), and with --frame in the coordinate frame of a WxH screenshot, for example one from Claude in Chrome. Works without the service.
launch starts a new session in a separate agterm tab, like the "New session" form: the board gets a separate card, not a child one. The default folder is the current one; the agent, the model and the effort come from the form settings. The task is up to 12000 characters; put a longer one in a file and give the agent its path. It waits for the card for up to 45 s and prints the link; --no-wait does not wait.
backlog add saves a task without starting it. For another project, use --cwd for the launch folder or --project for the folder name, origin repository name or board column with a folder. The default is the current session repo. backlog projects lists names and folders, backlog list prints open tasks.
shot add attaches a screenshot to the card for the "Before / after" block: --before before the UI change, --after after it, with the same --label for the same screen. The file is copied, so you can clean the temp folder. The subtask is detected automatically for child agents. Use --card <id> to select a card explicitly.
artifact add shows a file or a link in the card, in the "Artifacts" list. Documents (md, html, pdf, pptx, docx, xlsx, csv) that an agent writes with the Write tool, and Artifact pages, get there by themselves. Use the command for a file made by a script and for an external link. The file is not copied.
remote setup opens this Mac to your phone: on the server it installs Caddy with HTTPS and an IP allowlist, on the Mac it starts a launchd ssh -R tunnel to a separate entry of the service that asks for a password. Each machine has its own domain and its own PWA. The server: Debian or Ubuntu with apt-get and systemd, ssh login as root.
push test sends a test push to ntfy; a tap on it opens the inbox.
lang without an argument prints the language (ru or en). With an argument it switches the language of the interface, the CLI, the skills and the rules. Works without the service too.
service controls the service without Claude: start starts the launchd service and waits for health, stop stops it, restart restarts it, status prints the launchd state and health (exit code 0: it answers, 10: it does not). start and restart with --open open the UI.
ask-parent, from a subtask: the question is typed into the tab of the parent; after the command end your turn and wait for the answer in a new message. The parent answers with child reply or hands the question to the user with child escalate. After 15 minutes without an answer the question goes to the user by itself.
review reply answers in the thread of a diff comment: the number is the number of the comment in the last review round ("1.", "2." in the message), --round selects an older round. qN is the number of a question about a hunk; the message with the question gives it. The user sees the answer in the diff under the comment. The card is the session of this tab.
child-register marks the current agterm tab as a service tab (AGC_PARENT_SESSION, AGC_ROLE, AGC_TASK); agents without Claude hooks, for example codex, need it.

Env: AGC_PORT, AGC_HOME, AGC_LANG, CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID, AGTERM_SESSION_ID, AGTERM_PANE
Exit codes: 0 ok, 1 error, 2 wait timeout, 3 no answer, 10 service unavailable`,

  // bin/agc
  'нет файла {path}': 'no file {path}',
  'невалидный JSON в {path}: {error}': 'invalid JSON in {path}: {error}',
  'укажи файл: agc vote create <file.vote.json>': 'give a file: agc vote create <file.vote.json>',
  'укажи id и файл: agc vote update <id> <file.vote.json>': 'give an id and a file: agc vote update <id> <file.vote.json>',
  'vote update: {error}. На отвеченное голосование сделай новое: agc vote create': 'vote update: {error}. For a vote that already has an answer make a new one: agc vote create',
  'пунктов: {count}': 'items: {count}',
  'укажи id: agc vote delete <id>': 'give an id: agc vote delete <id>',
  'удалено: {id}': 'deleted: {id}',
  'укажи id: agc vote wait <id>': 'give an id: agc vote wait <id>',
  '--timeout должен быть положительным числом секунд': '--timeout must be a positive number of seconds',
  'таймаут ожидания ответа': 'timed out waiting for the answer',
  'укажи id: agc vote get <id>': 'give an id: agc vote get <id>',
  'статус: {status}, ответа пока нет': 'status: {status}, no answer yet',
  'голосований нет': 'no votes',
  'укажи файл: agc tasks push <status.json>': 'give a file: agc tasks push <status.json>',
  '{what}: {error}. Сервис не нашел карточку для этой сессии (нет хуков или сессия не из agterm). Проверь, что сессия видна на доске: agc card':
    '{what}: {error}. The service found no card for this session (no hooks, or the session is not from agterm). Check that the session is on the board: agc card',
  'укажи id задачи: agc task set <extId> [--state ..]': 'give a task id: agc task set <extId> [--state ..]',
  'неизвестный флаг --{flag}': 'unknown flag --{flag}',
  'card: лишний аргумент {arg}': 'card: unexpected argument {arg}',
  'карточка не найдена: {error}. Сессия должна быть видна на доске (хуки agents-control или вкладка agterm)':
    'card not found: {error}. The session must be on the board (agents-control hooks or an agterm tab)',
  'укажи id: agc vote tasks <id> [--decision approve]': 'give an id: agc vote tasks <id> [--decision approve]',
  'vote tasks: {error}. Голосование должно быть отвечено и привязано к карточке': 'vote tasks: {error}. The vote must have an answer and be linked to a card',
  'задач не создано: в группе нет пунктов': 'no tasks created: the group has no items',
  'сессий нет': 'no sessions',
  'launch: лишние аргументы {args}, текст задачи передай через --prompt или --prompt-file': 'launch: unexpected arguments {args}, pass the task text with --prompt or --prompt-file',
  'launch: --agent только claude, codex или kilo': 'launch: --agent is claude, codex or kilo only',
  'launch: у {agent} нет модели по умолчанию, передай --model': 'launch: {agent} has no default model, pass --model',
  'launch: сервис не ответил за 30 с. Сессия могла запуститься, проверь доску и вкладки agterm, не запускай повторно вслепую':
    'launch: the service did not answer in 30 s. The session may have started: check the board and the agterm tabs, do not launch again blindly',
  'запущено: вкладка "{name}" ({id}), {agent}, {cwd}': 'launched: tab "{name}" ({id}), {agent}, {cwd}',
  'карточка: {url}': 'card: {url}',
  'карточка пока не появилась, сессия еще стартует. Она появится на доске сама': 'no card yet, the session is still starting. The card will show up on the board by itself',
  '{cmd}: нужен один из --prompt и --prompt-file': '{cmd}: pass only one of --prompt and --prompt-file',
  '{cmd}: задача длиннее {max} символов ({length}). Сократи ее или положи подробности в файл и дай путь к нему':
    '{cmd}: the task is longer than {max} characters ({length}). Shorten it, or put the details in a file and give its path',
  'backlog add: лишние аргументы {args}, название передай через --title': 'backlog add: unexpected arguments {args}, pass the title with --title',
  'backlog add: нужен --title': 'backlog add: --title is required',
  'Проектов нет. Укажи папку через --cwd': 'No projects found. Specify a folder with --cwd',
  'backlog add: укажи либо --cwd, либо --project': 'backlog add: specify either --cwd or --project',
  'Проект "{name}" не найден. Проверь agc backlog projects или укажи --cwd': 'Project "{name}" not found. Check agc backlog projects or specify --cwd',
  'Для "{name}" найдено несколько папок. Укажи --cwd\n{paths}': 'Multiple folders match "{name}". Specify --cwd\n{paths}',
  'отложено в бэклог: "{title}" ({cwd}), {url}': 'added to the backlog: "{title}" ({cwd}), {url}',
  'бэклог пуст': 'the backlog is empty',
  'shot add: нужен один файл картинки': 'shot add: pass one image file',
  'shot add: нужен один из --before и --after': 'shot add: pass one of --before and --after',
  'скриншот "{label}" ({phase}{task}) прикреплен к карточке': 'screenshot "{label}" ({phase}{task}) attached to the card',
  до: 'before',
  после: 'after',
  'artifact add: нужен один файл или ссылка': 'artifact add: pass one file or link',
  'артефакт "{name}" в карточке': 'artifact "{name}" is in the card',
  'флагу --{key} нужно значение': 'flag --{key} needs a value',
  'ask-parent: нужен текст вопроса': 'ask-parent: the question text is required',
  'родитель недоступен, вопрос ушел пользователю. Закончи ход и жди: ответ придет новым сообщением.':
    'the parent is unavailable, the question went to the user. End your turn and wait: the answer comes in a new message.',
  'вопрос ушел родителю. Закончи ход и жди: ответ придет новым сообщением.': 'the question went to the parent. End your turn and wait: the answer comes in a new message.',
  'child reply <S1> "<ответ>"': 'child reply <S1> "<answer>"',
  'ответ ушел подзадаче {task}': 'the answer went to subtask {task}',
  'child escalate <S1> [--note "<почему>"]': 'child escalate <S1> [--note "<why>"]',
  'вопрос {task} ушел пользователю, карточка в "Ждет тебя". Ответ пользователя придет подзадаче напрямую.':
    'the question of {task} went to the user, the card is in "Waiting for you". The answer of the user goes straight to the subtask.',
  'child: reply <S1> "<ответ>" | escalate <S1> [--note ..]': 'child: reply <S1> "<answer>" | escalate <S1> [--note ..]',
  'review reply <номер|qN> "<текст>" [--round <n>]': 'review reply <number|qN> "<text>" [--round <n>]',
  '--round: нужен номер раунда, например 2': '--round: pass a round number, for example 2',
  'ответ лег в тред вопроса {ref}': 'the answer is in the thread of question {ref}',
  'ответ лег в тред замечания {ref} (раунд {round})': 'the answer is in the thread of comment {ref} (round {round})',
  'lang: укажи ru или en': 'lang: pass ru or en',
  'язык: {lang}': 'language: {lang}',
  'язык {lang} записан в {file}, но скиллы и правила не переключены: {error}': 'language {lang} is saved to {file}, but the skills and rules were not switched: {error}',
  'язык: {lang} (сервис не запущен, записано в {file})': 'language: {lang} (the service is not running, saved to {file})',
  'тестовый пуш отправлен': 'test push sent',
  'task: set <extId> [флаги]': 'task: set <extId> [flags]',
  'неизвестная команда: {cmd}': 'unknown command: {cmd}',
  'agents-control недоступен на 127.0.0.1:{port} ({error}). Запусти сервис: /agents-start или agc service start':
    'agents-control is unavailable at 127.0.0.1:{port} ({error}). Start the service: /agents-start or agc service start',

  // bin/img.mjs
  '--{flag}: нужно {count} числа через запятую, получено "{text}"': '--{flag}: needs {count} comma-separated numbers, got "{text}"',
  'лишний аргумент: {arg}': 'unexpected argument: {arg}',
  'флагу {flag} нужно значение': 'flag {flag} needs a value',
  '--text: нужно x,y:текст': '--text: needs x,y:text',
  '--frame: нужно ШИРИНАxВЫСОТА, например 1568x737, получено "{value}"': '--frame: needs WIDTHxHEIGHT, for example 1568x737, got "{value}"',
  '--color: нужен цвет вида #e5252a или red': '--color: needs a color like #e5252a or red',
  'неизвестный флаг {flag}': 'unknown flag {flag}',
  'нужен файл картинки': 'an image file is required',
  'не понял формат картинки: нужен png, jpg, gif или webp': 'unknown image format: png, jpg, gif or webp is required',
  '--crop вне картинки': '--crop is outside the image',
  'img size <файл>': 'img size <file>',
  'не понял формат картинки': 'unknown image format',
  'нечего рисовать: добавь --rect, --arrow, --text или --crop': 'nothing to draw: add --rect, --arrow, --text or --crop',
  '-o: результат пишется в .svg': '-o: the output is an .svg file',

  // bin/service.mjs
  'не установлен (нет {plist})': 'not installed (no {plist})',
  'health   не отвечает ({error})': 'health   no answer ({error})',
  'сервис уже работает: {health}': 'the service is already running: {health}',
  'start запускает launchd-сервис и ждет health, на работающем сервисе ничего не делает. stop останавливает. restart перезапускает. status печатает состояние launchd и health, код выхода 0 - сервис отвечает, 10 - нет. start и restart с --open открывают UI.':
    'start starts the launchd service and waits for health, and does nothing when the service already runs. stop stops it. restart restarts it. status prints the launchd state and health, exit code 0: the service answers, 10: it does not. start and restart with --open open the UI.',

  // bin/remote.mjs
  'Сервер для remote setup: Debian или Ubuntu с apt-get и systemd, вход по ssh под root.': 'The server for remote setup: Debian or Ubuntu with apt-get and systemd, ssh login as root.',
  'вход по ssh под root': 'ssh login as root',
  'сервер {host} не подходит, на нем ничего не изменено. Нужен Debian или Ubuntu с apt-get и systemd и вход по ssh под root. Не хватает: {missing}':
    'the server {host} does not fit, nothing was changed on it. Debian or Ubuntu with apt-get and systemd and ssh login as root are required. Missing: {missing}',
  [`agc remote setup --ssh <root@сервер> --domain <домен> --name <имя машины> [--color #rrggbb]
                   [--https-port 443|8443] [--port 17788] [--allow ip,ip,..] [--user agc]
  agc remote status
  agc remote allow <ip>.. | agc remote deny <ip>..
  agc remote password [--rotate]
  agc remote remove [--force]`]: `agc remote setup --ssh <root@server> --domain <domain> --name <machine name> [--color #rrggbb]
                   [--https-port 443|8443] [--port 17788] [--allow ip,ip,..] [--user agc]
  agc remote status
  agc remote allow <ip>.. | agc remote deny <ip>..
  agc remote password [--rotate]
  agc remote remove [--force]`,
  '{file} не читается ({error}). Почини файл, иначе настройки потеряются': 'cannot read {file} ({error}). Fix the file, or the settings will be lost',
  'не похоже на IP: {ip}': 'not an IP address: {ip}',
  'remote не настроен: agc remote setup ..': 'remote is not set up: agc remote setup ..',
  'в config.json кривой remote.ssh или remote.domain: agc remote setup ..': 'config.json has a bad remote.ssh or remote.domain: agc remote setup ..',
  'agents {name}: нет связи': 'agents {name}: no connection',
  'Мак {name} не отвечает': 'Mac {name} does not respond',
  'Он спит, выключен или сервис agents-control остановлен. Страница сама попробует еще раз через 20 секунд.':
    'It is asleep, turned off, or the agents-control service is stopped. The page will try again by itself in 20 seconds.',
  Повторить: 'Retry',
  'сервис не перезапущен через launchd ({error}). Запусти /agents-start': 'launchd did not restart the service ({error}). Run /agents-start',
  'вход 127.0.0.1:{port} не отвечает как agents-control ({state}). Порт занят другим приложением? Поменяй remote.entryPort в config.json и повтори':
    'entry 127.0.0.1:{port} does not answer as agents-control ({state}). Is the port taken by another app? Change remote.entryPort in config.json and try again',
  '--{name}: порт от {min} до 65535': '--{name}: a port from {min} to 65535',
  'нужен --ssh root@сервер': '--ssh root@server is required',
  'нужен --domain, например agents-mbp.example.com': '--domain is required, for example agents-mbp.example.com',
  'нужен --name: латиница, цифры, дефис, до 24 символов': '--name is required: Latin letters, digits, hyphen, up to 24 characters',
  '--color в формате #rrggbb': '--color must be #rrggbb',
  '--user: латиница, цифры, дефис': '--user: Latin letters, digits, hyphen',
  'сервер {host}: Caddy, пользователь {user}, сайт {domain}': 'server {host}: Caddy, user {user}, site {domain}',
  'сервер не подтвердил настройку:': 'the server did not confirm the setup:',
  'старый сайт {domain} убран с {host}': 'old site {domain} removed from {host}',
  'старый сайт {domain} не убран: {error}': 'old site {domain} not removed: {error}',
  'готово: {url}': 'done: {url}',
  'логин {user}, пароль: agc remote password (копирует в буфер)': 'login {user}, password: agc remote password (copies it to the clipboard)',
  'DNS: A-запись {domain} -> {host}. Сертификат Caddy выпустит сам, когда запись появится': 'DNS: A record {domain} -> {host}. Caddy issues the certificate by itself once the record exists',
  'caddy не принял список, вернул как было': 'caddy rejected the list, restored the previous one',
  'не отвечает: {error}': 'no response: {error}',
  'события идут, первое через {ms} мс': 'events arrive, the first one after {ms} ms',
  'пустой ответ': 'empty response',
  'за 6 с ни одного события: прокси буферизует поток': 'no events in 6 s: the proxy buffers the stream',
  'ошибка: {error}': 'error: {error}',
  'remote не настроен': 'remote is not set up',
  'не загружен': 'not loaded',
  'машина   {name}': 'machine  {name}',
  'туннель  {state} ({route})': 'tunnel   {state} ({route})',
  'пароля нет: agc remote setup': 'no password: agc remote setup',
  'вход     {state}': 'entry    {state}',
  'вход     {state} (сервис не слушает вход для туннеля, перезапусти /agents-start)': 'entry    {state} (the service does not listen on the tunnel entry, restart with /agents-start)',
  'снаружи  {state} (IP этого мака не в allowlist, это нормально)': 'outside  {state} (the IP of this Mac is not in the allowlist, this is normal)',
  'снаружи  {state}': 'outside  {state}',
  'поток    {state}': 'stream   {state}',
  'пароля нет: сначала agc remote setup': 'no password: run agc remote setup first',
  'pbcopy не сработал': 'pbcopy failed',
  'новый пароль создан, все устройства разлогинены. пароль в буфере обмена, логин {user}': 'new password created, all devices are logged out. the password is in the clipboard, login {user}',
  'пароль в буфере обмена, логин {user}': 'the password is in the clipboard, login {user}',
  'сервер не почищен, ничего не удалено: {error}\nПовтори, когда сервер доступен, или agc remote remove --force, чтобы убрать только локальную часть':
    'the server was not cleaned up, nothing is removed: {error}\nTry again when the server is reachable, or run agc remote remove --force to remove only the local part',
  'сервер не почищен: {error}': 'the server was not cleaned up: {error}',
  'remote {domain} удален: сайт и ключ на сервере, туннель, пароль': 'remote {domain} removed: the site and the key on the server, the tunnel, the password',
  'на сервере остались Caddy, пользователь {user}, {file} и правила ufw: они общие для всех машин. Ключ {key} остался для повторной настройки':
    'Caddy, user {user}, {file} and the ufw rules stay on the server: all machines share them. Key {key} stays for a later setup',
}
