// Scale primitives shared by every chart in the app.
//
// The one rule these exist to enforce: a geometric dimension must be a function of the data. The
// predecessor of this module was two hardcoded constants in PositionCard's range bar (`left: "8%",
// width: "84%"`) sitting next to a marker positioned on a *different* domain — a graphic whose band
// encoded nothing and whose marker therefore disagreed with it. `linearPct` returning `undefined`
// rather than falling back to a fabricated span is what makes that class of bug impossible: the
// caller is forced to decide what "no scale" looks like instead of silently drawing one.

/** Clamp to the 0..100 percent domain every chart in this codebase positions against. */
export const clampPct = (n: number) => Math.max(0, Math.min(100, n));

/**
 * Where `v` sits in `[min, max]`, as 0..100.
 *
 * `undefined` when the span is not a usable scale — zero-width, inverted, or non-finite. Callers must
 * branch on it (render an empty state, drop the marker) and must never substitute a span of 1: that
 * is precisely the silent fallback this module exists to prevent. The result is NOT clamped — a value
 * outside the domain returns a percentage outside 0..100 on purpose, so callers can tell "off the
 * scale" apart from "at the edge" and mark it.
 */
export function linearPct(v: number, min: number, max: number): number | undefined {
  if (!Number.isFinite(v) || !Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  const span = max - min;
  if (span <= 0) return undefined;
  return ((v - min) / span) * 100;
}

/**
 * Round a series maximum up to a clean 1/2/5 × 10^k, for an axis tick or a "max $500" label.
 * `niceMax(412) === 500`, `niceMax(4.2) === 5`, `niceMax(8_500) === 10_000`.
 *
 * Non-positive or non-finite input ⇒ 0: there is no nice ceiling for an empty series, and 0 is what
 * an all-zero chart should label its axis with.
 */
export function niceMax(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  const mag = 10 ** Math.floor(Math.log10(v));
  const norm = v / mag; // 1 ≤ norm < 10
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

/**
 * A real, finite Uniswap tick. Ticks are `int24` on-chain, so anything fractional, infinite or
 * non-numeric arrived from a decode that went wrong and must not reach a `%` string — a NaN in an
 * inline style silently collapses the element rather than throwing.
 */
export function isTick(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n);
}
