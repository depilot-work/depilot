# Code audit — stablelp-ui (Next.js 14 App Router)

> **SUPERSEDED — historical record, do not act on this file.**
> Written against Next.js 14.2 and ~9 271 lines. The app is now on Next 16.2 / React 19 at ~19 200
> lines, and this audit's headline findings ("ESLint is not configured", "No `error.tsx`/`loading.tsx`")
> were fixed by tasks 001 and 002. Kept because tasks 001–009 cite its section ids as their source.
> **The current audit is [`audit-2026-08.md`](audit-2026-08.md).**

Scope: the `stablelp-ui` frontend only (Next.js 14.2 App Router, wagmi v2 / viem v2 /
@tanstack/react-query, ~9,271 lines TS/TSX). Dimensions: structure, duplication, best-practice
compliance. **This is an assessment — no code was changed.** Fixes are proposed as a prioritized
backlog (§3) to be executed as separate tasks.

Severity = user/maintenance impact (High / Med / Low). Effort = S (< ½ day) / M (~1 day) / L (multi-day).

---

## 1. Executive summary

**Overall: solid, well-organized codebase with strong data/SEO layers, but leaky on two axes —
route resilience (no error/loading boundaries) and logic-in-components (untested, duplicated).**

Health snapshot:

| Area | State |
|---|---|
| Directory layout, naming, config placement | 🟢 Good — clear `app`/`components`/`hooks`/`lib`/`config` split |
| Metadata / SEO / OG / JSON-LD | 🟢 Excellent — `generateMetadata`, per-route OG images, structured data |
| Data layer (`lib/planner`, `lib/data`) | 🟢 Good — pure, well-tested (85% threshold) |
| Server RPC proxy + env handling | 🟢 Good — secrets server-only, public vars prefixed |
| Route boundaries (error/loading/not-found) | 🔴 **Absent everywhere** |
| Duplication (effects, decode, small components) | 🟠 Significant, concentrated in tx pages |
| Lint / quality gates | 🔴 **ESLint not configured; ~25 disable comments are inert** |
| Test coverage of hooks / app / components | 🔴 **~0** (thresholds only cover `lib`+`config`) |
| Client/server boundary + code-splitting | 🟠 Client-by-default, no `next/dynamic` |

**Top 5 themes** (biggest leverage):
1. **No route resilience** — 0 `error.tsx` / `loading.tsx` / `not-found.tsx`. One render throw = full white screen.
2. **ESLint is not actually configured** — `next lint` is wired but there is no config and `eslint-config-next` isn't a dependency, so the ~25 `eslint-disable` comments (18 of them `exhaustive-deps`) suppress rules that never run. Quality gate is a no-op.
3. **Logic lives in page components, not `lib/`** — ERC-20 Transfer decoding + USD math sit inside the 722-line allocate and 568-line withdraw pages, so they're duplicated *and* escape the (otherwise good) test coverage.
4. **Repeated patterns** — the `if (isConfirmed) {…}` effect (×10), `shortAddr` (×3), `useRetireManager`≈`useTransferManager`, idle/TVL reduces (×3), local `Field`/`Stat`/`PreviewRow`/`Notice`/back-link.
5. **Client-by-default + no code-splitting** — 55 `"use client"` files, `next/dynamic` used 0×; static/read-only pages ship as client bundles.

**Strengths worth preserving:** the `lib/planner` design (pure, decimal-safe bigint math, golden-tested), the server RPC proxy (`/api/rpc`), the SEO/metadata stack, and consistent design tokens.

---

## 2. Findings

### A. Structure & route boundaries

**A1 — No `error.tsx` / `loading.tsx` / `not-found.tsx` anywhere.** `find src/app` → 0 boundary files.
Every route renders loading/empty states inline and has no React error boundary. An uncaught throw
in any page (a bad `params`, a decode error, an undefined read during render) white-screens the whole
app instead of showing a scoped fallback. The transactional pages (allocate/withdraw/operators/
deposit) — the ones most likely to throw — have none.
*Impact:* resilience/UX. *Rec:* add a root `app/error.tsx` + `app/not-found.tsx`, and at least a
`app/manager/[chainId]/[address]/error.tsx` for the tx subtree; add `loading.tsx` where server data is
fetched (manager layout, pool/position). **Severity: High · Effort: S.**

