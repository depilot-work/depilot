# task_186 — Create manager › Select pools: the available list can't be reached once pools are selected

## Symptom
From the product owner: on the Pools step of the create wizard, once several pools are selected the list of
pools available for selection cannot be scrolled. Each pick adds a row to "Selected", and the visible area of
the available list shrinks until it is gone.

## Evidence
Arbitrum with 14 discovered pools (fixture) and 8 selected, measured in the browser:

| | 1280×800 before | 1280×800 after | 360×740 before | 360×740 after |
|---|---|---|---|---|
| Modal panel top / bottom | **−79** / 903 | 16 / 784 | 40 / **1294** | 16 / 724 |
| Overlay top | **24** | 0 | **24** | 0 |
| Selected list height | 8 rows, uncapped | ≤ 184 px, scrolls | 8 rows, uncapped | ≤ 26 dvh, scrolls |

At 1280 the header, the step bar, the tabs and the top of the available list are 79 px above the viewport.
Neither the overlay nor the list can scroll them back into view. At 360 the modal is 1.7 viewports tall, so
the available list and the Review button never fit on screen together.

## Cause
- `Modal` grew with its content inside a `fixed … overflow-y-auto sm:items-center` overlay. A flex-centred
  child that is taller than its scroll container overflows upward, into space that no scrollbar reaches. From
  640 px up, the top of a long modal was clipped for good.
- `SelectedPools` had no height cap. `MAX_POOLS` is 32, so the list could grow to 32 rows, each one added
  under the available list and pushing the modal past the viewport.
- The overlay is rendered as a sibling inside `ManagersHub`'s `space-y-6`. `.space-y-6 > * ~ *` gave it
  `margin-top: 1.5rem`, so the fixed `inset-0` box started 24 px below the top of the viewport and ended
  24 px short of its height.

## What was done
- `src/components/ui/Modal.tsx`:
  - the panel is capped at `max-h-[calc(100dvh-2rem)]` and scrolls inside itself (`overflow-y-auto
    overscroll-contain`), so a modal can no longer be taller than the viewport;
  - the overlay gets `!m-0`, so a parent `space-y-*` cannot shift it.

  This applies to every modal (Create, Move, Recenter, Claim fees). A short modal looks the same as before.
- `src/components/CreateManagerModal.tsx`:
  - the header is `sticky top-0` on `bg-s1`, so Close stays visible while the panel scrolls;
  - the available list is `max-h-[min(260px,34dvh)]` (it was a fixed 260 px), so on a phone the list,
    Selected and the Review button fit together.
- `src/components/create/SelectedPools.tsx`: the rows sit in their own scroll box,
  `max-h-[min(184px,26dvh)]`, about four rows on desktop. The "Selected (n/32)" heading stays outside it.
- No change to behaviour: selection, the cap, ranges and the steps are as they were.

## Tests
- `src/components/ui/Modal.test.tsx` (new):
  - the panel carries the viewport cap and the scroll;
  - inside a `space-y-6` the overlay carries `!m-0`;
  - a backdrop click closes the modal, a click on the panel does not.
- `src/components/create/SelectedPools.test.tsx` (new): ten rows sit in the capped scroll box and the heading
  stays outside it. The empty state has no box.
- Screenshots: 1280×800 and 360×740 with 8 of 14 pools selected, before and after, taken with a local e2e
  build and the `/api/pools` fixture. `npm run test:visual` does not cover step 2, because it needs clicks
  and discovery (see `e2e/visual.spec.ts`).

## Not here
- At 360 px with a connected wallet the header address button pushes the page to about 410 px wide. That
  causes horizontal page overflow on `/app`, which is separate from this modal.
- On a 360 px row, the available list wraps APR across three lines and clips TVL at the right edge. That
  is row density, not scrolling.

## Verify after deploy
On unisafe.envelop.is (Arbitrum or Base) open Create manager › Pools › Select pools and select 6 or more
pools. The modal fits the window, the available list still scrolls, and Selected scrolls on its own. Check
on a phone too.
