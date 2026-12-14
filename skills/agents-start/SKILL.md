---
name: agents-start
description: Start the local agents-control service (dashboard of agent sessions, votes, task board) and open its UI. Use when the user writes "/agents-start", "start agents-control", "bring up the agents dashboard", or when `agc health` returned exit code 10 (the service does not answer).
---

# /agents-start - start agents-control

```bash
bash ~/.claude/skills/agents-start/scripts/start.sh
```

The script finds the repo through the `~/.agents-control/bin/agc` symlink, loads the launchd service `com.agents-control` (if it is already loaded, `kickstart -k`), waits for health for up to 10 seconds and opens the UI with `agc open`.

Outside Claude the same is `~/.agents-control/bin/agc service start` (it does nothing when the service already answers), `agc service restart` and `agc service status`. They do not open the UI without `--open`.

If the script says that the plist or the repo is not found, the service is not installed: open `claude` in the agents-control repo folder and run `/install`.

If health does not answer in 10 seconds, show the user the tail of `~/.agents-control/logs/server.err.log`.
