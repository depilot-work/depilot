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
//
// The gateway's `feeTier` is not always the PoolKey's fee: on Ethereum/Arbitrum/Base it reports an
// *effective* fee (625, 3499, 125, 10990 …) rather than the static tier, so keying on it alone
// matched nothing and discarded ~80% of every chain's pools. We therefore brute-force the fee too —
// see {@link resolvePoolKeyParams}.

const ZERO_HOOKS: Address = "0x0000000000000000000000000000000000000000";
const TICK_SPACING_MAX = 2000; // covers every real stable-pool spacing (1, 10, 60, 200, customs)
// Static fee tiers a V4 pool may have been created at, to try when the gateway's reported fee does
// not reproduce the poolId. 0 covers zero-fee pools.
const STATIC_FEE_TIERS = [100, 200, 300, 400, 500, 1000, 2500, 3000, 5000, 10000, 20000, 30000, 0];
// Spacings those tiers are created with in practice. Probing the tier×spacing grid is ~180 hashes
// and, measured against every hookless V4 pool the gateway lists on all four chains, recovers
// exactly what an exhaustive tier×1..2000 sweep does (234/234) — for 1/25th of the time (4.1 s vs
// 104 s). Widening this list is cheap; widening the sweep is not.
const COMMON_TICK_SPACINGS = [1, 2, 4, 8, 10, 20, 40, 50, 60, 100, 200, 400, 600, 1200];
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

/// Recover a hookless pool's PoolKey fee + tickSpacing by matching its poolId, or null when no
/// hooks=0 key reproduces it (the pool is hooked, or its spacing is outside the searched range).
///
/// Two probes, in this order:
///  1. the static tier × common spacing grid — what an effective-fee row resolves to
///     (3499 → 3000/60, 625 → 500/10, 125 → 100/1, 20980 → 20000/400);
///  2. `gatewayFee` swept across the spacing range — where the gateway reports the true PoolKey fee
///     it is often a non-standard value no tier list would contain (Unichain USDC/USDT0 at
///     18/20/29/40, mainnet USDE/USDC at 25), and the spacing is then almost always 1, so the sweep
///     exits on its first iteration.
///
/// Order is a pure speed choice: a poolId has exactly one preimage, so whichever probe hits is the
/// right answer, and a miss is proof the pool is hooked rather than a guess gone wrong.
export function resolvePoolKeyParams(
  poolId: string,
  currency0: Address,
  currency1: Address,
  gatewayFee: number,
): { fee: number; tickSpacing: number } | null {
  const target = poolId.toLowerCase();
  const idOf = (fee: number, ts: number) =>
    keccak256(encodeAbiParameters(POOL_KEY_ABI, [currency0, currency1, fee, ts, ZERO_HOOKS])).toLowerCase();

  for (const fee of STATIC_FEE_TIERS) {
    for (const tickSpacing of COMMON_TICK_SPACINGS) {
      if (idOf(fee, tickSpacing) === target) return { fee, tickSpacing };
    }
  }
  for (let ts = 1; ts <= TICK_SPACING_MAX; ts++) {
    if (idOf(gatewayFee, ts) === target) return { fee: gatewayFee, tickSpacing: ts };
  }
  return null;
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
      const gatewayFee = Number(p.feeTier ?? 0);
      const key = resolvePoolKeyParams(p.id, c0, c1, gatewayFee);
      if (!key) continue; // no hooks=0 poolId match → hooked or exotic spacing; not usable
      const tvl = p.totalLiquidity?.value;
      // Fee APR from 1-day volume: dailyFees = volume1Day * feeRate (fee is feeTier in 1e-6). This
      // uses the gateway's *reported* fee, not the recovered PoolKey fee: where the two differ the
      // reported one is the effective fee actually charged, so it estimates earned fees better.
      const aprPct = feeAprPct((p.volume1Day?.value ?? 0) * (gatewayFee / 1e6), tvl);
      out.push({
        poolId: p.id as Hex,
        currency0: c0,
        currency1: c1,
        fee: key.fee,
        tickSpacing: key.tickSpacing,
        hooks: ZERO_HOOKS,
        symbol0: s0,
        symbol1: s1,
        decimals0: d0,
        decimals1: d1,
        tvlUsd: tvl,
        aprPct,
        // Only when there is an APR to qualify: feeAprPct returns undefined on zero/absent TVL.
        aprWindowDays: aprPct == null ? undefined : 1,
        source: "gateway",
      });
    } catch {
      continue; // a pool with a malformed token address must not fail the whole discovery
    }
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return opts.first ? out.slice(0, opts.first) : out;
}

