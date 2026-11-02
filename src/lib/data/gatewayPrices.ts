import { exploreStatsUrl, EXPLORE_HEADERS } from "@config/discovery";
import { stablecoinsFor } from "@config/stablecoins";

// Uniswap-API token USD prices (the PRIMARY pricing source). Reuses the same explore-gateway
// ExploreStats endpoint the pool discovery uses: every pool carries per-token `price.value` in USD, so
// one fetch yields a token-address → USD map covering the chain's most liquid tokens. Server-side only
// (gateway headers stay off the client). Returns {} on an unsupported chain.
type GwSeriesEnd = { end?: number | string | null } | null;
type GwToken = { address?: string; price?: { value?: number } | null; priceHistoryHour?: GwSeriesEnd; priceHistoryDay?: GwSeriesEnd };
type GwPool = { token0: GwToken; token1: GwToken };

/**
 * How old the gateway's numbers may be before they stop counting as current (task_198). ExploreStats
 * froze on Arbitrum from 2026-10-20 09:11Z: 200, every pool present, the same prices and volumes for
 * days. The hourly price series is refreshed with the snapshot, so its `end` is the data's own clock.
 */
export const GATEWAY_STALE_MS = 3 * 3_600_000;

/** The newest `priceHistoryHour.end` (else `priceHistoryDay.end`) in the answer, epoch ms; undefined if none. */
export function gatewayDataAt(pools: readonly { token0?: GwToken | null; token1?: GwToken | null }[]): number | undefined {
  const endOf = (h: GwSeriesEnd | undefined) => {
    const v = Number(h?.end);
    return Number.isFinite(v) && v > 0 ? v * 1000 : undefined;
  };
  let hour: number | undefined;
  let day: number | undefined;
  for (const p of pools) {
    for (const t of [p.token0, p.token1]) {
      const h = endOf(t?.priceHistoryHour);
      const d = endOf(t?.priceHistoryDay);
      if (h !== undefined && (hour === undefined || h > hour)) hour = h;
      if (d !== undefined && (day === undefined || d > day)) day = d;
    }
  }
  return hour ?? day;
}

/** The data is known to be older than the threshold. Unknown age is not stale (other answer shapes). */
export const gatewayStale = (dataAt: number | undefined, now: number) => dataAt !== undefined && now - dataAt > GATEWAY_STALE_MS;

type AprRow = { aprPct?: number; aprWindowDays?: number; aprStale?: boolean };

/**
 * Withhold the APR of an answer whose snapshot is stale at `now` (task_221). Discovery already does
 * this (gatewayCandidates), but /api/pools caches its answer for POOLS_REVALIDATE_SECONDS: a snapshot
 * that crossed GATEWAY_STALE_MS inside that hour kept printing its APR under a `stale` banner. The
 * route re-decides on the request's clock, in discovery's shape: each row loses `aprPct` and
 * `aprWindowDays` and gains `aprStale: true`, and so does the answer. A fresh answer, or one with no
 * clock of its own (`dataAt` absent — on-chain, subgraph), comes back unchanged.
 */
export function withholdStaleApr<R extends AprRow, T extends { dataAt?: number; pools: R[]; aprStale?: boolean }>(data: T, now: number): T {
  if (!gatewayStale(data.dataAt, now)) return data;
  const pools = data.pools.map((p) => {
    const { aprPct: _apr, aprWindowDays: _window, ...rest } = p;
    return { ...rest, aprStale: true } as R;
  });
  return { ...data, pools, aprStale: true };
}

export async function fetchGatewayTokenPrices(chainId: number): Promise<Record<string, number>> {
  return (await gatewayPriceMap(chainId)).prices;
}

/**
 * The map plus the tokens in it that were derived rather than priced by the gateway (task_196). The
 * gateway sometimes returns a known stablecoin with `price: null` in every pool it is in (USDS on
 * Ethereum from 2026-10-23): it then vanished from the map, and every position holding it read as
 * "value unknown" — the autopilot held instead of recentering it. A token on the chain's stablecoin
 * allowlist that the gateway did not price takes the price of a gateway-priced stablecoin it is pooled
 * with. Only stable/stable: a volatile token's missing price stays missing (task_078 — a missing
 * price must not read as anything), and a stablecoin paired only with volatile tokens too.
 */
export async function gatewayPriceMap(chainId: number): Promise<{ prices: Record<string, number>; derived: string[]; dataAt?: number }> {
  const url = exploreStatsUrl(chainId);
  if (!url) return { prices: {}, derived: [] };
  const res = await fetch(url, { headers: EXPLORE_HEADERS });
  if (!res.ok) throw new Error(`explore gateway ${res.status}`);
  const json = (await res.json()) as { stats?: { poolStats?: GwPool[] } };
  const pools = json.stats?.poolStats ?? [];

  const out: Record<string, number> = {};
  for (const p of pools) {
    for (const t of [p.token0, p.token1]) {
      const a = (t?.address || "").toLowerCase();
      const v = t?.price?.value;
      if (a && typeof v === "number" && Number.isFinite(v) && v > 0 && !(a in out)) out[a] = v;
    }
  }

  const stables = new Set((stablecoinsFor(chainId) ?? []).map((a) => a.toLowerCase()));
  const derived: string[] = [];
  for (const p of pools) {
    const a0 = (p.token0?.address || "").toLowerCase();
    const a1 = (p.token1?.address || "").toLowerCase();
    for (const [a, partner] of [
      [a0, a1],
      [a1, a0],
    ]) {
      if (!a || a in out || !stables.has(a) || !stables.has(partner) || derived.includes(partner) || out[partner] === undefined) continue;
      out[a] = out[partner];
      derived.push(a);
    }
  }
  const dataAt = gatewayDataAt(pools);
  return { prices: out, derived, ...(dataAt !== undefined ? { dataAt } : {}) };
}

/** The gateway answered, and the answer priced nothing. Distinct from "no gateway for this chain". */
export class EmptyPrices extends Error {
  constructor(readonly chainId: number) {
    super("gateway returned no prices");
  }
}

/**
 * The price map the route is allowed to cache. A chain without a gateway (Unichain Sepolia) has no
 * prices by configuration and `{}` is its honest answer. A gateway chain answering `{}` is a failed
 * fetch wearing a 200 — ExploreStats has been seen returning an empty `poolStats` — and caching it
 * for an hour valued every volatile token on the chain at nothing (task_078). So that case throws:
 * unstable_cache does not store a rejected promise, the last good map keeps serving, and the next
 * request retries.
 */
export async function fetchGatewayTokenPricesStrict(
  chainId: number,
): Promise<{ prices: Record<string, number>; source: "gateway" | "none"; derived?: string[]; dataAt?: number }> {
  if (!exploreStatsUrl(chainId)) return { prices: {}, source: "none" };
  const { prices, derived, dataAt } = await gatewayPriceMap(chainId);
  if (Object.keys(prices).length === 0) throw new EmptyPrices(chainId);
  // `dataAt` travels with the map so the route and the health probe can tell a frozen upstream from a
  // quiet market (task_198). The map is still served: without it every position reads "value unknown".
  return { prices, source: "gateway", ...(derived.length ? { derived } : {}), ...(dataAt !== undefined ? { dataAt } : {}) };
}
