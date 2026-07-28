import { type Address, type Hex, keccak256, encodeAbiParameters, getAddress } from "viem";
import {
  exploreStatsUrl,
  EXPLORE_HEADERS,
  EXPLORE_GRAPHQL,
  GATEWAY_CHAIN_ENUM,
} from "@config/discovery";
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
const addrOf = (t: { address?: string | null }): string =>
  (t.address || "").trim() === "" ? NATIVE : (t.address as string);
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
      const tickSpacing = resolveTickSpacing(p.id, c0, c1, fee);
      if (tickSpacing === 0) continue; // no hooks=0 poolId match → hooked or exotic spacing; not usable
      const tvl = p.totalLiquidity?.value;
      // Fee APR from 1-day volume: dailyFees = volume1Day * feeRate (fee is feeTier in 1e-6).
      const aprPct = feeAprPct((p.volume1Day?.value ?? 0) * (fee / 1e6), tvl);
      out.push({
        poolId: p.id as Hex,
        currency0: c0,
        currency1: c1,
        fee,
        tickSpacing,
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

type V4GqlToken = { address?: string | null; symbol?: string; decimals?: number };
type V4GqlPool = {
  id: string; // base64 "V4Pool:<CHAIN>_0x<poolId>"
  feeTier?: number;
  totalLiquidity?: { value?: number };
  token0: V4GqlToken;
  token1: V4GqlToken;
};

const TOP_V4_QUERY =
  "query TopV4Pools($chain: Chain!, $first: Int!) { topV4Pools(chain: $chain, first: $first) " +
  "{ id feeTier totalLiquidity { value } token0 { address symbol decimals } " +
  "token1 { address symbol decimals } } }";

// Over-fetch the raw list: ~half of topV4Pools are hooked/exotic and dropped below, and stableOnly
// narrows further, so request the endpoint's full page and slice to `first` after filtering.
const TOP_V4_RAW_FIRST = 100;

/// Decode the base64 `V4Pool:<CHAIN>_0x<poolId>` node id to its bytes32 poolId, or null if malformed.
function decodePoolId(id: string): Hex | null {
  try {
    const m = atob(id).match(/0x[0-9a-fA-F]{64}/);
    return m ? (m[0] as Hex) : null;
  } catch {
    return null;
  }
}

/// Fetch hookless V4 pools via the Uniswap interface GraphQL `topV4Pools` query — the version-native
/// counterpart to {@link fetchGatewayPools}. Used where ExploreStats returns no V4 bucket (its top-N
/// spans all protocol versions, so on chains whose V4 TVL sits below that cutoff — e.g. Base — it
/// yields 0 V4; this query is filtered to V4 server-side, so those pools surface). tickSpacing and
/// hooklessness are both recovered from the poolId (the query omits them): a poolId that matches
/// keccak(key) with hooks=0 for some spacing IS hookless; one that never matches is hooked or has an
/// exotic spacing and is skipped. Never throws — returns [] on any upstream/parse error so discovery
/// degrades gracefully to "no pools" rather than hard-failing.
export async function fetchTopV4Pools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number; stableOnly?: boolean } = {},
): Promise<PoolCandidate[]> {
  const chain = GATEWAY_CHAIN_ENUM[chainId];
  if (!chain) return [];

  let pools: V4GqlPool[] = [];
  try {
    const res = await fetch(EXPLORE_GRAPHQL, {
      method: "POST",
      headers: { ...EXPLORE_HEADERS, "content-type": "application/json" },
      body: JSON.stringify({ query: TOP_V4_QUERY, variables: { chain, first: TOP_V4_RAW_FIRST } }),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: { topV4Pools?: V4GqlPool[] } };
    pools = json.data?.topV4Pools ?? [];
  } catch {
    return []; // network/parse error → no pools (discovery falls through to manual entry)
  }

  const allow = stablecoinsFor(chainId);
  const allowSet = allow ? new Set(allow.map((a) => a.toLowerCase())) : null;
  const minTvl = opts.minTvlUsd ?? 0;
  const stableOnly = opts.stableOnly ?? true;
  // topV4Pools carries no per-token price, so (unlike ExploreStats) there is no peg guard — the
  // allowlist + symbol test is the whole stable check.
  const isStable = (t: V4GqlToken): boolean =>
    (allowSet?.has((t.address || "").toLowerCase()) ?? false) || looksStable(t.symbol);

  const out: PoolCandidate[] = [];
  for (const p of pools) {
    const poolId = decodePoolId(p.id);
    if (!poolId || !isV4PoolId(poolId)) continue;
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
      const tickSpacing = resolveTickSpacing(poolId, c0, c1, fee);
      if (tickSpacing === 0) continue; // no hooks=0 poolId match → hooked or exotic spacing; not usable
      out.push({
        poolId,
        currency0: c0,
        currency1: c1,
        fee,
        tickSpacing,
        hooks: ZERO_HOOKS,
        symbol0: s0,
        symbol1: s1,
        decimals0: d0,
        decimals1: d1,
        tvlUsd: p.totalLiquidity?.value,
        aprPct: undefined, // topV4Pools omits per-pool volume → fee APR unavailable here
        source: "gateway",
      });
    } catch {
      continue; // a pool with a malformed token address must not fail the whole discovery
    }
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return opts.first ? out.slice(0, opts.first) : out;
}
