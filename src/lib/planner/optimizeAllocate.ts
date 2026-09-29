import type { Address, Hex } from "viem";
import { fillBalanced, floor2, MIN_USD, weightsFor } from "./waterfill";

// Weighted "water-fill" allocator for the Allocate step's Optimize button. Given the manager's idle
// stablecoin balances (in USD, $1-par) and each pool's on-chain liquidity, it decides how much USD
// to deploy into each pool — weighting deeper pools higher — WITHOUT overshooting any single token's
// idle bucket (pools share token buckets, so a naive proportional split would break the on-chain
// per-token guard). Output feeds each pool card's USD input; the user still reviews and executes.

export type OptimizePool = {
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  liquidity: bigint; // StateView.getLiquidity; 0n for a zero-liquidity / unknown pool
  // False when the live price is outside the pool's configured tick range — a two-sided deposit
  // isn't possible there, so Optimize skips it (default true when unknown).
  inRange?: boolean;
  // Token decimals, so pools of different pairs weigh by depth rather than by raw L (task_148; see
  // WeightedPool). Prices are $1-par here, so decimals are the whole normalisation.
  dec0?: number;
  dec1?: number;
};

export type OptimizeInput = {
  pools: readonly OptimizePool[];
  idleUsd: Record<string, number>; // lowercased token address -> idle in USD ($1-par)
  source: Address | "auto"; // "auto" = all idle; an address = single-source (allocateFrom) mode
  hasLiquidity: boolean; // false (no StateView on chain) -> equal weights
};

export type OptimizeResult = Record<string, string>; // poolId -> USD string ("12.34", 2dp floored)

// Single-source mode: only the source token is drawn (the other side is produced by the in-pool
// swap), so pools reduce to a plain weighted split of the source bucket. Pools not containing the
// source token are skipped (the UI renders them disabled).
function optimizeSingleSource(input: OptimizeInput, source: Address): OptimizeResult {
  const src = source.toLowerCase();
  const budget = input.idleUsd[src] ?? 0;
  const eligible = input.pools.filter(
    (p) => p.currency0.toLowerCase() === src || p.currency1.toLowerCase() === src,
  );
  const out: OptimizeResult = {};
  if (budget <= 0 || eligible.length === 0) return out;

  const w = weightsFor(eligible, input.hasLiquidity);
  const wSum = w.reduce((s, x) => s + x, 0);
  if (wSum <= 0) return out;

  eligible.forEach((p, i) => {
    const usd = floor2((budget * w[i]) / wSum);
    if (usd >= MIN_USD) out[p.poolId] = usd.toString();
  });
  return out;
}

// Auto mode: the shared balanced water-fill over every pool. Stable has no single-sided top-off
// phase — an out-of-range or one-sided stable leg is exactly what Optimize must not produce.
function optimizeAuto(input: OptimizeInput): OptimizeResult {
  const pools = input.pools;
  const weights = weightsFor(pools, input.hasLiquidity);

  const left: Record<string, number> = {};
  for (const [k, v] of Object.entries(input.idleUsd)) left[k] = v;
  const x = pools.map(() => 0);

  fillBalanced(pools, weights, left, x);

  const out: OptimizeResult = {};
  pools.forEach((p, i) => {
    const usd = floor2(x[i]);
    if (usd >= MIN_USD) out[p.poolId] = usd.toString();
  });
  return out;
}

export function optimizeAllocate(input: OptimizeInput): OptimizeResult {
  // Out-of-range pools can't take a two-sided deposit — skip them so Optimize never fills a card
  // that would deploy single-sided.
  const pools = input.pools.filter((p) => p.inRange !== false);
  if (pools.length === 0) return {};
  const scoped = { ...input, pools };
  return scoped.source === "auto" ? optimizeAuto(scoped) : optimizeSingleSource(scoped, scoped.source);
}
