import type { Address, Hex } from "viem";
import { fetchGatewayPoolStats, gatewayCandidates } from "@/lib/data/exploreGateway";
import { GATEWAY_STALE_MS, gatewayStale } from "@/lib/data/gatewayPrices";
import type { PoolCandidate } from "@/lib/data/pools";
import { RANK_PRICES_TIMEOUT_MS } from "./strategy.js";

/**
 * Pools of a chain by what they paid, for an agent that has no manager yet (task_307). `rank_pools`
 * ranks a manager's own pools — the only ones it can move into — and stays that way; this is the
 * market-wide read that comes before a manager exists.
 *
 * The data is the app's own discovery (`fetchGatewayPools`: hookless V4 pools, each PoolKey verified
 * against its poolId) — no new source. One ListPools read per chain feeds both kinds, it is cached per
 * chain so agents' calls do not multiply requests to Uniswap, and a call waits no longer than a ranking
 * does (RANK_PRICES_TIMEOUT_MS). A refresh that outlives the wait keeps running and fills the cache.
 */

export const TOP_POOLS_CHAINS: readonly number[] = [1, 130, 8453, 42161];
export const TOP_POOLS_DEFAULT_LIMIT = 10;
export const TOP_POOLS_MAX_LIMIT = 50;
/** Below this TVL a pool is not ranked: a near-empty pool's APR is noise, not an opportunity. */
export const TOP_POOLS_MIN_TVL_USD = 10_000;
/** How long one chain's answer is reused before the source is asked again. */
export const TOP_POOLS_CACHE_MS = 5 * 60_000;

export type TopPoolsKind = "stable" | "volatile";

/** One chain's hookless pools, twice over: stable/stable only, and every pair. */
export type TopPoolsSnapshot = { stable: PoolCandidate[]; all: PoolCandidate[]; dataAt: number };
/** Injected so tests do not need the network; the real one is {@link gatewayTopPoolsSource}. */
export type TopPoolsSource = (chainId: number) => Promise<TopPoolsSnapshot>;

/** `fetchGatewayPools(chainId, { stableOnly })` for both values of `stableOnly`, over a single ListPools read. */
export async function gatewayTopPoolsSource(chainId: number): Promise<TopPoolsSnapshot> {
  const stats = await fetchGatewayPoolStats(chainId);
  const dataAt = Date.now();
  const [stable, all] = await Promise.all([
    gatewayCandidates(chainId, stats, { stableOnly: true, dataAt }),
    gatewayCandidates(chainId, stats, { stableOnly: false, dataAt }),
  ]);
  return { stable, all, dataAt };
}

