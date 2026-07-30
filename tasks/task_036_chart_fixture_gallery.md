# task_036 — Chart fixture gallery (E2E-only)

Second step of the Advanced-mode visualization work. Gives the chart *geometry* pixel coverage, which
the live position card structurally cannot.

## Why

The card's plots are driven by live ticks, prices and amounts, so `visual.spec.ts` has to mask their
interiors or every snapshot flakes on the next block. Masking keeps the plot box's position and size
under regression but leaves what is *inside* it covered by nothing — and what is inside it is exactly
what task 035 found broken for months (a band whose width encoded nothing, a marker on the wrong
scale). A masking-only harness would have been blind to that bug and will be blind to the next one.

So: one route rendering every chart against hard-coded models. No network, no clock, no bigints, no
wallet reads ⇒ byte-stable output, and its baselines mean something in a way the live pages' cannot.

## What was built

- **`src/app/(e2e)/charts/page.tsx`** — `notFound()` unless `NEXT_PUBLIC_E2E === "1"`, so a production
  build 404s it. Twelve price-range cases, each captioned with what it is meant to prove:
  in range centred / **exactly at the lower bound** (the task-035 regression) / one tick below the
  upper bound / out of range below / out of range above / runaway below (clamped) / runaway above
  (clamped) / live price unknown / degenerate range / wide range with four-figure prices / narrow range
  with four-figure prices / one-tick range. Two decimal shapes so both branches of `fmtPrice` render.
  Cases are **append-only**: later chart steps add their own states rather than editing existing ones,
  so a baseline diff always points at the chart that actually changed.
- **`e2e/visual.spec.ts`** — `charts: "/charts"` added to `ROUTES`; a `[data-chart-plot]` mask added for
  every route **except** this one (`snap(..., maskPlots)`, `id !== "charts"`). Skipping the mask here is
  the entire point — masking the gallery too would make it decorative.
- **`src/app/robots.ts`** — `/charts` added to `DISALLOW`. It already 404s without the flag; this costs
  nothing and covers a build that ever ships with the flag on.

## Verification

`npm run lint`, `npm run typecheck`, `npm run build:e2e` (route emitted as `○ /charts`, static).

Rendered and inspected at 1280px: all twelve cases behave. Specifically confirmed by eye —
the marker sits **on** the band's left edge in the at-the-lower-bound case; out-of-range markers sit
outside the band but inside the bar; clamped cases show the chevron at the edge with the band honestly
compressed toward the far side; the unknown-price case draws a band with no marker and an em-dash
Current; the degenerate case shows "Range not available for this position." instead of a band.

Baselines: 4 written (`charts-{retail,advanced}-{desktop,mobile}`), then **re-run without
`--update-snapshots` and all 4 pass** — the byte-stability claim is tested, not asserted. The
`retail` and `advanced` desktop baselines are byte-identical (`md5 0ba68078…`), which is expected and
is itself a free check: a divergence between them would mean something mode-aware leaked into a chart
component.

The two duplicated mode variants (~200 KB) are kept deliberately rather than special-casing the
`MODES` loop further — the redundancy buys the mode-independence assertion above.

## Note on the rest of the suite

Unchanged from task 035: the other 46/52 baselines were already failing on master before any of this
work (they date from 2026-07-07, tasks #9–#11). Adding the plot mask can only shrink those diffs, never
create them. The re-baseline of the live routes remains its own task.
