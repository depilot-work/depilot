# task_005 — Extract ERC-20 Transfer-flow decoding to lib + tests

**Priority:** Med · **Effort:** M · **Audit:** A2 / B2 / D1 (`docs/audit-nextjs.md`)

## Problem
`buildAllocResult` (`allocate/page.tsx:87`) and `buildResult` (`withdraw/page.tsx:132`) are near-
identical: `getTransactionReceipt` → loop logs → `decodeEventLog({ abi: erc20Abi })` → skip non-Transfer
→ accumulate `Record<address,bigint>`; only the from/to direction differs. This decode logic lives in
page components, so it's duplicated *and* untested (coverage only covers `lib/`).

## Do
- Add `src/lib/tx/transfers.ts` with a pure `decodeTransferFlows(logs, { from?, to? })` (and a thin
  `receiptFlows(client, hash, filters)` wrapper) returning per-token in/out flows.
- Replace both page functions with calls to it.
- Add `src/lib/tx/transfers.test.ts` (it now falls under the 85% coverage threshold).

## Acceptance
- Allocate/withdraw post-tx breakdowns unchanged.
- New unit tests cover Transfer filtering + direction + accumulation; coverage stays ≥ threshold.
