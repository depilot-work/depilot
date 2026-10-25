# task_203 — executor `envelop-mcp-lp run`, brain A, Telegram, install

Stage 1 of the LP agent scheme (2026-10-25). Depends on 202.

## What to do
- `envelop-mcp-lp run [--once] [--config …]`: one pass (or a loop) over the managers of the user's
  autopilot config: read → signals → candidates → brain → execute through the MCP Writer
  (propose → simulate → execute) under the cross-process lock and the persistent budget, journal every
  decision. Modes: `propose` (decide and simulate, never send) and `live`.
- Brain A = the strategy's rules. A `judge` signal (recenter churn, heartbeat) becomes a `notify`
  event in the journal and, in A, the safe default (hold).
- Telegram notifier (optional): token/chat from a file or env, never printed; sends, failures, daily
  summary; repeating notes throttled.
- `envelop-mcp-lp autopilot install|uninstall|status`: systemd --user service + timer (Linux), launchd
  plist (macOS), `schtasks` (Windows); prints what it writes.
- Keystore password chosen by the user: OS keychain where a CLI exists (`secret-tool`, `security`),
  a 0600 file, or no password with explicit consent (`--no-password-i-understand`).
- Stop file and circuit breaker as in the task_193 bot.

## Done when
- Tests for the pass with a fake runtime (decide, journal, budget, breaker, propose mode never sends),
  for unit file generation, and for password resolution order.
