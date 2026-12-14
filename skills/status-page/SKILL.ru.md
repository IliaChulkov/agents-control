---
name: status-page
description: Собрать локальную HTML-страницу со статусом текущей работы - задачи, их ветки, протестировано ли в браузере, прошел ли ag-review, влито ли в таргет бранч, плюс живые вкладки агентов agterm, история таргет бранча, worktree, отложенное и хвосты. Запускается как `/status-page`. Используй, когда пользователь пишет «/status-page», «покажи статус задач/агентов/веток страницей», «сделай страницу статуса», «что сейчас в работе и что влито», или когда идет параллельная работа нескольких агентов и пользователь просит сводку.
---

# /status-page - страница статуса работ

Основной путь - сервис agents-control: задачи - это подзадачи текущей карточки (`agc tasks push`, `agc task set`), живые, без пересборки. Id карточки печатает `~/.agents-control/bin/agc card`, ссылка на нее `http://127.0.0.1:7788/cards/<id>`. Запасной путь - сборщик `~/.claude/skills/status-page/scripts/build.py`: страница - один HTML без сети. Статичную часть (задачи, заметки) берет из JSON, живую (ветки, влито ли, вкладки agterm, worktree, история таргет бранча) - из git и `agtermctl` в момент сборки. Это снимок: после изменений пересобирай.

## Шаг 1. JSON со статусом

Файл `<name>.status.json`. Класть рядом с задачами проекта (например `.claude/tasks/status.json`), иначе в `.claude/status/`.

```json
{
  "title": "Оформление заказа",
  "target_branch": "release/checkout",
  "base": "main",
  "tasks": [
    {"id": "S1", "title": "Сумма корзины", "branch": "fix/cart-total", "state": "done",
     "browser": true, "ag_review": true, "review_note": "1 HIGH, 1 MED: 1 исправлено, 1 отклонено"},
    {"id": "B1-B5", "title": "Экспорт заказов", "branch": "fix/order-export", "state": "done",
     "browser": "n/a", "browser_note": "только API, npm test", "ag_review": true},
    {"id": "F2", "title": "Поле промокода", "branch": "fix/coupon", "state": "fixing", "agent": "вкладка coupon",
     "browser": false, "ag_review": false}
  ],
  "later": [{"id": "F5", "title": "..."}],
  "rejected": [{"id": "V3", "title": "..."}],
  "notes": ["Ничего не запушено", "..."]
}
```

Поля:
- `title`, `target_branch` (ветка, куда сливается вся работа, колонка «В таргет бранче (<имя>)»), `base` (от нее считаются коммиты таргета; по умолчанию основная ветка репо: `origin/HEAD`, потом `main`, потом `master`).
- `repo` - путь к репо, по умолчанию git root папки с JSON. `agent_cwd_prefix` - какие вкладки agterm показывать, по умолчанию путь репо (ловит и соседние worktree `<repo>-*`).
- Задача: `id`, `title` обязательны. `state`: `todo | in_progress | review | fixing | testing | waiting | blocked | done`. `branch` - ветка задачи (head и «влито ли» скрипт посчитает сам). `browser` и `ag_review`: `true` / `false` / `"n/a"` / свой короткий текст, `null` = неизвестно. `browser_note`, `review_note`, `agent`, `note` - строки под ячейкой.
- `later`, `rejected`, `notes` - необязательные списки.

Честность важнее красоты: `browser: true` ставь только если действительно проверяли в браузере (ты или агент по его отчету), бэкенд-задачам - `"n/a"` с пояснением, чем проверено. Не знаешь - `null`.

## Шаг 2. Отправить

Сначала проверь сервис: `~/.agents-control/bin/agc health`.

Сервис работает (код 0) - отправь тот же JSON на доску:

```bash
~/.agents-control/bin/agc tasks push <name>.status.json
```

Команда печатает url (подзадачи карточки открываются на `/cards/<id>`; id и ссылку покажет `~/.agents-control/bin/agc card`) - дай ссылку на карточку пользователю. Push заменяет весь список подзадач карточки, поэтому шли полный JSON. Нет карточки для сессии (ошибка 409) - сессия не видна сервису, проверь `agc card`. Ветки, влито ли, вкладки agterm и историю таргет бранча сервис считает сам.

Сервис недоступен (код 10) - старый путь:

```bash
python3 ~/.claude/skills/status-page/scripts/build.py <name>.status.json --open
```

HTML ложится рядом с JSON (`<name>.status.html`, для `status.json` - `status.html`), `-o` меняет путь. Скрипт валидирует `state` и обязательные поля.

Проверить вид в браузере (Claude in Chrome не открывает `file://`): `python3 -m http.server <port> --bind 127.0.0.1` в папке страницы в фоне, открыть, потом остановить сервер. Для пересборки из неизмененного шаблона проверка не нужна.

## Шаг 3. Поддерживать

Пока идет работа, обновляй статус на каждом событии (агент закончил, ревью прошло, влито, проверено в браузере).

С сервисом - точечно, без пересборки (задача пишется в карточку текущей сессии, у дочернего агента - в карточку родителя; создается, если ее нет, тогда нужен `--title`):

```bash
~/.agents-control/bin/agc task set F2 --state testing --browser true --ag-review "1 MED исправлен"
~/.agents-control/bin/agc task set S4 --title "Название" --branch fix/x --state in_progress --agent "вкладка f4"
```

Флаги: `--title --state --branch --browser true|false|n/a|<текст> --browser-note --ag-review --review-note --agent --note`. Карточка в браузере обновляется сама. Пользователю - ссылка на карточку и короткая сводка: что готово, что в работе, что не влито.

Без сервиса - правь JSON и пересобирай build.py. Пользователю - абсолютный путь к HTML и та же сводка.
