# task_054 — One create flow, not three

## Why

task_053 gave the landing two product CTAs and pointed them at `/create` and `/create/volatile`.
The reaction was immediate and correct: those pages duplicate the wizard the app actually uses.

They do, and it is on the record. `docs/audit-2026-08.md` §1.5 files it as "the create flow exists
three times, and the copies gate the submit differently". `tasks/task_031_pool_picker_tvl_apr_window.md:10-13`
calls `CreateManagerModal` "the live create flow, opened from ManagersHub" and the routes "the older
`/create` and `/create/volatile` pages". Commit `82d8d3a` ("Collapse the create flow… #45") merged the
two *pages* with each other and said out loud that the modal was being left alone because folding it
in "would mean bending the shared pieces around a third layout". That debt is now due: the marketing
page's two most product-specific buttons were sending people to the flow the app itself doesn't use,
and a cold click landed on a bare `<Notice>Connect a wallet to create a manager.</Notice>`.

The decision: **the modal is the one flow.** It first absorbs what only the pages have, then the
pages go, and the landing deep-links into it with the product preselected.

## What only the pages had

| | Where it goes in the modal |
|---|---|
| Owner override (advanced) | step 1, under the name |
| Per-pool tick editing (Stable, advanced) — `autoRange` + `recenterAutoRanges` | step 2, in the new selected-pools list |
| Predicted CREATE2 address | step 3 |
| Tx hash | step 3 while confirming, and on the success step |
| `Selected (n/8)` counter | step 2 |

What the modal has and the pages never did — the single-screen product fork, `ManualPoolEntry`'s
symbol search with inherited tickSpacing, the unsliced candidate list, the APR `InfoHint`, the
stale-discovery notice, the unencodable-pool warning, a Manual tab that works in Lite, and a success
step — all survives untouched.

## Bugs this fixes on the way

- **The pool cap wasn't enforced on discovery picks.** `MAX_POOLS` was checked only in
  `addManualPool` (`CreateManagerModal.tsx:144-148`); the `picked` Set had no cap, so nine pools
  reached `createManager` and reverted. Both deleted pages did enforce it.
- **Switching the Pools tab silently dropped the selection.** The `selected` memo returned *only*
  `manualPools` in manual mode, so picking three pools and then adding a fourth by hand deployed a
  one-pool manager, after showing "1" on a review screen nobody re-reads.
- **`poolCandidateKey` didn't lowercase.** Unreachable while the two selection sets were separate;
  merging them makes it live — discovery returns lowercase ids, the token list behind manual entry
  returns checksummed ones, so the same pool could take two of the eight slots and be encoded twice.
- **The modal's reset effect was dead code.** `ManagersHub` renders `{createOpen && <CreateManagerModal open …/>}`,
  so closing unmounts and the effect only ever ran on mount. Replaced by lazy initialisers — and the
  mount contract is now written down, because that is what makes it safe.

## Shape of the work

1. **One encoding site.** `initData` was built three times (inline in the modal, plus each product
   hook). A pure `src/lib/create/initData.ts` (`buildInitData` / `poolsEncodable` / `parseCreateProduct`)
   takes one `PoolConfig[]` for both products — Volatile just ignores the ranges — and
   `useCreateManager` becomes product-aware. `useCreateVolatileManager` goes. This is also the first
   test coverage the create flow has ever had; `src/lib/**` is inside the enforced coverage set.
2. **The port**, above.
3. **The deep link.** `/app?create=stable|volatile`, read client-side with `useSearchParams` inside a
   `Suspense` boundary (the shape `manager/…/withdraw/page.tsx:29-35` already uses) so `/app` keeps
   its static prerender. The param is an *intent*: with no wallet the wizard doesn't open, the
   connect notice names the product, and the moment the user connects it opens on that product.
4. **Deletion**, plus 307 redirects for the pinned skill zips that ship the old paths.

## Verify

```bash
npm run lint && npm run typecheck && npm run test:run && npm run build && npm run check:skill
```

`next build` must still print `○ /app` — an `ƒ` means something started reading `searchParams` on the
server. Then `npm run build:e2e && npm run start:e2e` and
`npm run shot -- "/app?create=stable" "/app?create=volatile"`, plus the cold path by hand: landing CTA
with no wallet → Connect → the wizard must open on **Volatile**, not Stable. `curl -sI /create/volatile`
should 307 to `/app?create=volatile` with the query preserved.

Visual: 8 `create-*` baselines are deleted and 8 `app-create-*` recorded in their place — the modal's
first pixel coverage. Steps 2–4 stay uncovered (they need clicks, and step 2 is live discovery on
chain 1); a deterministic step-2 shot on a chain with no pool index is its own task.
