import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { discoverPools, type DiscoveryProbe, type DiscoveryResult } from "@/lib/data/discover";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// Hourly-cached, server-side stable/stable V4 pool discovery for the create flow. The browser GETs
// /api/pools/<chainId>; the result is recomputed at most once per hour (Next Data Cache), so the
// upstream subgraph/gateway is hit rarely and the Graph key + gateway headers stay server-side.

export const runtime = "nodejs";
// Next's route-segment `revalidate` must be a static literal (Turbopack in Next 16 no longer
// evaluates an imported identifier here) — keep it in sync with POOLS_REVALIDATE_SECONDS (3600),
// which is still used below for the unstable_cache TTL.
export const revalidate = 3600;

// The upstreams flap: ExploreStats has been observed serving 94 V4 pools on Base and then 0 within
// the same hour, and `topV4Pools(chain: BASE)` answers `null` outright at times. Caching that zero
// like a real answer blanked a whole chain's create flow for the full hour, so:
//   * an empty discovery THROWS below — unstable_cache does not store a rejected promise, so the
//     bad snapshot is never pinned and the next request retries;
//   * the last non-empty result per (chain, product) is kept in-process and served as a `stale`
//     fallback meanwhile. Per-process and lost on restart: a cushion, not a guarantee.
const lastGood = new Map<string, DiscoveryResult & { updatedAt: number }>();

class EmptyDiscovery extends Error {
  // Carries the upstreams that were queried, so the "nothing found" answer can name where we looked
  // rather than leaving the user to guess whether the chain is unsupported or the app is broken.
  constructor(readonly tried: DiscoveryProbe[]) {
    super("discovery returned no pools");
  }
}

// Per-chain cached discovery. unstable_cache keys on (chainId, stableOnly); the hour TTL drives refresh.
function cachedDiscover(chainId: number, stableOnly: boolean) {
  return unstable_cache(
    async () => {
      const r = await discoverPools(chainId, { stableOnly });
      if (r.pools.length === 0) throw new EmptyDiscovery(r.tried); // never cache a blank chain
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
  const key = `${chainId}:${stableOnly}`;
  try {
    const data = await cachedDiscover(chainId, stableOnly);
    lastGood.set(key, data);
    return NextResponse.json(
      { chainId, ...data },
      {
        // Let the browser/CDN reuse for a few minutes; revalidation happens server-side hourly.
        headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" },
      },
    );
  } catch (e) {
    const fallback = lastGood.get(key);
    if (fallback) {
      return NextResponse.json(
        { chainId, ...fallback, stale: true },
        // Short window: we want the next request to try the upstream again soon.
        { headers: { "cache-control": "public, max-age=60" } },
      );
    }
    // No pools and nothing to fall back on. An empty upstream is not a server fault, so answer 200
    // with an empty list and let the UI say "no pools here" instead of showing an error.
    if (e instanceof EmptyDiscovery) {
      return NextResponse.json(
        { chainId, source: "empty", pools: [], tried: e.tried, updatedAt: Date.now() },
        { headers: { "cache-control": "public, max-age=60" } },
      );
    }
    const message = e instanceof Error ? e.message : "discovery failed";
    return NextResponse.json({ chainId, source: "error", pools: [], error: message }, { status: 502 });
  }
}
