import type { Address, Hex } from "viem";
import { EPS, fillBalanced, floor2, MIN_USD, tokensOf, weightsFor } from "./waterfill";

// Volatile analogue of optimizeAllocate (src/lib/planner/optimizeAllocate.ts). Because volatile pairs
// aren't $1-par, buckets are measured in live USD VALUE, not token-par. It fills the "open new" row of
// each pool (rowId) with a USD figure, weighting deeper pools higher, without overshooting any single
// token's idle VALUE. Two phases:
//   A) balanced fill — each active pool draws value from its two token buckets in the proportion its
//      range asks for (`share0`, half/half when omitted — the no-swap case), water-filled until a bucket
//      is exhausted; freeze pools touching it; repeat.
//   B) single-sided top-off — models the in-pool balancing pre-swap: a pool whose partner bucket is
//      exhausted can still deploy funded 1:1 from its remaining side (buildVolatileAllocRow swaps that
//      side to fund the short one). Distribute each token's residual value across the pools that can use
//      it single-sided, weighted by depth.
// Output feeds each pool's amount input; the row builder + deriveVolatileAllocationPlan.over re-validate
// feasibility, exactly as Stable's Optimize only fills and the user executes.

export type OptimizeVolatilePool = {
  poolId: Hex;
  rowId: string; // the open-new row's state key (`${poolId}:new`)
  currency0: Address;
  currency1: Address;
  liquidity: bigint; // StateView.getLiquidity; 0n when unknown
  inRange?: boolean; // false ⇒ skipped (no two-sided deposit possible); default true
  share0?: number; // value share of currency0 the open-new row's range asks for; default ½
  // Decimals and USD prices turn L into USD depth so pairs compare (task_148; see WeightedPool).
  dec0?: number;
  dec1?: number;
  price0?: number;
  price1?: number;
};

export type OptimizeVolatileInput = {
  pools: readonly OptimizeVolatilePool[];
  idleUsd: Record<string, number>; // lowercased token addr -> idle VALUE in USD
  hasLiquidity: boolean; // false (no StateView) -> equal weights
};

export type OptimizeVolatileResult = Record<string, string>; // rowId -> USD string ("12.34", 2dp floored)

const toks = tokensOf;

// Phase B: distribute each token's leftover VALUE to pools that can deploy it single-sided (partner
// bucket exhausted). Funds 1:1 in value — a single-sided open of $v consumes ~$v of the funded side
// (keep its range share, swap the rest), whatever the proportion. One bounded pass over tokens.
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