**A2 — Logic embedded in page components instead of `lib/`.** `buildAllocResult`
(`allocate/page.tsx:87`) and `buildResult` (`withdraw/page.tsx:132`) do receipt fetching + Transfer
decoding inside the component; the allocate page also holds optimize glue and USD math. `lib/planner`
is pure and tested — this logic isn't, purely because of where it lives.
*Impact:* testability, reuse. *Rec:* extract to `src/lib/tx/` (see B2). **Severity: Med · Effort: M.**

**A3 — Client-by-default.** 55 files carry `"use client"` — all 22 hooks, ~all components, and even
`src/lib/analytics.ts` (a module, not a component — the directive is inert there). Read-only pages
`pool/[…]/page.tsx` and `position/[…]/page.tsx` fetch via client hooks even though the data comes from
your own `app/api/*` route handlers and could be fetched server-side and streamed. Static content
(`content/landing.ts`, `HowItWorks`, `Footer`) renders through client pages.
*Impact:* bundle size, TTFB, SEO of dynamic pages. *Rec:* server-render the read-only pages (fetch in
the Server Component, pass to a thin client island only where wallet interactivity is needed); drop the
`"use client"` from `lib/analytics.ts` (keep it in the calling component). **Severity: Med · Effort: M.**

### B. Duplication (DRY)

**B1 — `if (isConfirmed) {…}` post-tx effect, ~10 copies.** `create:46`, `deposit:41`, `allocate:73`,
`manager/page:60`, `withdraw:115` & `:121`, `operators:69` & `:75`, `CreateManagerModal:75`,
`DescriptorNotice:38` — each an ad-hoc `useEffect` keyed on a confirmation flag, each carrying
`// eslint-disable-line react-hooks/exhaustive-deps`.
*Rec:* a small `useOnConfirmed(flag, cb)` hook (or fold a callback into the write hooks). Removes the
copies **and** most of the exhaustive-deps disables (see C3). **Severity: Med · Effort: S.**

**B2 — ERC-20 Transfer-log decode duplicated.** `buildAllocResult` (`allocate/page.tsx:87`) ≈
`buildResult` (`withdraw/page.tsx:132`): same `getTransactionReceipt` → loop logs →
`decodeEventLog({ abi: erc20Abi })` → skip non-Transfer → accumulate `Record<address,bigint>`; only
the from/to direction differs.
*Rec:* one tested `decodeTransferFlows(receipt, { from?, to? })` in `src/lib/tx/transfers.ts`.
**Severity: Med · Effort: M.**

**B3 — `shortAddr` implemented 3×.** Canonical `src/lib/format.ts:3` (used ~20×), plus inline dupes in
`Header.tsx:11` (`short()`) and `server/managerMeta.ts:22` (`shortAddress`).
*Rec:* import the canonical one everywhere. **Severity: Low · Effort: S.**

**B4 — `useRetireManager` ≈ `useTransferManager`.** The two hooks differ only in the `transferFrom`
args (`[owner, DEAD, 1]` vs `[from, to, 1]`) and names. Retire *is* a transfer to a dead address.
*Rec:* one `useNftTransfer` hook; `retire = transfer(owner, DEAD_ADDRESS)`. **Severity: Low · Effort: S.**

**B5 — Repeated derivations & micro-components.**
- `isOwner` recomputed identically at `manager/page:44` and `operators:42`.
- Idle-USD reduce copied at `manager/page:80`, `ManagerCard:38`, `IdleSummary:27`; positions-TVL reduce
  at `manager/page:82` and `ManagerCard:40`; `avgDailyFees` reduce ×3 (`pool:44`, `PositionCard:41`,
  `position:51`).
- Local `Field` redefined in `CreateManagerModal:325`, `PositionCard:158`, `position:129`, `pool:151`;
  local `Stat` ×2; `PreviewRow` ×2 (`allocate:669`, `withdraw:477`); a local `Notice` in `create:299`
  despite `components/ui/Notice.tsx`; the `← all managers` back-link hard-coded inline in 5 pages while
  `components/BackButton.tsx` exists and is used in only one.
