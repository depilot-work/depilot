# task_038 — Fees vs impermanent loss, on one axis

Fourth step of the Advanced-mode visualization work. The chart that answers the question the card
exists for: providing liquidity earns fees and costs divergence, and neither number means anything
without the other. A position "down 2.5%" that earned 4% in fees is up; the same position with no fees
is down.

Lives inside the existing on-demand `Load history` block, so it costs nothing until the user asks.

## Why IL needed to be in dollars

`impermanentLoss` returned only a ratio, and a percentage cannot go on the same axis as a fee total:
"−2.5%" and "$18.20" are not comparable quantities. Drawing them against each other on two scales so
they both look big is the dual-axis anti-pattern in its purest form.

So `src/lib/data/positionHistory.ts` gains `impermanentLossDetail` → `{ pct, lpUsd, hodlUsd, deltaUsd }`,
and `impermanentLoss` becomes a one-line delegate so the two can never disagree. Same guards as before
(either price missing ⇒ `undefined`; non-positive HODL ⇒ `undefined`), and a test asserts the
delegation is behaviour-preserving across every guard and value.

## What was built

- **`src/lib/charts/diverging.ts`** — `feesVsIl({ feesUsd, ilUsd })`. **One axis, in dollars**: each
  side's `pct` is its share of `maxAbs`, so the two bar lengths are in the same ratio as the two
  dollar values (asserted as a property over four input pairs, not as an example). Direction is driven
  by the **sign, not the slot** — a position that beat HODL draws its second bar upward and has it
  renamed a gain, because "divergence helped" is the honest reading, not "loss of −$4". `null` when
  there is nothing to compare (both sides under half a cent, non-finite input, or negative fees, which
  would mean the caller mis-summed).
- **`src/lib/charts/aria.ts`** — `divergingLabel`, leading with the net because the net is the finding.
- **`src/components/charts/DivergingBars.tsx`** — two rows on one shared dollar scale, growing outward
  from a **neutral** `HAIRLINE` zero rule. Not tinted either series colour: on a diverging chart the
  midpoint has to read as "nothing", or one side looks like the baseline and the other like a deviation
  from it. Colour is never the only channel — each row is named in text with a `Swatch`, and the bars
  point opposite ways.
- **`PositionCard`** — `lifetimeFeesUsd` = unclaimed + already-collected, at today's prices. The
  lifetime figure is the right one: comparing only *unclaimed* fees against *lifetime* divergence would
  understate the fee side by however much has already been taken out.

The pair is **accent (mint) against danger (red)**, per the validator record in
`components/charts/tokens.ts`: accent/warn sits at CVD ΔE 7.6, inside the 6–8 floor band, while
accent/danger clears 8.4 — and `warn` is already spoken for as the out-of-range status colour.

## Two defects the live run caught

Running this against the real Arbitrum manager (rather than only fixtures) surfaced both:

**1. The printed numbers did not add up.** The card showed `$0.04` of fees, `$0.11` of loss, and
"behind by **$0.08**". A reader who checks gets −$0.07. Cause: the net was derived from unrounded
inputs while the sides were printed rounded — exactly the independent-rounding defect the split bar's
complement rule exists to prevent, and I had written that rationale one commit earlier. Fixed by
rounding both sides to cents **inside `feesVsIl`, before anything is derived from them**, so bars,
readouts, net and aria label all come from one set of numbers that reconcile. Pinned by a test using
the observed values (0.0351 / −0.1149).

**2. A capped log scan silently understated the fee side.** The public RPC rate-limited the 7-day
`getLogs` scan (429s), the chunked fallback hit `MAX_CHUNKS`, and `truncated` came back true — which
means `lifetimeFees` is missing whatever fell outside the window. The event list already says "some
earlier history may be omitted", but a list is *descriptive* where this chart makes a *quantitative*
claim about the net, and an understated fee side can flip the verdict to "behind" on a position that is
not. The caveat now travels with the claim: the note reads "fee side incomplete (scan window capped)"
whenever `history.data.truncated`.

Neither would have been visible from the fixture gallery alone. Both are the reason to run the real
thing as well as the fixtures.

## Verification

`npm run lint`, `npm run typecheck` — clean. `npm run test:run`: 555 pass (19 new). `npm run coverage`
clears the gate — 87.66% overall, `src/lib/charts` 100% lines / 97.89% branches, `diverging.ts` at
100/100/100/100.

Rendered widths read straight off the DOM and checked against the model: for 42 vs −18, `50%` / `21.4286%`
(ratio 2.333 = 42/18); for 12 vs −55, `10.9091%` / `50%`; for +4 the gain bar is on the **right**.

Live, with history actually loaded on the Arbitrum manager: real label
*"Behind by $0.08: $0.04 of fees earned against $0.11 lost to divergence. Excludes gas."* — which is
what exposed defect 1.

Seven cases appended to the fixture gallery (fees ahead, IL ahead, about even, divergence helped, no
divergence yet, no fees yet, nothing to compare). Baselines updated, then re-run without
`--update-snapshots`: 4 pass.

Note on the React Compiler rule from task_037: `impermanentLossDetail` returns an object but is called
*inside the existing `useMemo`*, which already carries the manual deps, so it does not trip the
compiler. Only body-level object-returning calls do. `DivergingBars` still builds its own model from
scalars, like `SplitBar`.
