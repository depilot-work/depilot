# task_012 — Fix "all managers" link to go to /app, not the landing page

**Priority:** Medium · **Effort:** XS · **Type:** UX fix

## Problem
The "← all managers" link on every manager deep page points at the app **root `/`**, which is the
marketing **landing** page (`src/app/page.tsx`, hero "Keep your stablecoins safe…") — not the
managers list. So "all managers" bounces the user out of the app onto marketing instead of back to
`/app` (`src/app/app/page.tsx` → `<ManagersHub>`, "Your managers"). The link's own comment says it
should go "back to the manager list", and the manager route error boundary
(`src/app/manager/[chainId]/[address]/error.tsx:23`) already links `href="/app"` labelled "All
managers" — so `/app` is the established, correct destination. The operators page's post-burn/
transfer redirects have the same wrong target.

## Do
- `src/components/BackLink.tsx` — change the link `href="/"` → `href="/app"`. This is the single
  shared component behind all 9 "← all managers" usages (manager portfolio/deposit/allocate/
  withdraw/operators + create), so one change fixes every instance. Text/layout unchanged.
- `src/app/manager/[chainId]/[address]/operators/page.tsx` — in the `burn.isConfirmed` and
  `xfer.isConfirmed` handlers, change `router.push("/")` → `router.push("/app")` so a burned/
  transferred manager returns to the managers list.
- Do NOT touch the legitimate landing links: `Header.tsx` logo, `Footer.tsx` "Home",
  `src/app/error.tsx`, `src/app/not-found.tsx`. `BackButton.tsx` (history-back) is unrelated.

## Acceptance
- Clicking "← all managers" from any manager page lands on `/app` ("Your managers"), not `/`.
- After a manager burn/transfer confirms, navigation lands on `/app`.
- `npm run lint` / `typecheck` / `test:run` (228) stay green; `next build` succeeds.
- Playwright visual suite stays 40/40 (href-only change — nothing visible changes; no snapshot
  regeneration).