*Rec:* shared `lib/valuation.ts` (idle/tvl/apr helpers), shared `components/ui` for `Field`/`Stat`/
`PreviewRow`/back-link; delete local re-defs. **Severity: Med · Effort: M.**

**B6 — `useManagerInfo` + `usePortfolio` fetched together in 6 places** (all manager subpages +
`ManagerCard`). *Rec:* a composed `useManagerView()` returning both + derived `isOwner`/`tvl`.
**Severity: Low · Effort: S.**

### C. Next.js / React best practices

**C1 — ESLint is not configured.** No `.eslintrc*` / `eslint.config.*`; `eslint-config-next` is not in
`package.json`; `next.config.mjs` sets no `eslint.ignoreDuringBuilds`. `npm run lint` (`next lint`)
therefore drops into the interactive "set up ESLint" prompt and never runs in CI. Consequently the
~25 `eslint-disable` comments suppress rules **that don't execute** — the quality gate is a no-op.
*Rec:* add `eslint-config-next` + a config extending `next/core-web-vitals`, run it in CI (the GitLab
job), then re-evaluate each existing disable. **Severity: High · Effort: S.**

**C2 — `<img>` instead of `next/image`, 9 usages**, each with `eslint-disable @next/next/no-img-element`
(`page.tsx:57` chain logos, `manager/page:101` NFT, `TokenIcon`, `Header`, `NetworkSelector`,
`ManagerCard`, `ManagerNft`). Some are legitimately raw (on-chain data-URI SVG NFT; CDN token icons
with `onError` fallback that `next/image` complicates). *Rec:* convert the static local assets
(chain logos, envelop.svg) to `next/image`; keep + document the data-URI/CDN-fallback ones.
**Severity: Low · Effort: S.**

**C3 — 18 `react-hooks/exhaustive-deps` disables** — concentrated in allocate (5), withdraw (5),
operators (2), manager/page (2), plus create/deposit/CreateManagerModal/DescriptorNotice. This is the
single most repeated smell: effects are silenced rather than restructured. Most disappear once B1
(confirmation hook) and A2/B2 (extract decode) land. *Rec:* treat the disable count as a burn-down
metric after B1/B2. **Severity: Med · Effort: M** (mostly falls out of B1/B2).

**C4 — `useSearchParams()` without `<Suspense>`** at `withdraw/page.tsx:41`. Note: this does **not**
currently error the build because `/manager/[…]` is already a dynamic (`ƒ`) route, so there's no
static-render bailout. It's still the documented pattern to wrap it, and it keeps the page portable if
the route ever becomes static. *Rec:* wrap the reader in a `<Suspense>` island. **Severity: Low · Effort: S.**

**C5 — `next/dynamic` used 0×.** No route-level or heavy-component code-splitting (the 722-line
allocate page, `CreateManagerModal`, wagmi connectors all land in the initial client bundle).
*Rec:* `dynamic()` the create modal and the heavy tx pages' sub-trees; see E1. **Severity: Med · Effort: M.**

**C6 — `as any` in log decoding, 6×** (`lib/data/operators.ts:39-40`, `lib/data/managers.ts:49-52`)
for untyped event-arg extraction. *Rec:* type via viem `parseAbiItem` + `decodeEventLog` generics, or a
narrow typed helper. **Severity: Low · Effort: S.**

### D. Testing & quality gates

**D1 — Coverage thresholds cover only `src/lib/**` + `config/**`** (`vitest.config.ts:22`, 85%
lines/functions). `src/hooks/**` and `src/app/**` have **zero tests and are not in the coverage set**;
`src/components/**` has 3 tests (`CopyButton`, `Notice`, `Toast`). The heaviest logic (decode, allocate
math, optimize wiring) lives in page components and is therefore untested by construction.
*Rec:* extract logic to `lib/` (A2/B2) so it enters the existing threshold; optionally add
component/hook tests via the already-installed `@testing-library/react`. **Severity: Med · Effort: M.**

### E. Performance

