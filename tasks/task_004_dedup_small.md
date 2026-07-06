# task_004 — Small dedups: shortAddr, NFT-transfer hooks, Suspense

**Priority:** Med · **Effort:** S · **Audit:** B3 / B4 / C4 (`docs/audit-nextjs.md`)

## Problem (three quick, independent cleanups)
- **B3** — `shortAddr` implemented 3×: canonical `src/lib/format.ts:3`, plus inline `short()` in
  `Header.tsx:11` and `shortAddress` in `server/managerMeta.ts:22`.
- **B4** — `useRetireManager` ≈ `useTransferManager`: differ only in `transferFrom` args
  (`[owner, DEAD, 1]` vs `[from, to, 1]`). Retire is a transfer to a dead address.
- **C4** — `withdraw/page.tsx:41` calls `useSearchParams()` without a `<Suspense>` boundary (doesn't
  break the build today since the route is dynamic, but it's the documented pattern).

## Do
- Import the canonical `shortAddr` in `Header` and `managerMeta`; delete the inline dupes.
- Merge into one `useNftTransfer(manager, chainId)` exposing `transfer(from, to)`; derive
  `retire = () => transfer(owner, DEAD_ADDRESS)`. Update `operators/page.tsx` call sites.
- Wrap the `useSearchParams` reader in `withdraw/page.tsx` in a `<Suspense>` island.

## Acceptance
- One `shortAddr`, one NFT-transfer hook; burn + transfer still work. `typecheck` + tests green.
