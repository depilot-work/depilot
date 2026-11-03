import { type Address, type Hex, getAddress } from "viem";
import { GATEWAY_CHAINS } from "@config/discovery";
import { stablecoinsFor } from "@config/stablecoins";
import { feeAprPct, isV4PoolId, looksStable, type PoolCandidate, type PoolDay } from "./pools";
import { ZERO_HOOKS, resolvePoolKeyParams, verifyPoolKey, yieldToLoop } from "./poolKey";
import { gatewayStale } from "./gatewayPrices";
import { finite, listV4Pools, type DaPool, type DaToken, type RankedPool } from "./dataApiV2";

export { resolvePoolKeyParams } from "./poolKey";

// Pool discovery and per-pool facts from the Uniswap data API (data.v2 DataApiService, task_222 —
// explore.v1 ExploreStats and the interface GraphQL were retired on 2026-11-02). Server-side only.
//
// data.v2 reports each pool's own fee, tickSpacing and hooks, so the PoolKey is VERIFIED against the
// poolId (one keccak) rather than recovered by brute force; {@link resolvePoolKeyParams} stays as the
// fallback for a pool whose reported pair does not reproduce its id.

const NATIVE = "0x0000000000000000000000000000000000000000";
const addrOf = (t: DaToken | undefined): string => ((t?.address || "").trim() === "" ? NATIVE : (t?.address as string));
const hookless = (p: DaPool) => !p.hookAddress || p.hookAddress.toLowerCase() === NATIVE;
/** What a swap pays: the dynamic/effective fee where reported, else the static tier. */
const chargedFee = (p: DaPool): number => finite(p.effectiveFee) ?? finite(p.feeTier) ?? 0;

/** How many ListPools pages (100 each) discovery reads: Ethereum's 300th hookless pool sits near $54k TVL. */
export const DISCOVERY_PAGES = 5;
/** Pages behind the per-pool APR map (every V4 pool, hooked too). */
export const APR_MAP_PAGES = 3;

/**
 * The pool's fee APR in percent: data.v2's own (`stats.apr`, net of the protocol fee) when it gives
 * one, else 1-day volume × the charged fee over TVL — the formula the app used before task_222.
 */
function poolAprPct(r: RankedPool): number | undefined {
  const apr = finite(r.stats?.apr);
  if (apr !== undefined && apr >= 0) return apr;
  return feeAprPct((finite(r.stats?.volume1d) ?? 0) * (chargedFee(r.pool) / 1e6), finite(r.stats?.tvl));
}

/// Fetch hookless V4 pools for `chainId` from the data API. `stableOnly` (default true) keeps only
/// stable/stable pairs (the Stable product); false returns any hookless pair (Volatile discovery).
/// `minTvlUsd` drops dust/spam pools; `first` caps the result count (already TVL-ordered).
export async function fetchGatewayPools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number; stableOnly?: boolean } = {},
): Promise<PoolCandidate[]> {
  if (!GATEWAY_CHAINS.has(chainId)) return [];
  const pools = await fetchGatewayPoolStats(chainId);
  return gatewayCandidates(chainId, pools, { ...opts, dataAt: Date.now() });
}

/** ListPools as it comes: the chain's hookless V4 pools, keys unverified. [] on a non-gateway chain. */
export type GatewayPoolStat = RankedPool;
export async function fetchGatewayPoolStats(chainId: number): Promise<GatewayPoolStat[]> {
  if (!GATEWAY_CHAINS.has(chainId)) return [];
  return listV4Pools(chainId, { hookless: true, pages: DISCOVERY_PAGES });
}