**E1 — Bloated initial client bundle.** Everything is client, nothing is split (C5), and read-only
pages don't server-render (A3). *Rec (combined):* (a) server-render `pool`/`position`/landing; (b)
`next/dynamic` the create modal + tx sub-trees; (c) `next/image` for static assets. Measure with
`next build` route sizes before/after. **Severity: Med · Effort: M–L.**

### F. Reliability / other (light)

**F1 — Silent error swallowing in decode** (`catch { /* non-Transfer */ }`, and receipt-fetch failures
that `router.push` away or drop results). Combined with A1 (no error boundary), failures degrade
opaquely. *Rec:* surface a toast/notice on receipt-decode failure; keep the per-log try/catch (that
one is correct — non-Transfer logs are expected). **Severity: Low · Effort: S.**

**F2 — Strengths (keep):** server RPC proxy keeps keys off the client; `NEXT_PUBLIC_*` discipline;
pure tested planner; SEO/OG stack. No `console.log` debug leftovers (0). No `dangerouslySetInnerHTML`
except the controlled JSON-LD.

### G. God components

`allocate/page.tsx` (722), `withdraw/page.tsx` (568), `CreateManagerModal.tsx` (397) mix on-chain
decode, USD math, and 3–5 local presentational sub-components in one client file — the same files that
concentrate the exhaustive-deps disables (C3) and escape coverage (D1). *Rec:* split into
`components/manager/<Row|Preview|Result>.tsx` + `lib/tx` + `hooks`. **Severity: Med · Effort: L.**

---

## 3. Prioritized backlog

**Quick wins (S — high value, low risk):**
1. **Add ESLint config + CI lint** (C1). Unblocks every other lint signal. → `task: eslint-setup`
2. **Route boundaries** — `app/error.tsx`, `app/not-found.tsx`, manager-subtree `error.tsx`, `loading.tsx` (A1). → `task: route-boundaries`
3. **`useOnConfirmed` hook** — dedupe the ×10 effect + kill most exhaustive-deps disables (B1/C3). → `task: on-confirmed-hook`
4. **Single `shortAddr`** (B3) + **merge NFT-transfer hooks** (B4) + **wrap `useSearchParams` in Suspense** (C4). → `task: dedup-small`

**Structural (M):**
5. **Extract tx-decode to `lib/tx/transfers.ts` + tests** (A2/B2/D1). → `task: extract-tx-decode`
6. **Shared valuation helpers + shared ui micro-components** (B5), composed `useManagerView` (B6). → `task: shared-valuation-ui`
7. **Type the log decoders** (C6); **`next/image` for static assets** (C2). → `task: types-and-images`

**Larger refactors (L):**
8. **Split allocate/withdraw/CreateManagerModal** into components + hooks + lib (G). → `task: split-tx-pages`
9. **Server-render read-only pages + `next/dynamic` code-split** (A3/C5/E1), measure bundle. → `task: rsc-and-splitting`

Suggested order: 1 → 2 → 3 → 4 (quick wins clear the noise), then 5 → 6 (unlock tests), then 8 → 9.
Each maps cleanly to a `tasks/task_NNN.md` in the repo's workflow.

---

## 4. Appendix — metrics

- Lines (TS/TSX in `src`): **9,271**. Largest: allocate 722, withdraw 568, CreateManagerModal 397,
  create 301, `lib/data/pools.ts` 283, operators 260, manager/page 205.
- `"use client"` files: **55**. `next/dynamic`: **0**.
- `eslint-disable react-hooks/exhaustive-deps`: **18**. Total `eslint-disable` (incl. no-img-element): ~25.
- `<img>` usages: **9**. `as any`: **6**. `console.log`: **0**.
- Route boundaries (`error`/`loading`/`not-found`): **0**.
- ESLint config: **none**; `eslint-config-next`: **not a dependency**; `next.config.mjs` eslint/ts ignore: **none**.
- Test files: 16. Coverage `include`: `src/lib/**`, `config/**` only (threshold 85% lines/functions);
  `hooks/**`, `app/**` untracked.
- Routes: `/`, `/app`, `/create`, `/manager/[chainId]/[address]`(+allocate/deposit/withdraw/operators),
  `/pool/[chainId]/[poolId]`, `/position/[chainId]/[manager]/[salt]`; API: `api/rpc`, `api/pools`, `api/pool`.
