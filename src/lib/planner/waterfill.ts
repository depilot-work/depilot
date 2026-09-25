import type { Address } from "viem";

// The weighted max-min water-fill shared by the Stable and Volatile Optimize buttons.
//
// Both allocators answer the same question: hand out a USD scalar across pools in proportion to their
// weights, without overdrawing any single token bucket — pools share buckets, so a naive proportional
// split breaks the on-chain per-token guard. Volatile then adds a single-sided top-off phase that
// Stable has no use for; everything up to that point was a line-for-line copy in both files, down to
// the variable names. The two had already diverged on one point that matters — Stable looped on
// `while (true)` trusting a "nothing froze" break, Volatile bounded the loop with a counter — so this
// keeps the bounded form. The bound is never actually reached: each round exhausts at least one
// bucket and freezes every pool touching it, so the fill finishes in at most (#tokens) rounds.

export const EPS = 1e-9;
export const MIN_USD = 0.01;

/** USD, floored to cents — these strings land in an amount input, so never round up past the balance. */
export function floor2(x: number): number {
  return Math.floor(x * 100) / 100;
}

/** The only pool fields the fill needs. Both OptimizePool and OptimizeVolatilePool satisfy it. */
export type WeightedPool = {
  currency0: Address;
  currency1: Address;
  liquidity: bigint; // StateView.getLiquidity; 0n when zero-liquidity or unknown
  // Value share of currency0 the pool's deposit range asks for at the live price (`rangeShare0`).
  // Omitted ⇒ ½, the geometric middle of the range. The row builders split by the range, so the fill
  // must draw each bucket at the same rate or Optimize over-fills the side the range needs less of
  // and the row blocks on its own plan (task_124).
  share0?: number;
};

export const tokensOf = (p: WeightedPool): [string, string] => [
  p.currency0.toLowerCase(),
  p.currency1.toLowerCase(),
];

// Liquidity-proportional weights (relative magnitudes; not normalized). Falls back to equal weights
// when there is no liquidity source or every eligible pool has zero liquidity. Uses a plain
// Number(liq)/Number(total) ratio: bigint pre-scaling truncated any pool whose liquidity share fell
// below the scale (e.g. SCALE=1e6 zeroed a pool at 2.8e-7 of the total, dropping it entirely), and
// float precision is irrelevant for a ratio we only compare relatively.
export function weightsFor(pools: readonly WeightedPool[], hasLiquidity: boolean): number[] {
  const total = pools.reduce((s, p) => s + (p.liquidity > 0n ? p.liquidity : 0n), 0n);
  if (!hasLiquidity || total === 0n) {
    const w = pools.length > 0 ? 1 / pools.length : 0;
    return pools.map(() => w);
  }
  const t = Number(total);
  return pools.map((p) => Number(p.liquidity > 0n ? p.liquidity : 0n) / t);
}

/**
 * Balanced max-min water-fill. Each active pool consumes `usd·share0` of currency0 and the rest of
 * currency1 (the no-swap case the row builders produce when both sides are funded). Mutates `left` (remaining USD
 * per lowercased token) and adds into `x` (USD per pool, index-aligned with `pools`).
 */
export function fillBalanced(
  pools: readonly WeightedPool[],
  weights: number[],
  left: Record<string, number>,
  x: number[],
): void {
  const active = pools.map((_, i) => weights[i] > 0);

  for (let guard = 0; guard < pools.length + Object.keys(left).length + 2; guard++) {
    const idx = pools.map((_, i) => i).filter((i) => active[i]);
    const W = idx.reduce((s, i) => s + weights[i], 0);
    if (idx.length === 0 || W <= 0) break;

    // Per-token consumption rate per unit scalar S: sum of (w_p/W) over active pools touching the
    // token, times the share of the pool's USD that side supplies.
    const rate: Record<string, number> = {};
    for (const i of idx) {
      const [a, b] = tokensOf(pools[i]);
      const r = weights[i] / W;
      const s0 = pools[i].share0 ?? 0.5;
      rate[a] = (rate[a] ?? 0) + r * s0;
      rate[b] = (rate[b] ?? 0) + r * (1 - s0);
    }

    // Largest scalar that keeps every bucket non-negative.
    let S = Infinity;
    for (const [t, r] of Object.entries(rate)) if (r > EPS) S = Math.min(S, (left[t] ?? 0) / r);
    if (!isFinite(S)) break;

    for (const i of idx) x[i] += (S * weights[i]) / W;
    for (const [t, r] of Object.entries(rate)) left[t] = (left[t] ?? 0) - r * S;

    // Freeze every pool touching a now-exhausted bucket.
    const binding = new Set(Object.keys(rate).filter((t) => (left[t] ?? 0) <= EPS));
    let froze = false;
    for (const i of idx) {
      const [a, b] = tokensOf(pools[i]);
      if (binding.has(a) || binding.has(b)) {
        active[i] = false;
        froze = true;
      }
    }
    if (!froze) break; // no progress; nothing further to hand out
  }
}
