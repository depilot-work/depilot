# task_006 — Shared valuation helpers + shared UI micro-components + useManagerView

**Priority:** Med · **Effort:** M · **Audit:** B5 / B6 (`docs/audit-nextjs.md`)

## Problem
- Idle-USD reduce copied at `manager/page:80`, `ManagerCard:38`, `IdleSummary:27`; positions-TVL reduce
  at `manager/page:82` & `ManagerCard:40`; `avgDailyFees` reduce ×3 (`pool:44`, `PositionCard:41`,
  `position:51`).
- `isOwner` recomputed at `manager/page:44` & `operators:42`.
- Local micro-components redefined: `Field` (×4), `Stat` (×2), `PreviewRow` (×2), a local `Notice` in
  `create:299` (despite `components/ui/Notice.tsx`), and the `← all managers` back-link inline in 5
  pages while `components/BackButton.tsx` exists.
- `useManagerInfo` + `usePortfolio` fetched together in 6 places.

## Do
- `src/lib/valuation.ts`: `idleUsd(info, metas)`, `positionsTvl(positions, metas)`, `avgDailyFees(days)`.
- Promote `Field`, `Stat`, `PreviewRow` into `components/ui`; use `BackButton` everywhere; delete local re-defs.
- `src/hooks/useManagerView.ts`: returns `{ info, positions, isOwner, idleUsd, tvl }` (composes the two reads).

## Acceptance
- No duplicate reduce/`isOwner`/micro-component definitions; pages consume the shared helpers/hook.
- `typecheck` + tests green; valuation helpers unit-tested.
