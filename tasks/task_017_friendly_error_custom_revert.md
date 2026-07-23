# task_017 — Surface decoded custom-error names ("Something went wrong" fix)

Report: after Allocate, the UI showed a generic "Something went wrong. Please try again." even though
the real revert was `NotAuthorized()` (the connected wallet wasn't the manager owner/operator).

## Root cause
`friendlyError` matched its patterns only against the error's top-level `message`/`shortMessage`, which
for a **custom-error revert** is just *"The contract function reverted."* — the decoded name
(`NotAuthorized`, `MinLiquidityNotMet`, `RangeMismatch`, …) lives deeper, on the nested viem
`ContractFunctionRevertedError` cause (`cause.data.errorName`) / `metaMessages`. So no pattern matched
and every custom revert fell through to the generic fallback.

## Fix
Walk the whole error tree (`collectText`) — gathering `message`/`shortMessage`/`reason`/`signature`/
`errorName`/`name`, `data.errorName`, `metaMessages`, and recursively `cause` — then run the matchers
against the combined text. Also added mappings for `RangeMismatch`, `SaltCollision`, `SwapMinOut`,
`PoolLiquidityBelowMin`, `PoolUninitialized`, `ExceedsAmount0/1Max`, `NoLegs`, `NotOwnerNFT`, and made
the auth message actionable ("connect the owner or an operator wallet").

Note: the allocate leg itself was valid — every path (top-up, open-new, Optimize batch) simulates OK
from the owner on Arbitrum; the failure was purely authorization + a misleading message.

Files: `src/lib/errors.ts`, `src/lib/errors.test.ts`.