export type TopPool = {
  poolId: Hex;
  key: { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
  symbol0?: string;
  symbol1?: string;
  tvlUsd: number;
  /** Fee APR (%) over the last 24 hours, annualised. */
  aprPct: number;
  aprWindowDays: 1;
  source: string;
};

export type TopPoolsAnswer = {
  chainId: number;
  kind: TopPoolsKind;
  pair?: [string, string];
  limit: number;
  /** Pools under this TVL are not ranked. */
  minTvlUsd: number;
  pools: TopPool[];
  /** When the source answered (ISO, UTC); absent when it never has. */
  dataAt?: string;
  /** The data is a cached copy served because a refresh failed or is late. */
  stale: boolean;
  /** Why `pools` is empty, or why the copy is stale. */
  reason?: string;
  caveats: string[];
  next: { tool: string; why: string }[];
};

export const TOP_POOLS_CAVEATS: readonly string[] = [
  "aprPct is the pool's swap fees over the past 24 hours, annualised. It is not a forecast and not the return of a " +
    "position: a position earns only while its range holds the price, in proportion to its share of the liquidity there.",
  "A pool on this list is not thereby usable by an operator: operator actions need a price feed for the pool's tokens, " +
    "which this list does not check.",
];

const NEXT: TopPoolsAnswer["next"] = [
  { tool: "list_strategies", why: "Think Tank strategies with their pools, paper-run and backtest figures" },
  { tool: "quote_create_manager", why: "price a manager created for USDC, no gas of your own" },
  { tool: "prepare_create_manager", why: "an unsigned transaction creating a manager with the pools you pick" },
];

const STABLE_PAIR = (c: PoolCandidate, stableIds: ReadonlySet<string>) => !!c.poolId && stableIds.has(c.poolId.toLowerCase());

const norm = (s: string) => s.trim().toLowerCase();

/** Whether the pool trades exactly this pair, in either order; each side a symbol or an address. */
export function matchesPair(c: PoolCandidate, pair: readonly [string, string]): boolean {
  const side0 = [c.currency0.toLowerCase(), (c.symbol0 ?? "").toLowerCase()];
  const side1 = [c.currency1.toLowerCase(), (c.symbol1 ?? "").toLowerCase()];
  const [a, b] = [norm(pair[0]), norm(pair[1])];
  if (!a || !b) return false;
  return (side0.includes(a) && side1.includes(b)) || (side0.includes(b) && side1.includes(a));
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type TopPoolsDeps = { source?: TopPoolsSource; timeoutMs?: number; cacheMs?: number; now?: () => number };
export type TopPoolsQuery = { chainId: number; kind: TopPoolsKind; pair?: [string, string]; limit?: number };

/** A `top_pools` reader with its own per-chain cache. One per process. */
export function makeTopPools(deps: TopPoolsDeps = {}) {
  const source = deps.source ?? gatewayTopPoolsSource;
  const timeoutMs = deps.timeoutMs ?? RANK_PRICES_TIMEOUT_MS;
  const cacheMs = deps.cacheMs ?? TOP_POOLS_CACHE_MS;
  const now = deps.now ?? Date.now;
  const cache = new Map<number, TopPoolsSnapshot>();
  const inflight = new Map<number, Promise<TopPoolsSnapshot>>();

  function refresh(chainId: number): Promise<TopPoolsSnapshot> {
    let p = inflight.get(chainId);
    if (!p) {
      p = source(chainId)
        .then((snap) => {
          cache.set(chainId, snap);
          return snap;
        })
        .finally(() => inflight.delete(chainId));
      inflight.set(chainId, p);
    }
    return p;
  }

  function bounded(chainId: number): Promise<TopPoolsSnapshot> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`pool data source timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([refresh(chainId), expired]).finally(() => clearTimeout(timer));
  }

  return async function topPools(q: TopPoolsQuery): Promise<TopPoolsAnswer> {
    const limit = Math.min(TOP_POOLS_MAX_LIMIT, Math.max(1, Math.floor(q.limit ?? TOP_POOLS_DEFAULT_LIMIT)));
    const base = {
      chainId: q.chainId,
      kind: q.kind,
      ...(q.pair ? { pair: q.pair } : {}),
      limit,
      minTvlUsd: TOP_POOLS_MIN_TVL_USD,
      caveats: [...TOP_POOLS_CAVEATS],
      next: NEXT,
    };
    if (!TOP_POOLS_CHAINS.includes(q.chainId)) {
      return { ...base, pools: [], stale: false, reason: `chain ${q.chainId} is not served; chains: ${TOP_POOLS_CHAINS.join(", ")}` };
    }

    let snap = cache.get(q.chainId);
    let refreshError: string | undefined;
    if (!snap || now() - snap.dataAt > cacheMs) {
      try {
        snap = await bounded(q.chainId);
      } catch (err) {
        refreshError = errText(err);
      }
    }
    if (!snap) {
      return { ...base, pools: [], stale: false, reason: `the pool data source did not answer: ${refreshError}` };
    }

    const dataAt = new Date(snap.dataAt).toISOString();
    const stale = refreshError !== undefined;
    const staleNote = stale ? `serving the copy from ${dataAt}; refresh failed: ${refreshError}` : undefined;
    if (gatewayStale(snap.dataAt, now())) {
      return {
        ...base,
        pools: [],
        dataAt,
        stale: true,
        reason: `the pool data is older than ${GATEWAY_STALE_MS / 3_600_000} hours, so its APRs are withheld (${staleNote ?? "no refresh"})`,
      };
    }

    const stableIds = new Set(snap.stable.map((c) => (c.poolId ?? "").toLowerCase()));
    const candidates = q.kind === "stable" ? snap.stable : snap.all.filter((c) => !STABLE_PAIR(c, stableIds));
    const pools: TopPool[] = [];
    for (const c of candidates) {
      if (!c.poolId || c.aprStale) continue;
      if (typeof c.aprPct !== "number" || !Number.isFinite(c.aprPct)) continue;
      if (typeof c.tvlUsd !== "number" || !(c.tvlUsd >= TOP_POOLS_MIN_TVL_USD)) continue;
      if (q.pair && !matchesPair(c, q.pair)) continue;
      pools.push({
        poolId: c.poolId,
        key: { currency0: c.currency0, currency1: c.currency1, fee: c.fee, tickSpacing: c.tickSpacing, hooks: c.hooks },
        symbol0: c.symbol0,
        symbol1: c.symbol1,
        tvlUsd: c.tvlUsd,
        aprPct: c.aprPct,
        aprWindowDays: 1,
        source: c.source ?? "gateway",
      });
    }
    pools.sort((a, b) => b.aprPct - a.aprPct || b.tvlUsd - a.tvlUsd);
    const top = pools.slice(0, limit);

    let reason = staleNote;
    if (top.length === 0) {
      const what = `${q.kind} pools${q.pair ? ` trading ${q.pair[0]}/${q.pair[1]}` : ""}`;
      const empty =
        candidates.length === 0
          ? `the source lists no hookless ${q.kind} pools on chain ${q.chainId}`
          : `no ${what} with a 24h APR and at least $${TOP_POOLS_MIN_TVL_USD} TVL on chain ${q.chainId}`;
      reason = staleNote ? `${empty}; ${staleNote}` : empty;
    }
    return { ...base, pools: top, dataAt, stale, ...(reason ? { reason } : {}) };
  };
}
