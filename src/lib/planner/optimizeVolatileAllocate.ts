import type { Address, Hex } from "viem";

// Volatile analogue of optimizeAllocate (src/lib/planner/optimizeAllocate.ts). Because volatile pairs
// aren't $1-par, buckets are measured in live USD VALUE, not token-par. It fills the "open new" row of
// each pool (rowId) with a USD figure, weighting deeper pools higher, without overshooting any single
// token's idle VALUE. Two phases:
//   A) balanced fill — each active pool draws usd/2 value from each of its two token buckets (the no-swap
//      half/half case), water-filled until a bucket is exhausted; freeze pools touching it; repeat.
//   B) single-sided top-off — models the in-pool balancing pre-swap: a pool whose partner bucket is
//      exhausted can still deploy funded 1:1 from its remaining side (buildVolatileAllocRow swaps that
//      side to fund the short one). Distribute each token's residual value across the pools that can use
//      it single-sided, weighted by liquidity.
// Output feeds each pool's amount input; the row builder + deriveVolatileAllocationPlan.over re-validate
// feasibility, exactly as Stable's Optimize only fills and the user executes.

export type OptimizeVolatilePool = {
  poolId: Hex;
  rowId: string; // the open-new row's state key (`${poolId}:new`)
  currency0: Address;
  currency1: Address;
  liquidity: bigint; // StateView.getLiquidity; 0n when unknown
  inRange?: boolean; // false ⇒ skipped (no two-sided deposit possible); default true
};

export type OptimizeVolatileInput = {
  pools: readonly OptimizeVolatilePool[];
  idleUsd: Record<string, number>; // lowercased token addr -> idle VALUE in USD
  hasLiquidity: boolean; // false (no StateView) -> equal weights
};

export type OptimizeVolatileResult = Record<string, string>; // rowId -> USD string ("12.34", 2dp floored)

const EPS = 1e-9;
const MIN_USD = 0.01;

function floor2(x: number): number {
  return Math.floor(x * 100) / 100;
}

const toks = (p: OptimizeVolatilePool): [string, string] => [p.currency0.toLowerCase(), p.currency1.toLowerCase()];

// Liquidity-proportional weights (relative magnitudes; equal-weight fallback). Same approach as
// optimizeAllocate.weightsFor — a plain Number ratio, no bigint pre-scaling that could zero small pools.
function weightsFor(pools: readonly OptimizeVolatilePool[], hasLiquidity: boolean): number[] {
  const total = pools.reduce((s, p) => s + (p.liquidity > 0n ? p.liquidity : 0n), 0n);
  if (!hasLiquidity || total === 0n) {
    const w = pools.length > 0 ? 1 / pools.length : 0;
    return pools.map(() => w);
  }
  const t = Number(total);
  return pools.map((p) => Number(p.liquidity > 0n ? p.liquidity : 0n) / t);
}

// Phase A: balanced max-min water-fill (mutates `left`, adds into `x`).
function fillBalanced(pools: readonly OptimizeVolatilePool[], weights: number[], left: Record<string, number>, x: number[]): void {
  const active = pools.map((_, i) => weights[i] > 0);
  // Terminates in ≤ #tokens rounds (each round exhausts ≥1 bucket and freezes touching pools).
  for (let guard = 0; guard < pools.length + Object.keys(left).length + 2; guard++) {
    const idx = pools.map((_, i) => i).filter((i) => active[i]);
    const W = idx.reduce((s, i) => s + weights[i], 0);
    if (idx.length === 0 || W <= 0) break;

    const rate: Record<string, number> = {};
    for (const i of idx) {
      const [a, b] = toks(pools[i]);
      const r = weights[i] / W / 2;
      rate[a] = (rate[a] ?? 0) + r;
      rate[b] = (rate[b] ?? 0) + r;
    }

    let S = Infinity;
    for (const [t, r] of Object.entries(rate)) if (r > EPS) S = Math.min(S, (left[t] ?? 0) / r);
    if (!isFinite(S)) break;

    for (const i of idx) x[i] += (S * weights[i]) / W;
    for (const [t, r] of Object.entries(rate)) left[t] = (left[t] ?? 0) - r * S;

    const binding = new Set(Object.keys(rate).filter((t) => (left[t] ?? 0) <= EPS));
    let froze = false;
    for (const i of idx) {
      const [a, b] = toks(pools[i]);
      if (binding.has(a) || binding.has(b)) {
        active[i] = false;
        froze = true;
      }
    }
    if (!froze) break;
  }
}

// Phase B: distribute each token's leftover VALUE to pools that can deploy it single-sided (partner
// bucket exhausted). Funds 1:1 in value — a single-sided open of $v consumes ~$v of the funded side
// (swap half, keep half). One bounded pass over tokens.
function fillSingleSided(pools: readonly OptimizeVolatilePool[], weights: number[], left: Record<string, number>, x: number[]): void {
  const tokens = new Set<string>();
  pools.forEach((p) => toks(p).forEach((t) => tokens.add(t)));
  for (const t of tokens) {
    const res = left[t] ?? 0;
    if (res <= EPS) continue;
    const touch = pools.map((_, i) => i).filter((i) => toks(pools[i]).includes(t) && weights[i] > 0);
    // Prefer pools whose OTHER side is exhausted (genuine single-sided); fall back to any toucher.
    const eligible = touch.filter((i) => {
      const [a, b] = toks(pools[i]);
      const other = a === t ? b : a;
      return (left[other] ?? 0) <= EPS;
    });
    const target = eligible.length ? eligible : touch;
    const W = target.reduce((s, i) => s + weights[i], 0);
    if (W <= 0) continue;
    for (const i of target) x[i] += (res * weights[i]) / W;
    left[t] = 0;
  }
}

export function optimizeVolatileAllocate(input: OptimizeVolatileInput): OptimizeVolatileResult {
  // Out-of-range pools can't take a two-sided deposit — skip (matches optimizeAllocate).
  const pools = input.pools.filter((p) => p.inRange !== false);
  if (pools.length === 0) return {};

  const weights = weightsFor(pools, input.hasLiquidity);
  const left: Record<string, number> = {};
  for (const [k, v] of Object.entries(input.idleUsd)) left[k] = v;
  const x = pools.map(() => 0);

  fillBalanced(pools, weights, left, x);
  fillSingleSided(pools, weights, left, x);

  const out: OptimizeVolatileResult = {};
  pools.forEach((p, i) => {
    const usd = floor2(x[i]);
    if (usd >= MIN_USD) out[p.rowId] = usd.toString();
  });
  return out;
}
