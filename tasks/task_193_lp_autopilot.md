# task_193 — LP autopilot for the owner's managers

## Request
Owner `0xB72993Eb…93B2` asked for regular background monitoring of the four v2.2 managers deployed on
2026-10-21/22, goal: maximum fees, mode: **full autopilot** (recenter, reinvest and move done by the bot).

| Chain | Manager | Type |
|---|---|---|
| 1 | `0x66607df8a51965c7c2fc7dda8bef1b8b95c85991` | volatile |
| 1 | `0x8330c4bfb80a4016246ece8120668aae230577d0` | stable |
| 130 | `0x7ea5c83ed739316d9870a92e1f6012e2742e6c9a` | volatile |
| 42161 | `0xd9c9b719a2ce51ac71996109c6f08d3e37597de8` | volatile |

Our operator `0xD5228C948036eBe777b95f0124548882cbEF05d2` is set on all four, each has a price oracle.

## Design (stack-advisor, 2026-10-22)
A deterministic bot, no LLM in the execution loop: `mcp/autopilot.ts`, a systemd user timer on the
host that holds the operator keystore (every 10 min). It reuses the MCP's Reader / Writer / policy, so a
transaction is built, simulated and re-simulated exactly as `execute_*` does. Rejected: headless Claude
(not reproducible for signing), moving the key to the public prod box.

Rules (`mcp/autopilot.decide.ts`, pure, unit-tested):
- recenter (volatile): out of range ≥ 45 min, ≥ 10 % of the width past the edge, 3 d of fees at the
  pool's 24h APR ≥ 2× gas; cooldown 4 h, ≤ 3 per position per day;
- reinvest (stable): fees ≥ 5× gas, once a day at most;
- move (volatile, in-range positions only): candidate from the hosted `suggest_move`; destination beat
  the current pool by ≥ 5 pts in each of the last 3 APR samples (one per ≥ 20 h — APR is 24h only),
  7 d of gain ≥ 3× (gas + half the value × (swap fee + 0.1 % impact)); cooldown 5 d per position, 1 move
  per manager per day.

Guards: dry-run mode; ops/manager/day (10); gas ceiling per chain (gwei) and gas budget (USD/day);
circuit breaker after 2 failed sends in a row (manager frozen until cleared); stop file; persistent
state (`PolicyGuard`'s ops/hour is in memory and resets per run). Telegram: every send and failure,
repeating notes throttled to 6 h, a daily summary. A failed run is reported by the wrapper.

## Files
- `mcp/autopilot.ts` — the pass; `mcp/autopilot.decide.ts` (+ test) — rules; `mcp/autopilot.state.ts` —
  settings schema and state file.
- `mcp/autopilot-systemd/` — `lp-autopilot.service`, `.timer`, `run-autopilot.sh`, `autopilot.example.json`.
- Not in the npm package (`files` in `mcp/package.json`).

## Verified
- 17 rule tests.
- Dry run against the four managers: 30 positions, all in range, ≈ $172 in positions; APR samples
  recorded (42161 top pool 185 %, 1: 48 %, 130: 15 %).
- `proposeRecenter` (autoBalance) and `proposeClaimFees` simulate as our operator on 42161
  (≈ 492k / 171k gas).

## Expectations
The positions are small (≈ $1–4 each on the volatile managers). On Ethereum a recenter costs more
than days of fees of such a position, so the bot will mostly hold there; on Arbitrum/Unichain gas is
cents and it acts. A move needs three daily samples, so the earliest is ~2 days after start.

## Not done
- Compounding fees of an in-range volatile position (claim → allocate): recenter and move compound.
- Allocating idle balances.
- External dead-man check of the heartbeat (state file) — the daily summary going silent is the signal
  for now; lp_monitor still alerts out-of-range positions independently.
