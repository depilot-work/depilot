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
  // What makes `liquidity` comparable across pairs (task_148). L is sqrt(x·y) in raw base units, so it
  // grows as √10^(dec0+dec1) and with the tokens' unit prices: DAI/USDC reads ~10⁶× the L of USDC/USDT
  // at the same depth, and ETH/USDC outweighed WBTC/USDC by 10⁶ for the same reason (task_048).
  // Decimals are applied only when every pool carries them, prices only when every pool carries both —
  // a half-normalised set would rank the pools that have them against raw L of the rest.
  dec0?: number;
  dec1?: number;
  price0?: number; // USD per whole token; Stable passes none and stays $1-par
  price1?: number;
};

export const tokensOf = (p: WeightedPool): [string, string] => [
  p.currency0.toLowerCase(),
  p.currency1.toLowerCase(),
];

// Depth-proportional weights (relative magnitudes; not normalized). Falls back to equal weights when
// there is no liquidity source or every eligible pool has zero liquidity. Uses a plain Number ratio:
// bigint pre-scaling truncated any pool whose share fell below the scale (e.g. SCALE=1e6 zeroed a pool
// at 2.8e-7 of the total, dropping it entirely), and float precision is irrelevant for a ratio we only
// compare relatively.
//
// The depth of a pool is the USD value of its active liquidity's virtual reserves. With x·y = L² in base
// units, the whole-token reserves in USD multiply to L²·p0·p1 / 10^(dec0+dec1), and at the live price
// they are equal, so each is L·√(p0·p1 / 10^(dec0+dec1)). That is independent of the spot price and of
// the range, which is why a plain factor on L is enough. Without prices it reduces to the audit's minimum
// (L / 10^((dec0+dec1)/2), exact for $1-par stables); without decimals it is the old raw L.
export function weightsFor(pools: readonly WeightedPool[], hasLiquidity: boolean): number[] {
  const raw = pools.map((p) => (p.liquidity > 0n ? Number(p.liquidity) : 0));
  const total = raw.reduce((s, x) => s + x, 0);
  if (!hasLiquidity || total === 0) {
    const w = pools.length > 0 ? 1 / pools.length : 0;
    return pools.map(() => w);
  }
  const scaled = raw.map((l, i) => l * depthScale(pools, i));
  const t = scaled.reduce((s, x) => s + x, 0);
  return scaled.map((x) => x / t);
}

const usable = (x: number | undefined): x is number => x !== undefined && Number.isFinite(x);
const priced = (x: number | undefined): x is number => usable(x) && x > 0;

/** The factor that turns pool i's L into USD depth, given what the whole set carries. */
export function depthScale(pools: readonly WeightedPool[], i: number): number {
  const p = pools[i];
  let scale = 1;
  if (pools.every((q) => usable(q.dec0) && usable(q.dec1))) scale /= Math.sqrt(10 ** (p.dec0! + p.dec1!));
  if (pools.every((q) => priced(q.price0) && priced(q.price1))) scale *= Math.sqrt(p.price0! * p.price1!);
  return scale;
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
