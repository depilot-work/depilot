# task_200 — engine persistence: journal, budget, key lock, persistent PolicyGuard

Stage 1 of the LP agent scheme (2026-10-25).

## Symptom
Two processes are about to sign with the same operator key: the stdio MCP server (an interactive
session calling `execute_candidate`, task_204) and the executor `envelop-mcp-lp run` (task_203). Today
every limit lives in process memory:
- `PolicyGuard.opTimestamps` (`mcp/policy.ts:20`) — `maxOpsPerHour` resets with each process, so a
  timer-started run never sees the previous run's ops;
- intents (`mcp/intents.ts:53`) — a `Map`;
- `Writer.serialize` (`mcp/write.ts`) — per process, so two processes can send at once (nonce clash,
  double-spent budget).
The task_193 bot keeps its own `state.json`, readable by nobody else.

## What to do
`mcp/engine/` (library inside the same package):
1. `store.ts` — a state directory (default `~/.local/state/envelop-mcp-lp/`, `%LOCALAPPDATA%` on
   Windows, overridable): `budget.json` (ops per manager, gas USD per chain, the policy ops/hour window),
   `samples/<chainId>.json` (pool tick samples for volatility), `journal.jsonl` (append-only events with a
   monotonic `seq`; the Monitor/`get_journal` cursor), atomic write-then-rename, rotation.
2. `lock.ts` — a cross-process lock around "re-simulate → record → send": lock file created exclusively,
   holder pid + host + time, stale when the pid is gone or past a hard age.
3. `PolicyGuard` takes an optional persistent op window; the server and the executor both pass the
   store's, so `maxOpsPerHour` holds across processes and restarts. Without a store it behaves as today.
4. `Writer.execute` takes the cross-process lock when the runtime has one.

## Done when
- Tests: lock exclusion and stale recovery, journal seq monotonic across two writers, budget window
  across reloads, policy window shared by two guards on one store.