/// The hookless V4 pools of a ListPools answer as PoolCandidates — the body of
/// {@link fetchGatewayPools}. `onlyIds` (lowercase poolIds) limits the work to those pools. `dataAt`
/// is when the answer arrived; an answer served from cache past GATEWAY_STALE_MS keeps its TVL and
/// loses its APR (task_218).
export async function gatewayCandidates(
  chainId: number,
  pools: GatewayPoolStat[],
  opts: { first?: number; minTvlUsd?: number; stableOnly?: boolean; onlyIds?: ReadonlySet<string>; now?: number; dataAt?: number } = {},
): Promise<PoolCandidate[]> {
  const dataAt = opts.dataAt;
  const aprStale = gatewayStale(dataAt, opts.now ?? Date.now());
  const allow = stablecoinsFor(chainId);
  const allowSet = allow ? new Set(allow.map((a) => a.toLowerCase())) : null;
  const minTvl = opts.minTvlUsd ?? 0;
  // ListPools carries no token prices, so there is no peg guard here: allowlist OR symbol is the
  // stable test (an incomplete per-chain allowlist must not exclude a real stable).
  const isStable = (t: DaToken | undefined): boolean => (allowSet?.has((t?.address || "").toLowerCase()) ?? false) || looksStable(t?.symbol);

  const stableOnly = opts.stableOnly ?? true;
  const out: PoolCandidate[] = [];
  for (const r of pools) {
    const p = r.pool;
    if (!isV4PoolId(p.poolId)) continue; // a V4 poolId is bytes32 (V2/V3 = 20-byte addr)
    if (!hookless(p)) continue;
    if (opts.onlyIds && !opts.onlyIds.has(p.poolId.toLowerCase())) continue;
    if (stableOnly && (!isStable(p.token0) || !isStable(p.token1))) continue;
    const tvl = finite(r.stats?.tvl);
    if ((tvl ?? 0) < minTvl) continue;

    try {
      let c0 = getAddress(addrOf(p.token0));
      let c1 = getAddress(addrOf(p.token1));
      let s0 = p.token0?.symbol;
      let s1 = p.token1?.symbol;
      let d0 = finite(p.token0?.decimals) ?? (c0 === NATIVE ? 18 : undefined);
      let d1 = finite(p.token1?.decimals) ?? (c1 === NATIVE ? 18 : undefined);
      if (BigInt(c0) > BigInt(c1)) {
        [c0, c1] = [c1, c0];
        [s0, s1] = [s1, s0];
        [d0, d1] = [d1, d0];
      }
      await yieldToLoop();
      const key = keyOf(p, c0, c1, ZERO_HOOKS);
      if (!key) continue; // nothing reproduces the poolId with hooks=0 → not usable
      const aprPct = aprStale ? undefined : poolAprPct(r);
      out.push({
        poolId: p.poolId.toLowerCase() as Hex,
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
        // Only when there is an APR to qualify.
        aprWindowDays: aprPct == null ? undefined : 1,
        ...(aprStale ? { aprStale: true } : {}),
        ...(dataAt !== undefined ? { dataAt } : {}),
        source: "gateway",
      });
    } catch {
      continue; // a pool with a malformed token address must not fail the whole discovery
    }
  }

  out.sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
  return opts.first ? out.slice(0, opts.first) : out;
}

/** The reported fee/tickSpacing checked against the poolId; the brute-force recovery when they do not fit. */
function keyOf(p: DaPool, c0: Address, c1: Address, hooks: Address): { fee: number; tickSpacing: number } | null {
  const fee = finite(p.feeTier);
  const ts = finite(p.tickSpacing);
  if (fee !== undefined && ts !== undefined) return verifyPoolKey(p.poolId, c0, c1, Math.round(fee), Math.round(ts), hooks);
  return hooks.toLowerCase() === NATIVE ? resolvePoolKeyParams(p.poolId, c0, c1, chargedFee(p)) : null;
}

