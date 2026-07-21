import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { discoverPools } from "@/lib/data/discover";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// Hourly-cached, server-side stable/stable V4 pool discovery for the create flow. The browser GETs
// /api/pools/<chainId>; the result is recomputed at most once per hour (Next Data Cache), so the
// upstream subgraph/gateway is hit rarely and the Graph key + gateway headers stay server-side.

export const runtime = "nodejs";
// Next's route-segment `revalidate` must be a static literal (Turbopack in Next 16 no longer
// evaluates an imported identifier here) — keep it in sync with POOLS_REVALIDATE_SECONDS (3600),
// which is still used below for the unstable_cache TTL.
export const revalidate = 3600;

// Per-chain cached discovery. unstable_cache keys on (chainId, stableOnly); the hour TTL drives refresh.
function cachedDiscover(chainId: number, stableOnly: boolean) {
  return unstable_cache(
    async () => {
      const r = await discoverPools(chainId, { stableOnly });
      return { ...r, updatedAt: Date.now() };
    },
    [stableOnly ? "stable-pools" : "all-pools", String(chainId)],
    { revalidate: POOLS_REVALIDATE_SECONDS, tags: [`pools-${chainId}`] },
  )();
}

export async function GET(req: Request, props: { params: Promise<{ chainId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  if (!Number.isInteger(chainId) || chainId <= 0) {
    return NextResponse.json({ error: `bad chainId ${params.chainId}` }, { status: 400 });
  }
  // Volatile discovery passes ?stableOnly=false; default (Stable) keeps stable/stable pairs.
  const stableOnly = new URL(req.url).searchParams.get("stableOnly") !== "false";
  try {
    const data = await cachedDiscover(chainId, stableOnly);
    return NextResponse.json(
      { chainId, ...data },
      {
        // Let the browser/CDN reuse for a few minutes; revalidation happens server-side hourly.
        headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" },
      },
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : "discovery failed";
    return NextResponse.json({ chainId, source: "error", pools: [], error: message }, { status: 502 });
  }
}
