#!/bin/bash
home="${AGC_HOME:-$HOME/.agents-control}"
label="com.agents-control"
plist="$HOME/Library/LaunchAgents/$label.plist"
agc="$home/bin/agc"
domain="gui/$(id -u)"
AGC_LANG="${AGC_LANG:-$("$home/bin/agc" lang 2>/dev/null || true)}"
case "$AGC_LANG" in ru|en) ;; *) AGC_LANG=en ;; esac
msg() { if [ "$AGC_LANG" = ru ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }

if [ ! -f "$plist" ] || [ ! -e "$agc" ]; then
  msg "agents-control не установлен: нет $plist или $agc" "agents-control is not installed: no $plist or $agc"
  msg "Открой claude в папке репо agents-control и запусти /install" "Open claude in the agents-control repo folder and run /install"
  exit 1
fi

repo=$(cd "$(dirname "$(readlink "$agc" || echo "$agc")")/.." 2>/dev/null && pwd)
if [ -z "$repo" ] || [ ! -f "$repo/server/dist/server/src/main.js" ]; then
  msg "репо ${repo:-не найдено}, нет server/dist: запусти /install в репо agents-control" "repo ${repo:-not found}, no server/dist: run /install in the agents-control repo"
  exit 1
fi

if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl kickstart -k "$domain/$label"
else
  launchctl bootstrap "$domain" "$plist" || exit 1
fi

for _ in $(seq 1 20); do
  if "$agc" health >/dev/null 2>&1; then
    "$agc" health
    [ "$AGC_NO_OPEN" = 1 ] || "$agc" open
    exit 0
  fi
  sleep 0.5
done

msg "сервис не ответил за 10с, логи: $home/logs/server.err.log" "the service did not answer in 10 s, logs: $home/logs/server.err.log"
tail -n 20 "$home/logs/server.err.log" 2>/dev/null
exit 1