/// Per-pool fee APR and TVL for a whole chain, keyed by lowercase poolId — every V4 pool of the first
/// {@link APR_MAP_PAGES} pages, hooked too, no stable filter: a manager's pool must be findable here
/// whatever it trades. Same APR as the discovery path, so a pool reads the same number on both.
/**
 * Что гейтвей знает про один пул. До task_066 отсюда возвращались только два числа, а пара, fee и
 * хук выбрасывались — при том что приходят они тем же самым запросом. Страница пула на сетях без
 * сабграфа из-за этого не могла показать вообще ничего, хотя данные лежали в ответе.
 *
 * `tickSpacing` тут нет: этой карте он не нужен (его знает держатель позиции), а страница пула берёт
 * его из {@link fetchGatewayPool}.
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
  /** The answer is older than GATEWAY_STALE_MS: `aprPct` withheld (task_218). */
  aprStale?: boolean;
  /** When the answer arrived, epoch ms (data.v2 carries no clock of its own). */
  dataAt?: number;
};

export async function fetchGatewayPoolAprs(chainId: number, now: number = Date.now()): Promise<Record<string, GatewayPoolFacts>> {
  if (!GATEWAY_CHAINS.has(chainId)) return {};
  const pools = await listV4Pools(chainId, { pages: APR_MAP_PAGES });
  // Fresh from the service: the answer's time is now. The rule stays for a caller holding an old map.
  const dataAt = now;
  const aprStale = gatewayStale(dataAt, now);
  const out: Record<string, GatewayPoolFacts> = {};
  for (const r of pools) {
    const p = r.pool;
    if (!isV4PoolId(p.poolId)) continue; // bytes32 ⇒ V4; a V2/V3 address must never answer for a poolId
    const fee = finite(p.feeTier);
    out[p.poolId.toLowerCase()] = {
      tvlUsd: finite(r.stats?.tvl),
      aprPct: aprStale ? undefined : poolAprPct(r),
      currency0: addrOf(p.token0),
      currency1: addrOf(p.token1),
      symbol0: p.token0?.symbol,
      symbol1: p.token1?.symbol,
      fee,
      hooks: hookless(p) ? undefined : p.hookAddress,
      ...(aprStale ? { aprStale: true } : {}),
      dataAt,
    };
  }
  return out;
}

/**
 * The map as it reads at `now` (task_222). data.v2 has no clock, so a freshly fetched map is never
 * stale; a map the cache keeps serving while the service is down is, once its `dataAt` is past
 * GATEWAY_STALE_MS — and then its APRs go, its TVLs stay, as task_218 had it for a frozen snapshot.
 */
