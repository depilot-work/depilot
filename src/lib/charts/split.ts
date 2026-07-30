// Geometry and caption for the two-token value split bar.
//
// This is a function rather than two divisions in JSX for one reason: the complement. Rounding each
// side independently prints "62% / 39%" often enough to be embarrassing, and a reader who adds them up
// is right to distrust everything else on the card. Here the second share is *defined* as
// `100 - pct0`, so the pair always sums to 100 and the bar always fills.
//
// A stacked bar rather than a donut, deliberately. Two segments is the canonical case where a donut
// costs more space, reads worse, and needs a legend to say what a bar can say inline. It also happens
// to encode something a donut hides: how far the position has drifted toward one side, which is the
// early warning that it is about to leave its range.

export type SplitBar = {
  pct0: number;
  pct1: number;
  /** e.g. "62% USDC · 38% USDT" — always produced, so the value is never geometry-only. */
  caption: string;
  /** One side rounds to 0: render a single full-width segment and no surface gap. */
  single: boolean;
} | null;

/**
 * Split of a position's USD value between its two tokens.
 *
 * `null` when there is no split to state — no value, or a non-finite input. The card's existing
 * "Value split" field already shows an em dash in that case; the bar simply does not render, rather
 * than drawing a 50/50 or an empty track that would both be inventions.
 */
export function valueSplit(usd0: number, usd1: number, sym0: string, sym1: string): SplitBar {
  if (!Number.isFinite(usd0) || !Number.isFinite(usd1)) return null;
  if (usd0 < 0 || usd1 < 0) return null;
  const total = usd0 + usd1;
  if (total <= 0) return null;

  const pct0 = Math.round((usd0 / total) * 100);
  const pct1 = 100 - pct0;
  // A zero-width segment plus its 2px gap renders as a stray sliver of surface at the bar's end,
  // which reads as a rendering fault rather than as "all of it is in one token". Say it with one
  // full-width segment instead.
  const single = pct0 === 0 || pct1 === 0;

  return { pct0, pct1, caption: `${pct0}% ${sym0} · ${pct1}% ${sym1}`, single };
}
