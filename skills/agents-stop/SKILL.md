---
name: agents-stop
description: Stop the local agents-control service. Use when the user writes "/agents-stop", "stop agents-control", "turn off the agents dashboard".
---

# /agents-stop - stop agents-control

```bash
bash ~/.claude/skills/agents-stop/scripts/stop.sh
```

The script runs `launchctl bootout gui/$UID/com.agents-control` and checks that `agc health` no longer answers. The service does not start until the next `/agents-start` (or the next login, if the plist is in place). Meanwhile the hooks silently do nothing and no data is lost. Outside Claude the same is `~/.agents-control/bin/agc service stop`.