export function withholdStaleFacts(map: Record<string, GatewayPoolFacts>, now: number): Record<string, GatewayPoolFacts> {
  const out: Record<string, GatewayPoolFacts> = {};
  for (const [id, f] of Object.entries(map)) {
    if (f.aprStale || !gatewayStale(f.dataAt, now)) out[id] = f;
    else {
      const { aprPct: _apr, ...rest } = f;
      out[id] = { ...rest, aprStale: true };
    }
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

/**
 * One pool, as the Uniswap data API describes it (task_189, data.v2 since task_222). It answers for any
 * V4 pool it indexes, by poolId, with the pool's own fee, tickSpacing and hooks.
 *
 * What the retired interface GraphQL gave and data.v2 does not: token balances, transaction count,
 * creation time and the DAILY volume series behind the 14-day fee bars. Those fields stay optional and
 * come back empty (`days: []`); the page and the reserve already handle their absence.
 *
 * `feeTier` is what a swap pays (data.v2 `effectiveFee`, else the static tier); `fee` is the PoolKey
 * fee verified against the poolId, or absent when no key reproduces it (task_122).
 */
export type GatewayPoolDetail = {
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  symbol0?: string;
  symbol1?: string;
  decimals0?: number;
  decimals1?: number;
  /** The gateway's reported (effective) fee, in hundredths of a bip — what its fee estimates use. */
  feeTier?: number;
  /** The PoolKey fee, verified against the poolId; undefined when nothing reproduces it. */
  fee?: number;
  tickSpacing?: number;
  hooks: Address;
  tvlUsd?: number;
  /** Token amounts in the pool, in whole tokens. Not in data.v2 — absent. */
  tvlToken0?: number;
  tvlToken1?: number;
  /** Rolling 24-hour volume (USD). */
  volume24hUsd?: number;
  /** Fee APR (%) — data.v2 `stats.apr`, the same number the shelf and the map use. */
  aprPct?: number;
  txCount?: number;
  /** When the pool was initialised (unix seconds). */
  createdAt?: number;
  /** Daily volume and fees, newest first, up to {@link GATEWAY_HISTORY_DAYS}. data.v2 has no daily series: []. */
  days: PoolDay[];
  /** When the answer arrived, epoch ms — the cache may serve it long after (see withholdStaleFacts). */
  dataAt?: number;
};

/** How many daily rows the gateway history keeps — the fee-bar panel's fortnight. */
export const GATEWAY_HISTORY_DAYS = 14;
/** Per-pool budget. The query is one small page; a gateway that hangs must not hold a page. */
export const GATEWAY_POOL_TIMEOUT_MS = 5_000;

/**
 * One pool from the data API, or null when it does not know it — the chain is not served, the id is
 * not a V4 poolId, or ListPools finds no pool with exactly this id ("not listed"). Throws on a
 * transport failure — an HTTP error or the {@link GATEWAY_POOL_TIMEOUT_MS} budget — which the callers
 * report as the gateway not answering, a different sentence from "not listed".
 */
export async function fetchGatewayPool(chainId: number, poolId: string): Promise<GatewayPoolDetail | null> {
  if (!GATEWAY_CHAINS.has(chainId) || !isV4PoolId(poolId)) return null;
  const want = poolId.toLowerCase();
  const pools = await listV4Pools(chainId, { searchQuery: want, pageSize: 5 });
  // searchQuery is a search, not a lookup: only an exact id counts.
  const hit = pools.find((r) => r.pool.poolId.toLowerCase() === want);
  return hit ? gatewayPoolDetail(hit, Date.now()) : null;
}

function gatewayPoolDetail(r: RankedPool, dataAt: number): GatewayPoolDetail | null {
  const p = r.pool;
  let c0: Address;
  let c1: Address;
  try {
    c0 = getAddress(addrOf(p.token0));
    c1 = getAddress(addrOf(p.token1));
  } catch {
    return null; // a malformed token address: nothing on this record can be trusted to a key
  }
  let s0 = p.token0?.symbol;
  let s1 = p.token1?.symbol;
  let d0 = finite(p.token0?.decimals) ?? (c0 === NATIVE ? 18 : undefined);
  let d1 = finite(p.token1?.decimals) ?? (c1 === NATIVE ? 18 : undefined);
  if (BigInt(c0) > BigInt(c1)) {
    [c0, c1] = [c1, c0];
    [s0, s1] = [s1, s0];
    [d0, d1] = [d1, d0];
  }
  let hooks: Address = ZERO_HOOKS;
  try {
    if (!hookless(p)) hooks = getAddress(p.hookAddress as string);
  } catch {
    return null;
  }
  const key = keyOf(p, c0, c1, hooks);
  const volume24hUsd = finite(r.stats?.volume1d);
  const charged = finite(p.effectiveFee) ?? finite(p.feeTier);
  return {
    poolId: p.poolId.toLowerCase() as Hex,
    currency0: c0,
    currency1: c1,
    symbol0: s0,
    symbol1: s1,
    decimals0: d0,
    decimals1: d1,
    feeTier: charged,
    fee: key?.fee,
    tickSpacing: key?.tickSpacing ?? finite(p.tickSpacing),
    hooks,
    tvlUsd: finite(r.stats?.tvl),
    volume24hUsd,
    aprPct: poolAprPct(r),
    days: [],
    dataAt,
  };
}
