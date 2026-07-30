import { isTick, linearPct } from "@/lib/charts/scale";

// Geometry of the price-range bar on a position card: where the position's band sits, where the live
// price sits, and whether the price has left the band.
//
// The domain is built in TICK space, not price space. A tick is already a logarithmic price step
// (one tick = a 0.01% move), so linear distance in ticks is equal *percentage* price change — which
// is what a liquidity provider reads a range bar for, and how Uniswap's own range UI is spaced.
// Doing it in price space would make the upper half of every range look wider than the lower half.
//
// What this replaces: the band used to be drawn at a hardcoded `left: 8%, width: 84%` (so its width
// encoded nothing at all — a 0.1% range and a full-range position looked identical) while the marker
// was placed by `((curTick - tickLower) / span) * 100`, a completely different domain running 0..100
// across the position's own bounds. The two disagreed everywhere: at `curTick === tickLower` the
// marker landed at 0%, visibly to the LEFT of a band that started at 8%. Worse, that marker was
// clamped to 0..100, so an out-of-range price was drawn *inside* the band — the single most important
// thing this graphic has to communicate was the one thing it could not show.

export type RangeBar = {
  /** `false` ⇒ the range is degenerate and no band can be drawn. Every `*Pct` field is 0. */
  ok: boolean;
  lowerPct: number;
  upperPct: number;
  /** `upperPct - lowerPct`. A real dimension: the band's width IS the range's share of the domain. */
  widthPct: number;
  /** Live price position on the SAME scale as the band. `undefined` ⇒ live tick unknown, no marker. */
  curPct?: number;
  /** The live price is further out than the domain can show, so `curPct` was pinned to an edge. */
  curClamped: boolean;
  inRange: boolean;
  /** Which side the price left on. `undefined` while in range. */
  outside?: "below" | "above";
  domain: { min: number; max: number };
};

const DEGENERATE: RangeBar = { ok: false, lowerPct: 0, upperPct: 0, widthPct: 0, curClamped: false, inRange: false, domain: { min: 0, max: 0 } };

/**
 * Build the range bar's geometry.
 *
 * `padFrac` is the margin of domain kept outside each bound, as a fraction of the range's own width.
 * It is what makes an in-range band read as a band rather than as the whole bar: at the default 0.18
 * the band occupies ~74% of the width, leaving visible room on both sides for the price to move into
 * before it actually leaves the range.
 *
 * `maxSpansOutside` caps how far the domain will stretch to chase a price that has run away. Without
 * it, a price ten spans out would compress the band to a sliver and the graphic would stop being
 * about the range; with it, the marker pins to the edge and reports `curClamped` so the component can
 * draw an off-scale chevron instead of lying about the distance. The true magnitude is carried by the
 * card's `-X% / +Y%` readouts, which have no such ceiling.
 */
export function rangeBar(a: {
  tickLower: number;
  tickUpper: number;
  /** `undefined` when the pool price is unknown (`sqrtPriceX96 === 0n`) — draw no marker at all. */
  curTick?: number;
  padFrac?: number;
  maxSpansOutside?: number;
}): RangeBar {
  const { tickLower, tickUpper, curTick, padFrac = 0.18, maxSpansOutside = 3 } = a;

  // A degenerate range is not a rendering edge case to paper over: an unknown or zero-width range
  // means we do not know what to draw, and drawing something anyway is how the previous version
  // ended up asserting a band it had not measured.
  if (!isTick(tickLower) || !isTick(tickUpper)) return DEGENERATE;
  const span = tickUpper - tickLower;
  if (span <= 0) return DEGENERATE;

  const pad = Math.max(1, Math.ceil(span * padFrac));
  let min = tickLower - pad;
  let max = tickUpper + pad;

  const live = isTick(curTick) ? curTick : undefined;
  if (live !== undefined) {
    // Stretch toward a price outside the padded domain, but never past the cap.
    if (live < min) min = Math.max(live - pad, tickLower - span * maxSpansOutside);
    if (live > max) max = Math.min(live + pad, tickUpper + span * maxSpansOutside);
  }

  const lowerPct = linearPct(tickLower, min, max);
  const upperPct = linearPct(tickUpper, min, max);
  // Unreachable given the guards above (min < tickLower < tickUpper < max), but a chart module that
  // can emit NaN into a style attribute is worse than one that refuses: NaN collapses the element.
  if (lowerPct === undefined || upperPct === undefined) return DEGENERATE;

  let curPct: number | undefined;
  let curClamped = false;
  if (live !== undefined) {
    const raw = linearPct(live, min, max);
    if (raw !== undefined) {
      curClamped = raw < 0 || raw > 100;
      curPct = Math.max(0, Math.min(100, raw));
    }
  }

  // Half-open [lower, upper), matching `inRange` in lib/format.ts and `isTickOutsideRange` in
  // planner/rangeGuard.ts: exactly at tickUpper the position holds a single token and earns nothing.
  const inRange = live !== undefined && live >= tickLower && live < tickUpper;
  const outside = live === undefined || inRange ? undefined : live < tickLower ? "below" : "above";

  return { ok: true, lowerPct, upperPct, widthPct: upperPct - lowerPct, curPct, curClamped, inRange, outside, domain: { min, max } };
}
