# task_009 — Server-render read-only pages + code-splitting

**Priority:** Med · **Effort:** L · **Audit:** A3 / C5 / E1 (`docs/audit-nextjs.md`)

## Problem
Client-by-default (55 `"use client"` files) and **zero** `next/dynamic` usage → the whole tree,
including wagmi connectors and the 722-line allocate page, ships in the initial client bundle.
Read-only pages (`pool/[…]`, `position/[…]`) fetch via client hooks even though the data comes from the
app's own `app/api/*` route handlers and could be server-rendered/streamed. Static content
(landing/HowItWorks/Footer) renders through client pages.

## Do
- Server-render the read-only pages: fetch in the Server Component (reuse the `app/api/*` logic or the
  server viem client from `lib/server`), pass data to a thin client island only where wallet
  interactivity is needed.
- `next/dynamic` the `CreateManagerModal` and the heavy tx sub-trees (after task_008).
- Drop the inert `"use client"` from `src/lib/analytics.ts` (keep the directive in the calling component).
- Measure route sizes with `next build` before/after; record the delta in the PR.

## Acceptance
- `pool`/`position`/landing render as Server Components (verify no wallet hooks in the server tree).
- Initial JS for `/`, `/app`, and the tx pages drops measurably (before/after `next build` sizes in the PR).
