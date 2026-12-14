#!/bin/bash
event="$1"
[ "$AGC_INTERNAL" = "1" ] && exit 0
[ -n "$event" ] || exit 0
# claude -p (scripts, batch runs) is not a board session, unless a card launched it as its child
[ "$CLAUDE_CODE_ENTRYPOINT" = "sdk-cli" ] && [ -z "$AGC_PARENT_SESSION" ] && exit 0

home="${AGC_HOME:-$HOME/.agents-control}"
port="${AGC_PORT:-}"
if [ -z "$port" ] && [ -f "$home/config.json" ]; then
  port=$(grep -o '"port"[[:space:]]*:[[:space:]]*[0-9]*' "$home/config.json" 2>/dev/null | head -n 1 | sed 's/[^0-9]//g')
fi
port="${port:-7788}"

args=(-s -m 1 -o /dev/null -X POST -H "Content-Type: application/json")
[ -n "$AGTERM_SESSION_ID" ] && args+=(-H "X-Agterm-Session: $AGTERM_SESSION_ID")
[ -n "$AGTERM_PANE" ] && args+=(-H "X-Agterm-Pane: $AGTERM_PANE")
[ -n "$AGTERM_PANE_ID" ] && args+=(-H "X-Agterm-Pane-Id: $AGTERM_PANE_ID")
[ -n "$AGC_PARENT_SESSION" ] && args+=(-H "X-Agc-Parent: $AGC_PARENT_SESSION")
[ -n "$AGC_ROLE" ] && args+=(-H "X-Agc-Role: $AGC_ROLE")
[ -n "$AGC_TASK" ] && args+=(-H "X-Agc-Task: $AGC_TASK")
[ -n "$AGC_ISSUE" ] && args+=(-H "X-Agc-Issue: $AGC_ISSUE")

curl "${args[@]}" --data-binary @- "http://127.0.0.1:$port/api/hooks/$event" >/dev/null 2>&1
exit 0
