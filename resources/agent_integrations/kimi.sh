#!/bin/sh
# Kimi Code hook for Cosmo: tells the Cosmo terminal this Kimi runs in whether
# it is working, waiting for you or done, and which session it is in.
# Cosmo wrote this file when you installed the integration; installing again
# replaces it and uninstalling deletes it.
# @cosmo-integration kimi 2

# Outside a Cosmo terminal there is nobody to tell.
[ "${COSMO_ENV:-}" = "1" ] || exit 0
[ -n "${COSMO_PANE_ID:-}" ] || exit 0

report="$1"
case "$report" in
  session | working | blocked | idle) ;;
  *) exit 0 ;;
esac

# Kimi sends the event as JSON on stdin; only its session id is needed.
payload="$(cat 2>/dev/null)"
session="$(printf '%s' "$payload" | tr -d '\r\n' | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"

# Report numbers must grow: nanoseconds where date has them.
seq="$(date +%s%N 2>/dev/null)"
case "$seq" in
  *[!0-9]* | "") seq="$(date +%s)000000000" ;;
esac

cosmo="${COSMO_BIN_PATH:-cosmo}"
if [ "$report" = "session" ]; then
  [ -n "$session" ] || exit 0
  "$cosmo" report-agent-session --source cosmo:kimi --agent kimi --session "$session" --seq "$seq" >/dev/null 2>&1
else
  set -- --source cosmo:kimi --agent kimi --state "$report" --seq "$seq"
  [ -n "$session" ] && set -- "$@" --session "$session"
  "$cosmo" report-agent "$@" >/dev/null 2>&1
fi
exit 0
