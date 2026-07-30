# task_039 — Cumulative fees, as a step chart

Fifth step of the Advanced-mode visualization work. Turns the position's event log into a running fee
total, inside the existing on-demand `Load history` block.

## Why step-after, and why that is the whole design

Fees accrue continuously but are only **observed** when they are collected. A flat run therefore means
"no new observation was recorded", not "nothing was earned", and a sloped segment between two collects
would assert an accrual rate that was never measured — the sparse-events-drawn-as-a-trend anti-pattern.

So the path is `M … H … V …` and nothing else. That is pinned by a test asserting the path matches
`/^M0,100( H[\d.]+ V[\d.]+)+$/` **and** contains no `L`, `C`, `Q`, `S`, `T` or `A` command, and again in
the rendered DOM (8 chart paths, zero curve/line commands). The `cumulativeFees` hint says the same
thing in words, because the shape is only self-explanatory once you know why it is that shape.

## What was built

- **`src/lib/charts/feeEvents.ts`** — the **bigint boundary** for the history charts. Everything
  downstream in `lib/charts` is `number`; this is the one place raw token amounts cross over, via
  `formatUnits` and never `Number(raw) / 10 ** dec`. The invariant is stated with a check that actually
  runs: `grep -rn ': bigint' src/lib/charts --include='*.ts' | grep -v '\.test\.'` must only print lines
  from this file. (First draft claimed `grep -l bigint` would match only this file, which was false —
  `steps.ts` mentions bigints in a comment. Corrected to a check that holds.)
  Missing either price ⇒ no points at all, and the count of what was dropped: half a basket would draw
  a line implying the position earned less than it did, and half a chart is worse than no chart. Events
  whose `time` is falsy are dropped and counted — `fetchPositionHistory` substitutes `0n` on a failed
  `getBlock`, and one epoch-dated point would drag the axis to 1970.
- **`src/lib/charts/steps.ts`** — the geometry, in a 0..100 box for
  `viewBox="0 0 100 100" preserveAspectRatio="none"`. `null` for fewer than two usable points (one
  collect is a number, not a trend, and the event list already states it), a zero-width time domain, or
  a non-positive total. `unclaimedUsd` adds a final step at `now` so the endpoint agrees with the card
  header's "Unclaimed fees" rather than stopping at the last collect. A recenter outside the fee window
  is **dropped, not clamped** — clamping would put a mark at a time it did not happen.
- **`src/lib/charts/aria.ts`** — `stepsLabel`, phrased "recorded at N collects" rather than "over N
  days", because a label implying continuous measurement would misstate the series the same way a
  smoothed line would.
- **`src/components/charts/StepChart.tsx`** — the only real SVG in the chart set, since a step path
  cannot be a CSS width. Two consequences of the non-uniform `preserveAspectRatio="none"` scale, both
  handled: the path carries `vector-effect="non-scaling-stroke"` (asserted in the DOM: all 4 stroked
  paths, all at 2px), and the recenter marks are a **CSS overlay** rather than SVG shapes, because a
  `<rect>` would be deformed by the same scale. Each mark has a 2px ring in the surface colour
  (verified computed as `rgb(10, 12, 16)`) so it stays legible where it crosses the line.
- **`src/components/manager/CumulativeFeesPanel.tsx`** — builds both models from scalar props, per the
  React Compiler rule from task_037.

## One rendering defect found and fixed

The first and last steps are vertical lines *at* x=0 and x=100, so a 2px stroke centred on the boundary
lost half its width to clipping — most visible in the two-collect case, where that last jump is the
entire story. Fixed with `overflow: visible` on the SVG (verified computed). The stroke is chrome, not
data: letting it render fully changes no geometry, whereas insetting the domain would.

## One test that was quietly vacuous

The precision test originally asserted `Number(raw)/1e18 !== Number(formatUnits(raw, 18))` for
`12_345_678_901_234_567_890n` — and **failed**, because for that value both forms round to the same
double. Most large values do. Searched for one where they genuinely disagree
(`12_345_678_901_234_615_404n` → `12.345678901234617` naive vs `12.345678901234615` exact) so the
assertion proves what it claims instead of passing by coincidence.

## Verification

`npm run lint`, `npm run typecheck` — clean. `npm run test:run`: 580 pass (25 new). `npm run coverage`
clears the gate — 88.04% overall, `src/lib/charts` 100% lines / 97.24% branches, `steps.ts` at
100/100/100/100.

Five cases appended to the gallery (several collects, two collects, with recenters, plus the unclaimed
pot, one collect only → refuses). Baselines updated, then re-run without `--update-snapshots`: 4 pass.

Live, on the Arbitrum manager: the position's log is `Opened` + two `Recentered` and **no fee collects**,
so the chart correctly renders nothing while the event list carries the three events. That is the
`< 2 usable points` refusal firing on real data — the one path fixtures cannot demonstrate.
