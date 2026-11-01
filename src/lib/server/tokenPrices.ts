import { unstable_cache } from "next/cache";
import { fetchGatewayTokenPricesStrict } from "@/lib/data/gatewayPrices";
import { logHealthLine } from "@/lib/server/healthLog";
import { Cushion } from "@/lib/server/cushion";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// The chain's token → USD map, hourly-cached, and the last good copy under it. Lives here rather than
// in /api/prices because it has two readers since task_126: the route, and pool discovery, which
// values each subgraph row by its token amounts × this map instead of trusting the index's own TVL.
// One cache entry for both — discovery must not ask the gateway a second time for the same map.

export type PricesPayload = { prices: Record<string, number>; source: "gateway" | "none"; updatedAt: number; /** Stablecoins priced from a pooled stablecoin, not by the gateway (task_196). */ derived?: string[]; /** Time of the gateway's own data, epoch ms (task_198). */ dataAt?: number };
// Memory over a file in SNAPSHOT_DIR, the same two-tier cushion /api/pools uses (task_115).
export const lastGoodPrices = new Cushion<PricesPayload>();
export const pricesKey = (chainId: number) => `token-prices,${chainId}`;

export function cachedPrices(chainId: number) {
  return unstable_cache(
    async (): Promise<PricesPayload> => {
      try {
        return { ...(await fetchGatewayTokenPricesStrict(chainId)), updatedAt: Date.now() };
      } catch (e) {
        // Logged here, the one place both the foreground request and the background revalidation
        // pass through — see the same comment in /api/pools.
        logHealthLine(
          JSON.stringify({
            evt: "cache.revalidate.failed",
            t: Date.now(),
            key: pricesKey(chainId),
            reason: e instanceof Error ? e.message : "price fetch failed",
            version: process.env.APP_COMMIT || "dev",
          }),
        );
        throw e;
      }
    },
    ["token-prices", String(chainId)],
    { revalidate: POOLS_REVALIDATE_SECONDS, tags: [`prices-${chainId}`] },
  )();
}

/**
 * The map discovery prices its rows with: the cached one, or the last good one while the gateway is
 * failing. Throws only when there is neither — and then discovery has nothing to value a subgraph row
 * with, so the subgraph probe fails and discovery moves on to the gateway, as for any other error.
 */
export async function tokenPricesUsd(chainId: number): Promise<Record<string, number>> {
  try {
    const data = await cachedPrices(chainId);
    lastGoodPrices.set(pricesKey(chainId), data);
    return data.prices;
  } catch (e) {
    const fallback = await lastGoodPrices.get(pricesKey(chainId));
    if (fallback) return fallback.prices;
    throw e;
  }
}
