import type { FeePoint } from "@/lib/charts/feeEvents";

// Geometry for the cumulative-fees step chart. Numbers only — no bigints (see feeEvents.ts).
//
// STEP-AFTER interpolation, never a smoothed or straight line. Fees accrue continuously but are only
// *observed* when they are collected, so a flat run means "no new observation was recorded", not
// "nothing was earned". A sloped segment between two collects would assert an accrual rate that was
// never measured — the sparse-event-series-drawn-as-a-trend anti-pattern. The flat-then-vertical shape
// is the honest one, and the hint copy says so in as many words.
//
// The path is emitted in a 0..100 x 0..100 box for `viewBox="0 0 100 100" preserveAspectRatio="none"`,
// with y inverted (0 = top = the maximum). The consuming <path> must carry
// `vector-effect="non-scaling-stroke"`, or the non-uniform scale flattens the 2px stroke.

export type StepSeries = {
  /** `M0,100 H31 V54 …` — step-after only; contains no `L` command by construction. */
  path: string;
  /** The same shape closed down to the baseline, for the 10%-opacity wash. */
  area: string;
  /** Recenter tick marks, on the SAME time domain as the path. */
  marks: { xPct: number }[];
  /** The endpoint, for the one direct label this chart gets. */
  endLabel: { xPct: number; yPct: number; usd: number };
  max: number;
  t0: number;
  t1: number;
  points: number;
};

const r = (n: number) => Math.round(n * 100) / 100; // 2dp is well past what a 100-unit box can show

/**
 * Cumulative fees as a step series.
 *
 * `null` when there is nothing honest to draw:
 * - fewer than 2 usable points — a single collect is a number, not a trend, and the card's event list
 *   already states it;
 * - a zero-width time domain (every event in one block) — there is no axis to place anything on;
 * - a non-positive total.
 *
 * `unclaimedUsd` extends the series to `now` with one final step, so the endpoint agrees with the
 * "Unclaimed" row of the card's Earned breakdown rather than stopping at the last collect. Both are
 * gross — this chart plots recorded fee events, and those record what the pool paid, before the
 * protocol fee comes off.
 */
export function cumulativeFeeSteps(
  points: readonly FeePoint[],
  a: { now: number; recenters?: readonly number[]; unclaimedUsd?: number },
): StepSeries | null {
  const { now, recenters = [], unclaimedUsd } = a;
  const usable = points.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.usd) && p.t > 0);
  if (usable.length < 2) return null;

  // Running total at each observation.
  let cum = 0;
  const steps = usable.map((p) => ({ t: p.t, cum: (cum += Math.max(0, p.usd)) }));

  // The unclaimed pot is a real, currently-observable amount, so it earns a final step at `now`.
  if (unclaimedUsd !== undefined && Number.isFinite(unclaimedUsd) && unclaimedUsd > 0 && now > steps[steps.length - 1].t) {
    steps.push({ t: now, cum: cum + unclaimedUsd });
  }

  const t0 = steps[0].t;
  const t1 = steps[steps.length - 1].t;
  if (!(t1 > t0)) return null;
  const max = steps[steps.length - 1].cum;
  if (!(max > 0)) return null;

  const x = (t: number) => r(((t - t0) / (t1 - t0)) * 100);
  const y = (v: number) => r(100 - (v / max) * 100);

  // Step-after: travel horizontally to the observation, then jump vertically to its new total.
  let path = `M0,100`;
  for (const s of steps) path += ` H${x(s.t)} V${y(s.cum)}`;
  // The wash closes the same outline back down to the baseline.
  const area = `${path} H100 V100 Z`;

  return {
    path,
    area,
    // A recenter outside the fee window has no place on this axis; dropping it is honest, clamping it
    // to an edge would put a mark at a time it did not happen.
    marks: recenters.filter((t) => t >= t0 && t <= t1).map((t) => ({ xPct: x(t) })),
    endLabel: { xPct: x(t1), yPct: y(max), usd: max },
    max,
    t0,
    t1,
    points: steps.length,
  };
}
