# task_037 — Value split stacked bar

Third step of the Advanced-mode visualization work. Turns the text-only `Value split` field into a bar
inside the Composition panel, where the two amounts it summarises already live.

## Why a stacked bar and not a donut

Two segments is the canonical case where a donut costs more space, reads worse, and needs a legend to
say what a bar says inline. The bar also encodes something a donut hides: how far the position has
drifted toward one side, which is the early warning that it is about to leave its range — at 100%/0%
it already has.

## What was built

- **`src/lib/charts/split.ts`** — `valueSplit(usd0, usd1, sym0, sym1)`. The reason this is a function
  rather than two divisions in JSX is **the complement**: `pct1` is *defined* as `100 - pct0`, so the
  pair can never print "62% / 39%". A reader who adds them up and gets 101 is right to distrust
  everything else on the card. `single` handles the collapse case — a zero-width segment plus its 2px
  gap renders as a stray sliver of surface that reads as a rendering fault, so one full-width segment
  is drawn instead. `null` for zero total, negative or non-finite input; the bar then does not render
  at all rather than drawing a 50/50 or an empty track, both of which would be inventions.
- **`src/lib/charts/aria.ts`** — `splitLabel`. A fully one-sided split gets an extra clause, because at
  100%/0% the finding is "the price has left the range and this has stopped earning", not the numbers.
- **`src/components/charts/SplitBar.tsx`** — `flex h-2 gap-[2px]`; the 2px flex gap **is** the surface
  separator, no border is drawn around either segment. Shares are labelled *below*, never inside: at
  320px a 38% segment is ~110px, and deciding whether "38% USDT" fits inside it needs a text
  measurement this codebase deliberately does not do. Labelling below always fits.
- **`PositionCard`** — swatches added to the two Composition rows, so the token→hue mapping is learned
  once, right next to the amounts, and the bar below needs no legend of its own. The existing
  `Value split` field is **kept** — it is the bar's table twin, and removing one of eleven grid fields
  would shift every later field's column and break the hand-tuned `hintAlign` values.
- One sentence appended to the `composition` hint, so the bar needs no header or hint of its own.

## The React Compiler trap, sharpened

`SplitBar` takes raw USD scalars and builds its own model, rather than taking a model built by the
caller. That is not a style preference — the first version called `valueSplit(usd0, usd1, t0.symbol,
t1.symbol)` in `PositionCard`'s body and produced exactly the failure `tasks/task_034` documents:

```
4 x react-hooks/preserve-manual-memoization
Compilation Skipped: Existing memoization could not be preserved
  }, [..., t0.decimals, t1.decimals, price]);
                     ^^ This dependency may be modified later
```

**The discriminator, which task_034 did not state:** `PositionCard`'s body already calls plenty of
imported helpers with `t0.decimals` — `fmtAmount`, `fmtUsd`, `valueUsd` — and always has. Those return
**strings and numbers**, which cannot alias. `valueSplit` returns an **object**, so the compiler must
assume the callee captured `t0` and may mutate it, which invalidates the `il` useMemo's manual deps
and drops the whole component out of compilation.

Rule for the remaining steps: **object-returning chart models are built inside the child component,
never in `PositionCard`'s body.** Primitive-returning formatters are fine either side.

## Verification

`npm run lint`, `npm run typecheck` — clean (the four errors above are what caught the trap, and are
gone). `npm run test:run`: 536 pass, 11 new. `npm run coverage` clears the gate — 87.49% overall,
`src/lib/charts` at 100% lines / 98.63% branches, `split.ts` at 100/100/100/100.

The complement property is tested as a property, not an example: six input pairs asserted to sum to
exactly 100.

Live, on the Arbitrum manager: the bar agrees with the `Value split` field in all three positions
(63/37 WBTC-USDC, 50/50 ETH-USDC, 36/64 ETH-USDC), which it must — both derive from the same
`usd0`/`usd1`.

Six cases appended to the fixture gallery (ordinary, near-even, 100/0, 0/100, 99/1 where the 1%
segment must still render because it is real value, and zero-total where the bar must not render).
Baselines updated, then **re-run without `--update-snapshots` and all 4 pass**; the retail/advanced
desktop pair is still byte-identical (`md5 9c813fcc…`), so nothing mode-aware leaked in.

While checking the gallery screenshot I chased a dim nav row near the top: it is an artifact of
`fullPage` stitching in the ad-hoc `e2e/shot.mjs`, not a page defect — the DOM has exactly one
`nav[aria-label="Footer"]`, at y=1944, and a clipped capture of the top 260px is clean.
