import { type Address, type Hex, keccak256, encodeAbiParameters, getAddress } from "viem";
import { exploreStatsUrl, EXPLORE_HEADERS } from "@config/discovery";
import { stablecoinsFor } from "@config/stablecoins";
import { feeAprPct, isV4PoolId, looksStable, type PoolCandidate } from "./pools";

// Pool discovery via the Uniswap "explore gateway" (the same Connect-RPC the uniswap.org Explore ›
// Pools page calls). Server-side only. Returns hookless stable/stable V4 pools as PoolCandidates.
//
// The gateway omits tickSpacing, so we recover it from the poolId: in V4
//   poolId = keccak256(abi.encode(currency0, currency1, fee, tickSpacing, hooks))
// with currency0 < currency1. tickSpacing is a small int for stable pools, so a short brute-force
// over the poolId is exact and cheap.

const ZERO_HOOKS: Address = "0x0000000000000000000000000000000000000000";
const TICK_SPACING_MAX = 2000; // covers every real stable-pool spacing (1, 10, 60, 200, customs)
const POOL_KEY_ABI = [
  { type: "address" }, // currency0
  { type: "address" }, // currency1
  { type: "uint24" }, //  fee
  { type: "int24" }, //   tickSpacing
  { type: "address" }, // hooks
] as const;

type GwToken = { address: string; symbol?: string; decimals?: number; price?: { value?: number } };
const NATIVE = "0x0000000000000000000000000000000000000000";
// The gateway returns native ETH with an EMPTY address; V4 keys native as address(0).
const addrOf = (t: GwToken): string => ((t.address || "").trim() === "" ? NATIVE : t.address);
type GwPool = {
  id: string;
  feeTier?: number;
  protocolVersion?: string;
  hook?: { address?: string };
  totalLiquidity?: { value?: number };
  volume1Day?: { value?: number };
  token0: GwToken;
  token1: GwToken;
};

/// Recover a hookless pool's tickSpacing by matching its poolId. Returns 0 if not found in range.
function resolveTickSpacing(poolId: string, currency0: Address, currency1: Address, fee: number): number {
  const target = poolId.toLowerCase();
  for (let ts = 1; ts <= TICK_SPACING_MAX; ts++) {
    const id = keccak256(encodeAbiParameters(POOL_KEY_ABI, [currency0, currency1, fee, ts, ZERO_HOOKS]));
    if (id.toLowerCase() === target) return ts;
  }
  return 0;
}

/// Fetch hookless V4 pools for `chainId` from the explore gateway. `stableOnly` (default true) keeps
/// only stable/stable pairs (the Stable product); false returns any hookless pair (Volatile discovery).
/// `minTvlUsd` drops dust/spam pools; `first` caps the result count (already TVL-ordered).
export async function fetchGatewayPools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number; stableOnly?: boolean } = {},
): Promise<PoolCandidate[]> {
  const url = exploreStatsUrl(chainId);
  if (!url) return [];

  const res = await fetch(url, { headers: EXPLORE_HEADERS });
  if (!res.ok) throw new Error(`explore gateway ${res.status}`);
  const json = (await res.json()) as { stats?: { poolStats?: GwPool[] } };
  const pools = json.stats?.poolStats ?? [];

  const allow = stablecoinsFor(chainId);
  const allowSet = allow ? new Set(allow.map((a) => a.toLowerCase())) : null;
  const minTvl = opts.minTvlUsd ?? 0;

  const isStable = (t: GwToken): boolean => {
    // Allowlist OR symbol so an incomplete per-chain allowlist never excludes a real stable; the
    // price-peg guard then rejects mislabeled / depegged tokens regardless.
    const known = (allowSet?.has((t.address || "").toLowerCase()) ?? false) || looksStable(t.symbol);
    const price = t.price?.value;
    const pegged = price == null || (price >= 0.95 && price <= 1.05);
    return known && pegged;
  };

  const stableOnly = opts.stableOnly ?? true;
  const out: PoolCandidate[] = [];
  for (const p of pools) {
    if (p.protocolVersion !== "V4") continue; // V4-only by protocol tag …
    if (!isV4PoolId(p.id)) continue; // … and by the definitive marker: a V4 poolId is bytes32 (V2/V3 = 20-byte addr)
    if (p.hook?.address) continue; // hookless only ("" / absent)
    if (stableOnly && (!isStable(p.token0) || !isStable(p.token1))) continue;
    if ((p.totalLiquidity?.value ?? 0) < minTvl) continue;

    try {
      const nat0 = (p.token0.address || "").trim() === "";
      const nat1 = (p.token1.address || "").trim() === "";
      let c0 = getAddress(addrOf(p.token0));
      let c1 = getAddress(addrOf(p.token1));
      let s0 = p.token0.symbol;
      let s1 = p.token1.symbol;
      let d0 = p.token0.decimals ?? (nat0 ? 18 : undefined);
      let d1 = p.token1.decimals ?? (nat1 ? 18 : undefined);
      if (BigInt(c0) > BigInt(c1)) {
        [c0, c1] = [c1, c0];
        [s0, s1] = [s1, s0];
        [d0, d1] = [d1, d0];
      }
      const fee = Number(p.feeTier ?? 0);
      const tvl = p.totalLiquidity?.value;
      // Fee APR from 1-day volume: dailyFees = volume1Day * feeRate (fee is feeTier in 1e-6).
      const aprPct = feeAprPct((p.volume1Day?.value ?? 0) * (fee / 1e6), tvl);
      out.push({
        poolId: p.id as Hex,
        currency0: c0,
        currency1: c1,
        fee,
        tickSpacing: resolveTickSpacing(p.id, c0, c1, fee),
        hooks: ZERO_HOOKS,
        symbol0: s0,
        symbol1: s1,
        decimals0: d0,
        decimals1: d1,
        tvlUsd: tvl,
        aprPct,
        source: "gateway",
      });
    } catch {
      continue; // a pool with a malformed token address must not fail the whole discovery
    }
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return opts.first ? out.slice(0, opts.first) : out;
}

/// Stable/stable-only gateway discovery (the Stable product surface). Thin wrapper over
/// {@link fetchGatewayPools}.
export function fetchGatewayStablePools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number } = {},
): Promise<PoolCandidate[]> {
  return fetchGatewayPools(chainId, { ...opts, stableOnly: true });
}
