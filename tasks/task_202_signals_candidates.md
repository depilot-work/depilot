# task_202 — signals and candidates

Stage 1 of the LP agent scheme (2026-10-25). Depends on 199 (USD), 200 (store), 201 (strategy).

## What to do
`mcp/engine/signals.ts` and `candidates.ts`, pure where possible (inputs read by the caller):
- tick sampling per pool each tick into the store; σ of hourly log-returns over `volWindowHours`;
  target width = `2·sigmas·σ_h·√horizonHours`, at least `minSpacings` spacings, at most `maxPct`; no
  narrowing until one day of samples;
- `out_of_range` with hysteresis and dwell (today's `decideRecenter`); `width_off_target`
  (`ratioAbove`/`ratioBelow` against the target); `idle_above` (USD); `fees_over_gas`; `recenter_churn`
  (judge); `oracle_stale`; `heartbeat` (judge); `apr_gap` (input only, move is off);
- candidates with economics: `recenter` (to the target width, centred on the oracle reference, so the
  operator's `maxMidOffsetBps` check passes), `allocate_idle` (only onto a position on the reference,
  else recenter first — `operator_position_off_reference`), `reinvest`, `move` behind a flag that also
  needs task_197's idle-leg accounting;
- payback from the position's own fees (insight history), scaled by width, against gas from insight
  (199); cooldowns and budget from the store (200).

## Done when
- Unit tests per signal and per candidate, including the 24.10 refusal (operator mid off reference) as a
  regression: a recenter candidate must be centred on the reference tick.
