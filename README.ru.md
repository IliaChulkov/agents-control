# agents-control

[English](README.md) | Русский

Доска для тех, кто ведет много агентов сразу. Ты видишь, какой агент ждет тебя, и отвечаешь всем из одних входящих. Дифф агента ты ревьюишь как пул-реквест: замечания к строкам, раунды, одобрение. Агент может раздать подзадачи другим агентам, и ты видишь их в его карточке.

Технически это локальный сервис для macOS на `127.0.0.1:7788`. Все данные остаются на твоем маке.

![Доска проектов с карточками сессий агентов](docs/img/board.ru.png)

- [Тур в картинках](docs/tour.ru.html): одна задача от старта до коммита. Открой его локально после клонирования: `open docs/tour.ru.html`. Если для репозитория включен GitHub Pages, тур есть и по адресу https://IliaChulkov.github.io/agents-control/docs/tour.ru.html.
- Ты AI-агент, и пользователь попросил установить этот репо: иди по [INSTALL.md](INSTALL.md).

## Требования

**Сессии должны работать во вкладках терминала agterm. Доска управляет агентами через него.** [agterm](https://github.com/umputun/agterm) - нативный терминал для macOS с командой управления `agtermctl`: через нее сервис запускает сессии, печатает сообщения и читает диалоги.

Обязательно. Без этого установщик останавливается:

- macOS. Сервис живет в launchd.
- agterm с командой `agtermctl`. Готовому релизу agterm нужен мак на Apple Silicon с macOS 14 или новее.
- [Claude Code](https://code.claude.com/docs/en/setup). Ему нужен платный тариф Claude. Команда `claude` должна быть в PATH login-шелла (`/bin/zsh -lic`).
- Node.js >= 22.12 с npm.
- git.

Необязательно. Установщик только предупреждает:

- Плагин agterm для Claude Code и Claude in Chrome (Google Chrome, расширение с https://claude.ai/chrome, `/chrome` в `claude` с "Enabled by default"), для `/ag-test`.
- `jq`, для `/ag-review` и `/ag-test`: `brew install jq`.
- [codex](https://github.com/openai/codex), для сессий Codex и `/ag-review --codex`. Без него ревьюер - Claude.
  Для чтения сжатых историй Codex (`.jsonl.zst`) нужен Node.js со встроенной поддержкой Zstandard (22.15+ в ветке 22 или 24+). Сервис читает архивы без распаковки на диск. Лимиты после распаковки составляют 256 МиБ на архив и 40 МиБ на строку. При возобновлении сессии историю открывает сам Codex.
- `python3`, для офлайн-режима `/vote-page` и `/status-page`. Xcode с симулятором, для `/ag-test --ios`.
- [TinyASR RU IT](#tinyasr-ru-it) для локального голосового ввода на русском с английскими техническими терминами.

## Быстрый старт

```bash
brew install --cask umputun/apps/agterm
git clone https://github.com/IliaChulkov/agents-control.git
cd agents-control
claude
/install
```

Потом открой http://127.0.0.1:7788. Последнюю строку, `/install`, набери внутри сессии Claude Code.

## Установка подробно

Шаги идут с чистого мака. Пропусти то, что уже стоит.

1. Поставь git и компилятор для нативных модулей npm: `xcode-select --install`.
2. Поставь Node.js 22.12 или новее. Через [nvm](https://github.com/nvm-sh/nvm): `nvm install 22 && nvm alias default 22`. Или `brew install node`, или установщик с https://nodejs.org. Проверь: `node -v`.
3. Поставь Claude Code по его [инструкции](https://code.claude.com/docs/en/setup). Запусти `claude` один раз и войди.
4. Поставь agterm: `brew install --cask umputun/apps/agterm`. Cask ставит и `agtermctl`. Без Homebrew: скачай `.dmg` со [страницы релизов agterm](https://github.com/umputun/agterm/releases), перетащи `agterm.app` в `/Applications`, запусти agterm и выбери **Help ▸ Install Command Line Tool…**.
5. Для `/ag-test` добавь плагин agterm в Claude Code: `claude plugin marketplace add umputun/agterm && claude plugin install agterm@agterm`. Не ставь тот же скилл еще и через **Help ▸ Install Agent Skill…** в agterm: только один путь.
6. Проверь, что login-шелл все находит. Команда должна напечатать четыре пути: `/bin/zsh -lic 'command -v agtermctl claude git node'`
7. Запусти agterm. Во вкладке agterm склонируй репо и запусти Claude Code в его корне:

   ```bash
   git clone https://github.com/IliaChulkov/agents-control.git
   cd agents-control
   claude
   ```

8. Набери `/install`. Скилл выбирает язык, спрашивает тебя про необязательные правила стиля, проверяет окружение, ставит зависимости, собирает проект, запускает тесты и установщик. Claude просит разрешение на команды, которые запускает: прочитай их и разреши. `/install` работает, только когда `claude` запущен в корне репо.
9. Открой http://127.0.0.1:7788.

Вручную то же самое, без тестов и вопросов:

```bash
npm ci && npm run build && node install/install.mjs
```

Что нужно знать про установщик (`install/install.mjs`):

- Он не собирает проект. Сначала запусти `npm ci && npm run build`, иначе он остановится.
- Он проверяет Node.js, на котором запущен: старше 22.12 - ошибка. Если `node` в login-шелле старше или его нет, он предупреждает.
- Путь к этому `node` он пишет в launchd plist. Сервис работает на нем.
- Флаги: `--lang ru|en` задает язык, `--with-style-rules` и `--no-style-rules` включают и выключают необязательные правила стиля, `--dry-run` показывает, что будет сделано, и ничего не меняет, `--no-launchd` не трогает launchctl, `--links-only` только обновляет скиллы и правила, `--force` ставит, даже если чего-то обязательного нет. Список печатает `node install/install.mjs --help`.
- После установки не перемещай папку репо. Из нее работают сервис, скиллы и хуки. Если переместил, запусти установщик еще раз.

## Что установка меняет на маке

- В `~/.claude/settings.json` установщик добавляет хуки Claude Code и команду `statusLine`, которая передает сервису ID сессии и размер окна контекста. Установщик сохраняет резервную копию файла. Прежняя команда строки состояния получает исходные данные как раньше. При удалении agents-control установщик восстанавливает эту команду.
- `~/.claude/skills`: ссылки на скиллы `ag-review`, `ag-test`, `vote-page`, `status-page`, `release-note`, `agents-start`, `agents-stop`, `agents-remote`. Если в `~/.agents/skills` (Codex) нет `ag-review`, `ag-test` или `release-note`, эти три ставятся и туда. Для русского языка установщик копирует `SKILL.ru.md` в обычный файл `SKILL.md` у этих трех скиллов Codex, в том числе в общих с Claude папках. Codex пропускает символические ссылки на сам файл. После обновления репозитория запусти `node install/install.mjs --links-only`, чтобы обновить копии.
- `~/.claude/rules`: одно обязательное правило, `agents-control.md`. Оно только говорит агенту, как работать с доской.
- `~/Library/LaunchAgents/com.agents-control.plist`: launchd-агент. Сервис стартует при входе в систему и перезапускается после падения.
- `~/.agents-control`: база, `config.json`, логи, бэкапы и команда `agc`. См. [docs/ru/config.md](docs/ru/config.md#папка-данных).

Твои скиллы и правила с такими же именами не пропадают: установщик переносит их в `~/.agents-control/backup/<время>/` и печатает куда.

### Необязательные правила стиля

Правила стиля - еще три файла для `~/.claude/rules` и блок правил в `~/.codex/AGENTS.md`. С ними агенты пишут тебе на упрощенном техническом русском, прикладывают снимки до и после правок UI, откладывают побочную работу в бэклог и спрашивают через AskUserQuestion и `/vote-page`.

Они действуют на каждую сессию Claude Code в каждом проекте, а не только в этом. Поэтому по умолчанию они выключены. Включить или выключить их можно в любой момент:

```bash
node install/install.mjs --links-only --with-style-rules
node install/install.mjs --links-only --no-style-rules
```

## Первые шаги

1. Открой новую вкладку agterm, запусти `claude` в любом проекте и отправь промпт. Через несколько секунд на доске появится карточка.
2. Нажми на карточку: там чат, подзадачи и состояние git.
3. Открой "Входящие" и ответь по очереди каждому агенту, который тебя ждет.
4. Нажми "Дифф" на карточке, посмотри правки и отправь замечания. `?` показывает шорткаты текущей страницы.

## TinyASR RU IT

[TinyASR RU IT](https://huggingface.co/alesha-pro/TinyASR-RU-IT) распознает русскую речь с английскими техническими терминами. Можно диктовать и с телефона. Запись обрабатывает Mac с контроллером, ключ API не нужен. Эта настройка переключит голосовой ввод с Whisper на TinyASR.

На Mac с контроллером открой корень репозитория. Установи только недостающие зависимости. Для сборки нужны Rust и Cargo с поддержкой [Rust 2024](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/) (1.85 или новее). Для распознавания нужен `ffmpeg`.

```bash
brew install ffmpeg rust
bash scripts/tinyasr-ru-it.sh
```

[Скрипт](scripts/tinyasr-ru-it.sh) скачает модель и [три вспомогательных файла](https://huggingface.co/TelegramMessenger/TinyASR/tree/main/models), распакует их и проверит SHA-256. Он соберет `osw-tinyasr` из [исходников OpenSuperWhisper](https://github.com/Starmel/OpenSuperWhisper/tree/bfb277bbb4f2f08145322b7a3a1025157b35396c/TinyASR). Само приложение ставить не нужно. Файлы займут около 45 МБ в `~/.agents-control/models/tinyasr-ru-it/`.

При повторном запуске скрипт заменит файлы модели с неверной контрольной суммой, пересоберет устаревший или поврежденный движок и проверит загрузку модели. Папка `tinyasr-ru-it` предназначена только для этой сборки.

В `~/.agents-control/config.json` добавь или обнови поля `voice`. Остальные настройки сохрани. Если уже используешь Whisper, сохрани прежние значения для возврата. Если задана переменная `AGC_HOME`, укажи ее абсолютный путь вместо `~/.agents-control` во всех путях ниже, включая путь к конфигу и команде `agc`. В JSON подставь сам путь, переменные окружения там не раскрываются.

```json
{
  "voice": {
    "enabled": true,
    "model": "~/.agents-control/models/tinyasr-ru-it/en-ru-uk.tzf",
    "tinyasr": "~/.agents-control/models/tinyasr-ru-it/osw-tinyasr",
    "language": "ru"
  }
}
```

Если `command -v ffmpeg` показывает путь вне `/opt/homebrew/bin` и `/usr/local/bin`, запиши этот абсолютный путь в `voice.ffmpeg`.

Выполни `~/.agents-control/bin/agc service restart`, затем `~/.agents-control/bin/agc health`. Проверь, что в ответе есть `"voice":true`. Перезагрузи уже открытую страницу контроллера, открой карточку, нажми микрофон и продиктуй фразу. После остановки записи текст появится в поле ответа. [Другие настройки голоса](docs/ru/config.md#voice).

## Управление сервисом

- `~/.agents-control/bin/agc service start|stop|restart|status` управляет сервисом без Claude. `status` выходит с кодом 0, когда сервис отвечает, и с кодом 10, когда нет.
- В сессии Claude Code: скиллы `/agents-start` и `/agents-stop`.
- Логи: `~/.agents-control/logs/server.out.log` и `server.err.log`.
- Чтобы писать `agc` вместо полного пути, добавь `export PATH="$HOME/.agents-control/bin:$PATH"` в `~/.zshrc`.

## Обновление и удаление

Можно попросить Claude Code или Codex в папке репозитория «подтяни и обнови agents-control». По [правилам обновления](AGENTS.md) агент сравнит версии до и после `git pull`, расскажет, что изменилось, и предложит настроить новые необязательные функции. Выбери нужные или пропусти все. Само обновление от этого выбора не зависит.

Обновление: `git pull`, потом снова `/install`. Вручную: `npm ci && npm run build && node install/install.mjs`. Установщик идемпотентен. Твои настройки и база остаются.

Удаление: `/install --uninstall` или `node install/install.mjs --uninstall`. Команда убирает свои ссылки, свои хуки, свой блок правил Codex и launchd-агент. Если настроен доступ снаружи, сначала запусти `agc remote remove`.

Полное удаление: после удаления запусти `rm -rf ~/.agents-control` и удали папку репо. До этого забери свои скиллы и правила из `~/.agents-control/backup/`, если установщик что-то переносил. Останутся: сами agterm, Claude Code и Node.js, git worktree, которые создал сервис, и строка PATH в `~/.zshrc`, если ты ее добавлял.

## Язык

Сервис говорит по-русски или по-английски. Настройка - `lang` в `~/.agents-control/config.json`. Установщик берет первое из: `--lang`, переменная `AGC_LANG`, `lang` в `config.json`, язык системы. Три способа переключить:

- **Настройки → Общие → Язык** на доске
- `agc lang ru` или `agc lang en`
- `node install/install.mjs --lang ru` или `--lang en`

Настройка меняет доску, вывод `agc`, текст, который сервис отправляет агентам и в пуши, и язык установленных скиллов и правил.

## Стоимость и приватность

- Саммаризатор пишет название и саммари каждой карточки. Он запускает твой `claude` CLI, поэтому тратит лимит твоего тарифа и отправляет текст карточки модели.
- Выключить его: `"summarizer": false` в `config.json`. Сменить модель: `"summarizer": { "claudeModel": "<модель>" }` (по умолчанию `haiku`). См. [summarizer](docs/ru/config.md#summarizer).
- [Озвучка](docs/ru/config.md#openai) выключена по умолчанию. По нажатию на динамик Mac отправляет текст выбранного сообщения в OpenAI. Запросы всех пользователей доски оплачивает владелец ключа API.
- Пуши, удаленный доступ и доска YouTrack используют внешние сервисы, если ты их включил.

## Безопасность

- Сервис слушает только `127.0.0.1`. У локального API нет пароля: любая программа, которая достает до `127.0.0.1:7788` на твоем маке, может запускать сессии и печатать агентам.
- Веб-страницы так не могут: сервис проверяет `Host` и `Origin` на каждом запросе к API и запрещает показ во фрейме.
- Доступ снаружи по умолчанию выключен. Его пароль равен доступу к шеллу твоего мака.
- Тестировщик `/ag-test` работает без песочницы. Запускай его только на коде и страницах, которым доверяешь.

Полный список и как сообщить об уязвимости: [docs/ru/security.md](docs/ru/security.md).

## Если что-то не работает

- Доска не открывается или `agc` выходит с кодом 10: сервис не запущен. Запусти `~/.agents-control/bin/agc service status`, потом `agc service start`. Если он не поднялся, читай `~/.agents-control/logs/server.err.log`.
- Порт 7788 занят: задай другой `port` в `~/.agents-control/config.json` и запусти установщик еще раз. Он напечатает новый адрес.
- Ты сменил версию Node.js (nvm, обновление Homebrew): установи заново, `npm ci && npm run build && node install/install.mjs`. `better-sqlite3` - нативный модуль, он собран под одну версию Node.js, а в launchd plist записан путь к старому `node`.
- Сессии нет на доске: ее открыли до установки (перезапусти ее) или она запущена через `claude -p` (такие запуски не показываются).
- Карточка на доске есть, но кнопки не доходят до агента: сессия работает не во вкладке agterm.
- Установщик пишет, что `claude` или `node` не найден, а в твоем терминале он работает: PATH задан только в bash или fish. Сервис запускает агентов через login-шелл zsh. Добавь PATH в `~/.zprofile` или `~/.zshrc`.
- На кнопке написано "Папка", и она открывает Finder: редактор не найден. Задай `editor` в `config.json`, см. [editor](docs/ru/config.md#editor).

## Документация

- [Доска, карточки и ревью](docs/ru/board.md): доски, входящие, дифф, раунды ревью, автопроверка, worktree, подзадачи, артефакты, бэклог, журнал, голосования.
- [Данные и настройки](docs/ru/config.md): папка данных, каждый ключ `config.json`, переменные окружения.
- [Телефон](docs/ru/phone.md): доступ снаружи, PWA, пуши, голосовой ввод.
- [Шорткаты](docs/ru/shortcuts.md) и [команда agc](docs/ru/cli.md).
- [Контракт API](docs/api.md), [CONTRIBUTING.md](CONTRIBUTING.md), [безопасность](docs/ru/security.md).

## Лицензия

MIT. См. [LICENSE](LICENSE).
