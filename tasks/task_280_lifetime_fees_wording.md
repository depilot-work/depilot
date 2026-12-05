# task_280 — skill: `lifetimeFees` are collected fees, not everything earned

Issue: https://gitlab.com/envelop/protocol-v2/stablelp-ui/-/work_items/1

## Symptom

Manager `42161/0x5BADE790684B189febCDb4f097139CC3A1d78918`: `insight/get_position_history` returns
`lifetimeFees` smaller than the position's current uncollected fees. An agent read the skill
(`references/tools.md`: "what the position has **earned since it opened**") and reported this as
a data error.

## Evidence

`GET https://api.envelop.is/v2/managers/42161/0x5BADE…8918/history` on 2026-12-05: one position
(salt `0x501aecf1…`) with three `fees` events, token 0: 4458945335974585 + 3082595032358670 +
142553726215642 = 7684094094548897, which is `lifetime_fees0` exactly. The same holds for token 1. Lifetime
is the sum of collections; the current uncollected fees are not in it.

The site was right all along: `PositionCard` / `realisedYield` show earned = unclaimed + collected
(lifetime). The fault was the wording only.

## Cause

`tools.md`, `SKILL.md` and the `get_position_history` description in `insight/server.ts` said "earned
since opening" / "lifetime fees". That reads as everything earned, so it must be at least the uncollected
part.

## Done

- `tools.md`: lifetime = sum of `fees` events, without the current uncollected `fees0/1`, total earned
  is lifetime + uncollected, and lifetime < uncollected is normal.
- `SKILL.md`: the same in the history section; skill 4.11.1 → 4.11.2.
- `insight/server.ts`: the tool description says "fees collected since it opened (current uncollected
  fees are not included)".
- `mcp/CHANGELOG.md`: Unreleased entry.

No data or code path changed.