/// Per-pool fee APR and TVL for a whole chain, keyed by lowercase poolId.
///
/// This is {@link fetchGatewayPools} with everything discovery needs stripped out, because looking a
/// *known* poolId up needs none of it. No `resolvePoolKeyParams` (that is ~180 keccaks per pool, and
/// its only product — fee and tickSpacing — is already known to whoever holds the position), no
/// stable filter, no `first`/`minTvlUsd` caps: a manager's pool must be findable here whatever it
/// trades and however small it is, or the caller would be told "no data" for a pool the gateway is
/// quite happy to describe.
///
/// Same APR methodology as the discovery path — 1-day volume × the gateway's *reported* (effective)
/// fee, over TVL — so a pool that appears in both surfaces reads the same number in both.
/**
 * Что гейтвей знает про один пул. До task_066 отсюда возвращались только два числа, а пара, fee и
 * хук выбрасывались — при том что приходят они тем же самым запросом. Страница пула на сетях без
 * сабграфа из-за этого не могла показать вообще ничего, хотя данные лежали в ответе.
 *
 * `tickSpacing` тут отсутствует намеренно: гейтвей его не отдаёт, а восстановление из poolId
 * перебором (`recoverKey` ниже) удаётся не для всех пулов. Лучше не показать поле, чем показать
 * угаданное.
 */
export type GatewayPoolFacts = {
  tvlUsd?: number;
  aprPct?: number;
  currency0?: string;
  currency1?: string;
  symbol0?: string;
  symbol1?: string;
  fee?: number;
  hooks?: string;
};

export async function fetchGatewayPoolAprs(chainId: number): Promise<Record<string, GatewayPoolFacts>> {
  const url = exploreStatsUrl(chainId);
  if (!url) return {};

  const res = await fetch(url, { headers: EXPLORE_HEADERS });
  if (!res.ok) throw new Error(`explore gateway ${res.status}`);
  const json = (await res.json()) as { stats?: { poolStats?: GwPool[] } };

  const out: Record<string, GatewayPoolFacts> = {};
  for (const p of json.stats?.poolStats ?? []) {
    if (p.protocolVersion !== "V4") continue;
    if (!isV4PoolId(p.id)) continue; // bytes32 ⇒ V4; a V2/V3 address must never answer for a poolId
    const tvl = p.totalLiquidity?.value;
    out[p.id.toLowerCase()] = {
      tvlUsd: tvl,
      aprPct: feeAprPct((p.volume1Day?.value ?? 0) * (Number(p.feeTier ?? 0) / 1e6), tvl),
      currency0: p.token0?.address,
      currency1: p.token1?.address,
      symbol0: p.token0?.symbol,
      symbol1: p.token1?.symbol,
      fee: p.feeTier === undefined ? undefined : Number(p.feeTier),
      hooks: p.hook?.address,
    };
  }
  return out;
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
/// yields 0 V4; this query is filtered to V4 server-side, so those pools surface). fee, tickSpacing
/// and hooklessness are all recovered from the poolId (the query omits the latter two and reports an
/// effective fee): a poolId that matches keccak(key) with hooks=0 IS hookless; one that never matches
/// is hooked or has an exotic spacing and is skipped. Never throws — returns [] on any upstream error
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
      const key = resolvePoolKeyParams(poolId, c0, c1, Number(p.feeTier ?? 0));
      if (!key) continue; // no hooks=0 poolId match → hooked or exotic spacing; not usable
      out.push({
        poolId,
        currency0: c0,
        currency1: c1,
        fee: key.fee,
        tickSpacing: key.tickSpacing,
        hooks: ZERO_HOOKS,
        symbol0: s0,
        symbol1: s1,
        decimals0: d0,
        decimals1: d1,
        tvlUsd: p.totalLiquidity?.value,
        aprPct: undefined, // topV4Pools omits per-pool volume → fee APR unavailable here
        aprWindowDays: undefined, // …so there is no window to qualify either
        source: "gateway",
      });
    } catch {
      continue; // a pool with a malformed token address must not fail the whole discovery
    }
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return opts.first ? out.slice(0, opts.first) : out;
}
