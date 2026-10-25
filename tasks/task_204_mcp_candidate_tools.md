# task_204 — MCP tools for a session as the brain

Stage 2 of the LP agent scheme (2026-10-25). Depends on 202.

## What to do
New tools on the local `envelop-mcp-lp`:
- `get_brief` — managers, positions, signals and the strategy in effect, compact;
- `list_candidates` — the engine's candidates with economics and a `candidateId` (a spec hash, not an
  intent — intents expire in ~1 min on Arbitrum);
- `execute_candidate(candidateId)` — rebuilds the candidate from its spec, re-simulates, checks the
  persistent budget under the cross-process lock, sends; refuses a candidate the engine no longer
  produces;
- `get_journal(cursor?)` — events after a `seq`; `get_budget` — what is left today.
The journal file is what a session tails with Monitor (task_205).

## Done when
- Tests: candidate id stable for the same spec; execute refuses a stale/unknown id; budget shared with the
  executor.
