---
name: agents-start
description: Запустить локальный сервис agents-control (дашборд сессий агентов, голосования, доска задач) и открыть его UI. Используй, когда пользователь пишет «/agents-start», «запусти agents-control», «подними дашборд агентов», или когда `agc health` вернул код 10 (сервис не отвечает).
---

# /agents-start - запуск agents-control

```bash
bash ~/.claude/skills/agents-start/scripts/start.sh
```

Скрипт сам находит репо по симлинку `~/.agents-control/bin/agc`, грузит launchd-сервис `com.agents-control` (если он уже загружен - `kickstart -k`), ждет health до 10 секунд и открывает UI через `agc open`.

Вне Claude то же делают `~/.agents-control/bin/agc service start` (на работающем сервисе ничего не делает), `agc service restart` и `agc service status`. Без `--open` они не открывают UI.

Если скрипт сказал, что plist или репо не найдены - сервис не установлен: открой `claude` в папке репо agents-control и запусти `/install`.

Если health не ответил за 10 секунд - покажи пользователю хвост `~/.agents-control/logs/server.err.log`.
