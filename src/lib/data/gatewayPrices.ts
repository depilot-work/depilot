import { GATEWAY_CHAINS } from "@config/discovery";
import { stablecoinsFor } from "@config/stablecoins";
import { getTokenPrices, listV4Pools } from "./dataApiV2";

// Uniswap token USD prices (the PRIMARY pricing source), from the data.v2 DataApiService (task_222):
// the tokens of the chain's top V4 pools plus its stablecoin allowlist, priced by GetTokens. Server-side
// only. Returns {} on an unsupported chain.

/**
 * How old the gateway's numbers may be before they stop counting as current (task_198). ExploreStats
 * froze on Arbitrum from 2026-10-20 09:11Z (200, the same prices for days) and was retired on
 * 2026-11-02. data.v2 carries no data clock, so `dataAt` is now the time of the last successful answer:
 * "stale" means the service has not answered for this long and the cache is serving that answer.
 */
export const GATEWAY_STALE_MS = 3 * 3_600_000;

/** How many ListPools pages (100 each) the price map draws its tokens from. */
export const PRICE_POOL_PAGES = 3;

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
 * gateway sometimes leaves a known stablecoin unpriced (USDS on Ethereum from 2026-10-23): it then
 * vanished from the map, and every position holding it read as "value unknown" — the autopilot held
 * instead of recentering it. A token on the chain's stablecoin allowlist that the gateway did not price
 * takes the price of a gateway-priced stablecoin it is pooled with. Only stable/stable: a volatile
 * token's missing price stays missing (task_078 — a missing price must not read as anything), and a
 * stablecoin paired only with volatile tokens too.
 */
export async function gatewayPriceMap(
  chainId: number,
  now: () => number = Date.now,
): Promise<{ prices: Record<string, number>; derived: string[]; dataAt?: number }> {
  if (!GATEWAY_CHAINS.has(chainId)) return { prices: {}, derived: [] };
  const pools = (await listV4Pools(chainId, { pages: PRICE_POOL_PAGES })).map((r) => r.pool);
  const stables = new Set((stablecoinsFor(chainId) ?? []).map((a) => a.toLowerCase()));
  const addresses = new Set<string>(stables);
  for (const p of pools) for (const t of [p.token0, p.token1]) if (t?.address) addresses.add(t.address.toLowerCase());
  const out = await getTokenPrices(chainId, [...addresses]);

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
  // No clock in the answer: the moment it arrived is its "as of" (see GATEWAY_STALE_MS).
  return { prices: out, derived, dataAt: now() };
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
 * fetch wearing a 200 — ExploreStats was seen returning an empty `poolStats` — and caching it
 * for an hour valued every volatile token on the chain at nothing (task_078). So that case throws:
 * unstable_cache does not store a rejected promise, the last good map keeps serving, and the next
 * request retries.
 */
export async function fetchGatewayTokenPricesStrict(
  chainId: number,
): Promise<{ prices: Record<string, number>; source: "gateway" | "none"; derived?: string[]; dataAt?: number }> {
  if (!GATEWAY_CHAINS.has(chainId)) return { prices: {}, source: "none" };
  const { prices, derived, dataAt } = await gatewayPriceMap(chainId);
  if (Object.keys(prices).length === 0) throw new EmptyPrices(chainId);
  // `dataAt` travels with the map so the route and the health probe can tell a frozen upstream from a
  // quiet market (task_198). The map is still served: without it every position reads "value unknown".
  return { prices, source: "gateway", ...(derived.length ? { derived } : {}), ...(dataAt !== undefined ? { dataAt } : {}) };
}
