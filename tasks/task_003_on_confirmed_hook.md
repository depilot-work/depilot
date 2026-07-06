# task_003 — Dedupe the post-tx confirmation effect (`useOnConfirmed`)

**Priority:** High · **Effort:** S · **Audit:** B1 / C3 (`docs/audit-nextjs.md`)

## Problem
The `useEffect(() => { if (isConfirmed) {…} }, [isConfirmed])` pattern is copied ~10×
(`create/page.tsx:46`, `deposit:41`, `allocate:73`, `manager/page:60`, `withdraw:115` & `:121`,
`operators:69` & `:75`, `CreateManagerModal:75`, `DescriptorNotice:38`), each carrying an
`eslint-disable react-hooks/exhaustive-deps` (18 such disables total, mostly from this).

## Do
- Add `src/hooks/useOnConfirmed.ts`: `useOnConfirmed(flag: boolean, cb: () => void)` that fires `cb`
  once on the false→true edge (ref-guarded, deps handled internally — no disable needed at call sites).
- Replace the ~10 hand-rolled effects with it; delete the paired `eslint-disable` comments.

## Acceptance
- All 10 call sites use `useOnConfirmed`; behavior unchanged (toast/redirect/refetch/track fire once).
- `exhaustive-deps` disable count drops substantially (track vs task_001 baseline).
- `npm run typecheck` + tests green.
