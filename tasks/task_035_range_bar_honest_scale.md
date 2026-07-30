# task_035 — Price-range bar with an honest scale

First step of the Advanced-mode visualization work. Fixes a shipped bug and lays the chart foundations
the later steps (value split, fees-vs-IL, cumulative fees, pool fee bars) build on.

## The bug

`PositionCard.tsx` drew the price-range bar with **two incompatible scales**:

```tsx
// the band — a pair of constants
style={{ left: "8%", width: "84%" }}
// the marker — a different domain entirely, 0..100 across the position's own bounds
const markerPct = clamp(((curTick - p.tickLower) / span) * 100);
```

Consequences, all confirmed against live Arbitrum data on manager
`0x60723973ABF3BBC2ce7EB4400B728390D55e264b`:

- **The band's width encoded nothing.** All three of that manager's positions — tick spans of 2160,
  12000 and 2000 — rendered `left:8% width:84%`. A 0.1% range and a full-range position looked identical.
- **The marker disagreed with the band everywhere, and worst at the bounds.** The marker was placed at
  `fraction-through-the-range × bar width`, but the band ran 8%…92% of that same bar. At the lower
  bound the marker sat at 0% — visibly *left of the band it was supposed to be touching*. That is
  exactly where "am I about to fall out of range?" is asked.
- **Out of range was invisible.** `markerPct` was clamped to 0..100, so a price outside the range was
  drawn *inside* the band. The single most important thing this graphic exists to say was the one
  thing it could not say.
- **An unread pool got a fabricated price.** `tickFromSqrtPriceX96` returns `0` for
  `sqrtPriceX96 === 0n`, so the card drew a marker at tick 0 and printed a confident `Range width`
  percentage measured against a price the pool never had.

Measured before/after (live, same block window):

| | band, all 3 positions | markers |
|---|---|---|
| before | `8%` / `84%` (constant) | 36.81%, 49.46%, 64.15% |
| after | 13.2403%/73.5194%, 13.2353%/73.5294%, 13.2353%/73.5294% | 40.30%, 49.60%, 60.74% |

The after-values match hand-computation exactly: `lowerPct = pad/(span+2·pad)` with
`pad = ceil(span × 0.18)` — 389/2938, 2160/16320, 360/2720. Bands are now equal *because* the pad
fraction is constant, while the markers differ per position because they finally share the band's scale.

## What was built

Pure math, in the coverage gate (`src/lib/charts/`):

- **`scale.ts`** — `clampPct`, `linearPct`, `niceMax`, `isTick`. `linearPct` returns `undefined` for a
  zero-width, inverted or non-finite span instead of dividing by a fabricated `1`. That refusal is the
  mechanism: the old bug was precisely a silent fallback (`span || 1`), and callers are now forced to
  decide what "no scale" looks like. It deliberately does **not** clamp, so callers can tell "off the
  scale" from "at the edge".
