import { NextResponse } from "next/server";
import { EmptyPrices, gatewayStale } from "@/lib/data/gatewayPrices";
import { parseChainId } from "@/lib/server/chainRoute";
import { cachedPrices, lastGoodPrices, pricesKey } from "@/lib/server/tokenPrices";

// Hourly-cached, server-side Uniswap-API token USD prices (the primary pricing source). The browser
// GETs /api/prices/<chainId>; the token→USD map is recomputed at most once per hour, keeping the
// gateway headers server-side. Mirrors /api/pools — including, since task_078, its guards: an empty
// map from a gateway chain is never cached, the failure is logged to the durable sink, and the last
// good map is served as `stale` meanwhile. Until then this route had the shape of /api/pools and
// none of its defences, and `{"prices":{}}` with a 200 was a perfectly cacheable success. The cache
// and the cushion live in lib/server/tokenPrices since task_126: discovery reads the same map.

// Route-segment `revalidate` must be a static literal (Next 16 / Turbopack); keep in sync with
// POOLS_REVALIDATE_SECONDS (3600), still used for the unstable_cache TTL in lib/server/tokenPrices.
export const revalidate = 3600;

export async function GET(_req: Request, props: { params: Promise<{ chainId: string }> }) {
  const { chainId: raw } = await props.params;
  const chainId = parseChainId(raw);
  if (chainId === undefined) {
    return NextResponse.json({ error: `bad chainId ${raw}` }, { status: 400 });
  }
  try {
    const data = await cachedPrices(chainId);
    lastGoodPrices.set(pricesKey(chainId), data);
    // A gateway snapshot older than GATEWAY_STALE_MS is still served, but marked `stale` (task_198).
    return NextResponse.json(
      { chainId, ...data, ...(gatewayStale(data.dataAt, Date.now()) ? { stale: true } : {}) },
      { headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" } },
    );
  } catch (e) {
    const fallback = await lastGoodPrices.get(pricesKey(chainId));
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
