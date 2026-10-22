#!/usr/bin/env bash
# One autopilot pass (task_193), started by lp-autopilot.service. Same environment as the MCP launcher:
# node 20 from nvm, the *_RPC_URL lines of stablelp-ui/.env, the operator config of the interactive MCP
# (one whitelist for both). A non-zero exit is reported to Telegram here, because a unit that fails
# quietly is how a bot stops without anyone noticing.
set -uo pipefail

APP="${AUTOPILOT_APP:-$HOME/lp-autopilot/stablelp-ui}"
RPC_ENV="${AUTOPILOT_RPC_ENV:-$HOME/codex-work/ev2/stablelp-ui/.env}"
export MCP_CONFIG="${MCP_CONFIG:-$HOME/codex-work/ev2/stablelp-ui/mcp/envelop-mcp-lp.json}"
export AUTOPILOT_CONFIG="${AUTOPILOT_CONFIG:-$HOME/.config/envelop-mcp-lp/autopilot.json}"
export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"
TG_ENV="${AUTOPILOT_TG_ENV:-$HOME/monitor/telegram.env}"

set -a
# shellcheck disable=SC1090
. <(grep -E '^[A-Z0-9_]+_RPC_URL=' "$RPC_ENV")
set +a

cd "$APP/mcp" || exit 1
out="$(./node_modules/.bin/tsx --tsconfig ./tsconfig.json autopilot.ts "$@" 2>&1)"
code=$?
printf '%s\n' "$out"
if [ "$code" -ne 0 ] && [ -f "$TG_ENV" ]; then
  # shellcheck disable=SC1090
  . "$TG_ENV"
  if [ -n "${TG_TOKEN:-}" ] && [ -n "${TG_CHAT:-}" ]; then
    curl -s --max-time 20 "https://api.telegram.org/bot${TG_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TG_CHAT}" \
      --data-urlencode "text=❌ LP autopilot run failed (exit ${code}) on $(hostname):
$(printf '%s' "$out" | tail -c 1500)" >/dev/null 2>&1
  fi
fi
exit "$code"
