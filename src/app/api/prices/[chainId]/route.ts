import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { EmptyPrices, fetchGatewayTokenPricesStrict } from "@/lib/data/gatewayPrices";
import { parseChainId } from "@/lib/server/chainRoute";
import { logHealthLine } from "@/lib/server/healthLog";
import { Cushion } from "@/lib/server/cushion";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// Hourly-cached, server-side Uniswap-API token USD prices (the primary pricing source). The browser
// GETs /api/prices/<chainId>; the token→USD map is recomputed at most once per hour, keeping the
// gateway headers server-side. Mirrors /api/pools — including, since task_078, its guards: an empty
// map from a gateway chain is never cached, the failure is logged to the durable sink, and the last
// good map is served as `stale` meanwhile. Until then this route had the shape of /api/pools and
// none of its defences, and `{"prices":{}}` with a 200 was a perfectly cacheable success.

// Route-segment `revalidate` must be a static literal (Next 16 / Turbopack); keep in sync with
// POOLS_REVALIDATE_SECONDS (3600), still used for the unstable_cache TTL below.
export const revalidate = 3600;

type PricesPayload = { prices: Record<string, number>; source: "gateway" | "none"; updatedAt: number };
// Memory over a file in SNAPSHOT_DIR, the same two-tier cushion /api/pools uses (task_115).
const lastGood = new Cushion<PricesPayload>();

function cachedPrices(chainId: number) {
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
            key: `token-prices,${chainId}`,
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

export async function GET(_req: Request, props: { params: Promise<{ chainId: string }> }) {
  const { chainId: raw } = await props.params;
  const chainId = parseChainId(raw);
  if (chainId === undefined) {
    return NextResponse.json({ error: `bad chainId ${raw}` }, { status: 400 });
  }
  try {
    const data = await cachedPrices(chainId);
    lastGood.set(`token-prices,${chainId}`, data);
    return NextResponse.json(
      { chainId, ...data },
      { headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" } },
    );
  } catch (e) {
    const fallback = await lastGood.get(`token-prices,${chainId}`);
    if (fallback) {
      return NextResponse.json(
        { chainId, ...fallback, stale: true },
        { headers: { "cache-control": "public, max-age=60" } },
      );
    }
    // Nothing to fall back on. Not a 200: an empty map is what the client would treat as "everything
    // is unpriced" and it is not entitled to cache that for its own five minutes as a result.
    const message = e instanceof Error ? e.message : "price fetch failed";
    const source = e instanceof EmptyPrices ? "empty" : "error";
    return NextResponse.json({ chainId, prices: {}, source, error: message }, { status: 502 });
  }
}
