import { unstable_cache } from "next/cache";
import { fetchGatewayTokenPrices } from "@/lib/data/gatewayPrices";
import { handleChainRoute } from "@/lib/server/chainRoute";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// Hourly-cached, server-side Uniswap-API token USD prices (the primary pricing source). The browser
// GETs /api/prices/<chainId>; the token→USD map is recomputed at most once per hour, keeping the
// gateway headers server-side. Mirrors /api/pools.

// Route-segment `revalidate` must be a static literal (Next 16 / Turbopack); keep in sync with
// POOLS_REVALIDATE_SECONDS (3600), still used for the unstable_cache TTL below.
export const revalidate = 3600;

function cachedPrices(chainId: number) {
  return unstable_cache(
    async () => ({ prices: await fetchGatewayTokenPrices(chainId), updatedAt: Date.now() }),
    ["token-prices", String(chainId)],
    { revalidate: POOLS_REVALIDATE_SECONDS, tags: [`prices-${chainId}`] },
  )();
}

export async function GET(_req: Request, props: { params: Promise<{ chainId: string }> }) {
  return handleChainRoute(props.params, {
    load: cachedPrices,
    cacheControl: "public, max-age=300, stale-while-revalidate=3600",
    emptyPayload: { prices: {} },
    errorMessage: "price fetch failed",
  });
}
