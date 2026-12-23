#!/bin/sh
# Grok CLI hook for Cosmo: when a Grok session starts, tells the Cosmo
# terminal it runs in which session that is (so Cosmo can resume it).
# Cosmo wrote this file when you installed the integration; installing again
# replaces it and uninstalling deletes it.
# @cosmo-integration grok 2

payload="$(cat 2>/dev/null)"
[ "$1" = "session" ] || exit 0
[ "${COSMO_ENV:-}" = "1" ] || exit 0
[ -n "${COSMO_PANE_ID:-}" ] || exit 0

pick() {
  printf '%s' "$payload" | tr -d '\r\n' | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p"
}

# Only session starts (snake, Pascal or camel case event names).
name="$(pick hook_event_name)"
[ -n "$name" ] || name="$(pick hookEventName)"
case "$name" in
  "" | session_start | SessionStart | sessionStart) ;;
  *) exit 0 ;;
esac

# Grok puts the session id in every hook's environment; the payload has it too.
session="${GROK_SESSION_ID:-}"
[ -n "$session" ] || session="$(pick session_id)"
[ -n "$session" ] || session="$(pick sessionId)"
[ -n "$session" ] || exit 0

seq="$(date +%s%N 2>/dev/null)"
case "$seq" in
  *[!0-9]* | "") seq="$(date +%s)000000000" ;;
esac
"${COSMO_BIN_PATH:-cosmo}" report-agent-session --source cosmo:grok --agent grok --session "$session" --seq "$seq" >/dev/null 2>&1
exit 0
