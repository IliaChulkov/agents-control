#!/bin/bash
home="${AGC_HOME:-$HOME/.agents-control}"
label="com.agents-control"
domain="gui/$(id -u)"
AGC_LANG="${AGC_LANG:-$("$home/bin/agc" lang 2>/dev/null || true)}"
case "$AGC_LANG" in ru|en) ;; *) AGC_LANG=en ;; esac
msg() { if [ "$AGC_LANG" = ru ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }

launchctl bootout "$domain/$label" 2>/dev/null

for _ in $(seq 1 10); do
  if ! "$home/bin/agc" health >/dev/null 2>&1; then
    msg "agents-control остановлен" "agents-control is stopped"
    exit 0
  fi
  sleep 0.5
done

msg "сервис все еще отвечает на health" "the service still answers health"
exit 1
