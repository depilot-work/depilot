# task_188 — take a reopened salt's openings from the Envelop index (`lives`)

## Symptom
task_184 split a reopened salt at the live position's `openedAt`, but the Envelop index gave it
nothing to cut with:
- one `entry` per salt — the deposits of every opening summed. task_184 had to drop it, so a reopened
  position on 42161/8453 showed no IL and no % a year;
- events without block times on chains with no `chain_time` (130, 8453), so the time cut did nothing
  there.

## Cause
The index answered per salt. apiservice task 012 (`envelop/oracle/apiservice`, `codex/tasks/012_task.md`)
added `lives`: the salt's openings oldest first, each with `opened_*`, `closed_*`, `pool_id`, its own
`entry_amount0/1` and `lifetime_fees0/1`. It folds `lp_positions.liquidity_delta` per transaction,
so it needs no block times. `lives = null` means the index could not cut the salt.

## What was done
- `positionHistoryOracle.ts`: `OraclePosition.lives?: OracleLife[]`, parsed field by field. One
  malformed opening drops the whole list: a list with a hole would cut the fees in the wrong place.
  `null` and an older API without the field both mean absent.
- `positionHistoryApi.ts`: `PositionHistory.lives` (amounts as bigint; an entry only with both legs).
- `insight/sources/entryFill.ts`: when the oracle fills the index's missing entry, it now carries
  `lives` along. The Graph path has no amounts to cut with. Hosted MCP `get_position_history`
  therefore returns `lives` too.
- `historyLives.ts`, `splitLives`: if the index's last opening is still open, the current opening
  gets **its** entry and fees from it, and earlier openings get the remainder. Otherwise (no
  `lives`, or the index has not yet seen the reopening) the task_184 time cut applies.
- Skill 4.4.1: `SKILL.md` and `references/tools.md` describe `lives[]`;
  `public/skills/envelop-mcp-lp-4.4.1.zip.sha256`.

## Tests
- `positionHistoryOracle.test.ts`: openings mapped, open vs closed, one unknown leg → no entry, `null`
  / missing field → absent, a malformed opening drops the list.
- `insight/sources/entryFill.test.ts`: the oracle's `lives` ride along with the filled entry.
- `historyLives.test.ts`: the current opening's entry and fees come from the index; works without
  block times; an unknown entry stays unknown; one opening → record as is; index behind the chain →
  time cut.