- **`rangeBar.ts`** — one domain in **tick space** (a tick is already a log price step, so linear-in-ticks
  is equal-percentage-price, matching Uniswap's own spacing), one `pct()` for band and marker.
  `padFrac` keeps the band a band; `maxSpansOutside` caps the stretch toward a runaway price and
  reports `curClamped` so the component draws an off-scale chevron rather than lying about distance
  (the `-X%/+Y%` readouts carry the true magnitude, uncapped). Half-open `[lower, upper)`, matching
  `format.ts:inRange` and `planner/rangeGuard.ts`.
- **`aria.ts`** — `rangeBarLabel`. a11y copy lives in `lib/` so it is unit-tested and inside the
  coverage gate; embedded in JSX it would be copy nobody ever asserts on.

Presentation (`src/components/charts/`): `tokens.ts` (the palette + its validator record),
`ChartFrame.tsx` (the panel; owns the honest-empty-state rule, `role="img"`, and the
`data-chart-plot` hook), `Swatch.tsx`. Plus `manager/PriceRangeBar.tsx`.

Deliberately **no `inRange` prop** on `PriceRangeBar`: the model decides that from the same ticks it
draws with, so taking it from the caller would create a second source that can contradict the picture.

Also folded in: `fmtPrice` promoted to `lib/format.ts` and the **three** byte-identical copies of
`fmtP` deleted (`PositionCard`, `RangeSlider`, `RecenterModal` — the plan said two; there were three).
`fmtPrice` adds a non-finite guard returning `—`; for every finite input it is identical to what the
three copies did, so no rendered price changes.

## Palette — computed, not eyeballed

`scripts/validate_palette.js` against the real panel surface (`bg #0A0C10`):

```
accent #34E3AC <-> danger #FF7A7A   CVD dE 8.4 (deutan) PASS · normal 31.6 PASS · contrast 11.86/7.75 PASS
accent #34E3AC <-> warn   #FFC76B   CVD dE 7.6 (protan) FLOOR (6-8) · normal 20.4 PASS
accent #34E3AC <-> tx2    #9AA4B2   CVD dE 11.5 PASS · normal 19.0 PASS · chroma FAIL (expected)
```

1. The diverging pair for the later fees-vs-IL chart is **accent ↔ danger, not accent ↔ warn**:
   accent/warn sits in the 6–8 floor band (legal only with mandatory secondary encoding), accent/danger
   clears ≥8 outright, and mint↔red reads as genuinely opposite. `warn` stays reserved for its status
   job (out of range).
2. `secondary` failing the chroma floor is the **correct** result for a de-emphasis slot — it is not a
   series hue, and identity is carried by a `Swatch` plus text.
3. **The lightness-band check FAILS for every brand token** (`#34E3AC` is L=0.817 against a dark-mode
   band of [0.48, 0.67]). This is a design-system parameter, not a defect: the band belongs to the
   reference palette's ramps and these tokens are what the whole product already ships. The checks
   that gate legibility — CVD separation, normal-vision floor, contrast vs surface — all pass.
   **Do not "fix" this by inventing off-brand hexes.**

## Verification

`npm run lint`, `npm run typecheck`, `npm run test:run` (525 pass), `npm run coverage` (gate clears:
87.39% lines overall; `src/lib/charts` at 100% lines / 98.21% branches). 35 new unit tests, including
a named regression for each failure mode above — `curTick === tickLower ⇒ curPct === lowerPct` is the
one that pins the shipped bug.

Then live, against the Arbitrum manager: geometry read straight off the DOM's inline styles and
checked against independent hand-computation (the table above).

## Visual regression: NOT re-baselined here, deliberately

`npm run test:visual` fails **46 of 52 on master, before any change in this branch** — verified by
stashing this work, rebuilding, and running the suite. The baselines date from **2026-07-07**
(commits `05e34eb` / `9074c17`, tasks #9–#11); the repo has since moved through task #34, and pages
this branch cannot touch (`landing · retail`, `app · retail`, `create · retail`) fail too.

Re-baselining here would bundle ~3 weeks of unreviewed drift across 46 snapshots into a commit about a
range bar, and would destroy the one signal the plan relies on — "a diff on a `-retail-` file is a bug".
**A separate re-baseline task is needed**, where each diff gets looked at on its own terms.

Lite mode is instead shown untouched *by construction*: every changed line in `PositionCard` is an
import, a derived value whose only consumers are inside the `!advanced ? null :` gate
(`curTick`/`pCur`/`downPct`/`upPct` — the header row uses none of them), or markup inside that gate.

Also found: 12 snapshot files for `create-volatile`, `manager-oracle` and `manager-recenter` were
never committed at all — Playwright writes them on first run for routes added after the baseline
commit. They are not baselines anyone reviewed. Folded into the same follow-up.

## Not done here

`e2e/(charts)` fixture gallery (task_036) is what will actually put the chart *interiors* under pixel
regression — the live plots must be masked in `visual.spec.ts` because prices and amounts drift
between runs, so masking alone leaves the interiors uncovered. Out-of-range and clamped states have
unit coverage but no visual coverage until then; this manager's three positions are all in range.
