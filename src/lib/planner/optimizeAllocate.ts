import type { Address, Hex } from "viem";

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
};

export type OptimizeInput = {
  pools: readonly OptimizePool[];
  idleUsd: Record<string, number>; // lowercased token address -> idle in USD ($1-par)
  source: Address | "auto"; // "auto" = all idle; an address = single-source (allocateFrom) mode
  hasLiquidity: boolean; // false (no StateView on chain) -> equal weights
};

export type OptimizeResult = Record<string, string>; // poolId -> USD string ("12.34", 2dp floored)

const EPS = 1e-9;
const MIN_USD = 0.01;

function floor2(x: number): number {
  return Math.floor(x * 100) / 100;
}

// Liquidity-proportional weights (relative magnitudes; not normalized). Falls back to equal weights
// when there is no liquidity source or every eligible pool has zero liquidity. Uses a plain
// Number(liq)/Number(total) ratio: bigint pre-scaling truncated any pool whose liquidity share fell
// below the scale (e.g. SCALE=1e6 zeroed a pool at 2.8e-7 of the total, dropping it entirely), and
// float precision is irrelevant for a ratio we only compare relatively.
function weightsFor(pools: readonly OptimizePool[], hasLiquidity: boolean): number[] {
  const total = pools.reduce((s, p) => s + (p.liquidity > 0n ? p.liquidity : 0n), 0n);
  if (!hasLiquidity || total === 0n) {
    const w = pools.length > 0 ? 1 / pools.length : 0;
    return pools.map(() => w);
  }
  const t = Number(total);
  return pools.map((p) => Number(p.liquidity > 0n ? p.liquidity : 0n) / t);
}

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

// Auto mode: max-min weighted water-fill. Each pool consumes usd/2 of each of its two tokens (the
// no-swap half/half case buildAllocLeg produces when both sides are funded). We hand out a scalar in
// proportion to weights, capped so no token bucket goes negative; each round exhausts >=1 bucket and
// freezes the pools touching it, so it terminates in <= (#tokens) rounds.
function optimizeAuto(input: OptimizeInput): OptimizeResult {
  const pools = input.pools;
  const baseW = weightsFor(pools, input.hasLiquidity);

  const left: Record<string, number> = {};
  for (const [k, v] of Object.entries(input.idleUsd)) left[k] = v;
  const tok = (p: OptimizePool): [string, string] => [p.currency0.toLowerCase(), p.currency1.toLowerCase()];

  const x = pools.map(() => 0);
  const active = pools.map((_, i) => baseW[i] > 0);

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const idx = pools.map((_, i) => i).filter((i) => active[i]);
    const W = idx.reduce((s, i) => s + baseW[i], 0);
    if (idx.length === 0 || W <= 0) break;

    // Per-token consumption rate per unit scalar S: sum of (w_p/W) over active pools touching the
    // token, halved (each pool takes half its USD from each side).
    const rate: Record<string, number> = {};
    for (const i of idx) {
      const [a, b] = tok(pools[i]);
      const r = baseW[i] / W / 2;
      rate[a] = (rate[a] ?? 0) + r;
      rate[b] = (rate[b] ?? 0) + r;
    }

    // Largest scalar that keeps every bucket non-negative.
    let S = Infinity;
    for (const [t, r] of Object.entries(rate)) {
      if (r > EPS) S = Math.min(S, (left[t] ?? 0) / r);
    }
    if (!isFinite(S)) break;

    for (const i of idx) x[i] += (S * baseW[i]) / W;
    for (const [t, r] of Object.entries(rate)) left[t] = (left[t] ?? 0) - r * S;

    // Freeze pools touching any now-exhausted bucket.
    const binding = new Set(Object.keys(rate).filter((t) => (left[t] ?? 0) <= EPS));
    let frozeAny = false;
    for (const i of idx) {
      const [a, b] = tok(pools[i]);
      if (binding.has(a) || binding.has(b)) {
        active[i] = false;
        frozeAny = true;
      }
    }
    if (!frozeAny) break; // safety: no progress
  }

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
