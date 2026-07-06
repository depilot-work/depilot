# task_002 — Add route error/loading/not-found boundaries

**Priority:** High · **Effort:** S · **Audit:** A1 (`docs/audit-nextjs.md`)

## Problem
There are **zero** `error.tsx` / `loading.tsx` / `not-found.tsx` files anywhere in `src/app`. Any
uncaught throw during render (bad `params`, decode error, undefined read) white-screens the whole app.
The transactional pages (allocate/withdraw/operators/deposit) — the most likely to throw — have no
scoped fallback.

## Do
- `src/app/error.tsx` (client) — root error boundary with a reset button + friendly message.
- `src/app/not-found.tsx` — 404 page in the site shell.
- `src/app/manager/[chainId]/[address]/error.tsx` — scoped boundary for the tx subtree.
- `loading.tsx` where server data is fetched (manager layout, `pool`, `position`) — a lightweight skeleton.
- Reuse `components/ui/Notice.tsx` and the design tokens; keep them Server/Client-correct
  (`error.tsx` must be a Client Component).

## Acceptance
- Throwing in a manager subpage shows the scoped boundary, not a white screen; "reset" recovers.
- Unknown route renders the styled 404 within the header/footer shell.
