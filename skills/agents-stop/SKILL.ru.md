---
name: agents-stop
description: Остановить локальный сервис agents-control. Используй, когда пользователь пишет «/agents-stop», «останови agents-control», «выключи дашборд агентов».
---

# /agents-stop - остановка agents-control

```bash
bash ~/.claude/skills/agents-stop/scripts/stop.sh
```

Скрипт делает `launchctl bootout gui/$UID/com.agents-control` и проверяет, что `agc health` больше не отвечает. До следующего `/agents-start` (или входа в систему, если plist на месте) сервис не стартует, хуки при этом молча ничего не делают, данные не теряются. Вне Claude то же делает `~/.agents-control/bin/agc service stop`.
