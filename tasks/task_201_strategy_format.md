# task_201 — strategy format v1: schema, loader, hash pin, two defaults

Stage 1 of the LP agent scheme (2026-10-25). The format and the v1 dictionaries were accepted by the
owner as on the scheme page (section «Формат стратегии»).

## What a strategy is
A directory with `strategy.json` (machine part) and `STRATEGY.md` (≤ 8 KB guidance for a model, treated
as data). No executable code. Fields: `id`, `version`, `publisher`, `requires` (`envelop-mcp-lp` semver
range, manager types), `appliesTo`, `objective` (`kind` enum + text), `signals` (each `mode: rule|judge`,
params as `{default,min,max}`, `source: local|envelop-signals`), `actions`, `width` and `economics`
params, `budget`, `escalate`, `guidance`.

Signals v1: `out_of_range`, `width_off_target`, `idle_above`, `fees_over_gas`, `recenter_churn`,
`apr_gap`, `oracle_stale`, `heartbeat`. Actions v1: `recenter`, `allocate_idle`, `reinvest`, `claim`,
`move` (behind a flag and task_197), `notify`, `hold`.

## What to do
1. `mcp/strategy/schema.ts` (zod) + `loader.ts`: load a directory or a bundled id, sha256 over both files,
   check `requires` against the package version and the manager type, apply the user's `set` overrides
   clamped to `[min,max]`, budget = per-field minimum of strategy and user.
2. User config `~/.config/envelop-mcp-lp/autopilot.json` (schema in `mcp/engine/config.ts`): per manager
   `strategy` (id or path), `sha256` pin (a mismatch refuses to run), `set`, mode `propose|live`, brain,
   notifications.
3. Bundled defaults `mcp/strategies/envelop/follow-price/` (Volatile) and `envelop/compound` (Stable) with
   the numbers from the scheme page.

## Done when
- Tests: both defaults parse; hash mismatch refuses; out-of-range `set` clamps; unknown signal/action
  refused; `requires` refuses an older package and the wrong manager type; STRATEGY.md over 8 KB refused.
