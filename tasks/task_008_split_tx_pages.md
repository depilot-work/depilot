# task_008 — Split the god components (allocate / withdraw / CreateManagerModal)

**Priority:** Med · **Effort:** L · **Audit:** G (`docs/audit-nextjs.md`)

## Problem
`allocate/page.tsx` (722), `withdraw/page.tsx` (568), and `CreateManagerModal.tsx` (397) each mix
on-chain decode, USD math, and 3–5 local presentational sub-components in one client file. These are the
same files that concentrate the `exhaustive-deps` disables (C3) and escape test coverage (D1).

## Do (depends on task_003 + task_005 landing first)
- Extract presentational sub-components to `src/components/manager/`:
  allocate → `AllocRow`, `AllocPreview`, `AllocResult`; withdraw → `WithdrawRow`/`DestCard`/`SourceRow`/
  `WithdrawResult`; keep them dumb (props in, no on-chain reads).
- Move orchestration into hooks (`useAllocateFlow`, `useWithdrawFlow`) that own the step machine + the
  extracted `lib/tx` decode (task_005) and `useOnConfirmed` (task_003).
- Target: each `page.tsx` becomes thin composition (< ~200 lines).

## Acceptance
- allocate/withdraw pages < ~200 lines; sub-components + flow hooks are separately unit/component-testable.
- No behavior change (Optimize, Advanced, Execute, Withdraw-all, previews, guards all work); tests green.
