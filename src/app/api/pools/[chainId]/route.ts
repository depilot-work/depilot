import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { parseChainId } from "@/lib/server/chainRoute";
import { discoverPools, type DiscoveryProbe, type DiscoveryResult } from "@/lib/data/discover";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";
import { logHealthLine } from "@/lib/server/healthLog";
import { Cushion } from "@/lib/server/cushion";
import { gatewayStale, withholdStaleApr } from "@/lib/data/gatewayPrices";

// Hourly-cached, server-side stable/stable V4 pool discovery for the create flow. The browser GETs
// /api/pools/<chainId>; the result is recomputed at most once per hour (Next Data Cache), so the
// upstream gateway (and the subgraph, in reserve since task_189) is hit rarely and the Graph key +
// gateway headers stay server-side.

// No route-segment `revalidate` here, deliberately: the handler reads searchParams (below), which
// forces the route dynamic, so a segment-level revalidate can never apply. POOLS_REVALIDATE_SECONDS
// still drives the inner unstable_cache TTL, which is what actually caches this response.

// The upstreams flap: ExploreStats has been observed serving 94 V4 pools on Base and then 0 within
// the same hour, and `topV4Pools(chain: BASE)` answers `null` outright at times. Caching that zero
// like a real answer blanked a whole chain's create flow for the full hour, so:
//   * an empty discovery THROWS below — unstable_cache does not store a rejected promise, so the
//     bad snapshot is never pinned and the next request retries;
//   * the last non-empty result per (chain, product) is kept and served as a `stale` fallback
//     meanwhile. It used to be per-process and lost on restart — "a cushion, not a guarantee" —
//     and on 2026-09-08 a deploy during a gateway outage emptied it for 35 minutes of blank Base
//     (task_115). It is now a Cushion: memory over a JSON file in SNAPSHOT_DIR that a new process
//     reads on its first miss.

const lastGood = new Cushion<Omit<DiscoveryResult, "probes"> & { updatedAt: number }>();

class EmptyDiscovery extends Error {
  // Carries the upstreams that were queried, so the "nothing found" answer can name where we looked
  // rather than leaving the user to guess whether the chain is unsupported or the app is broken.
  constructor(readonly tried: DiscoveryProbe[]) {
    super("discovery returned no pools");
  }
}

// Per-chain cached discovery. unstable_cache keys on (chainId, stableOnly); the hour TTL drives refresh.
//
// The throw is logged before it leaves, and that is the whole of task_072's second half. When this
// function runs in the FOREGROUND the caller below catches it and answers from `lastGood` with
// `stale: true` — visible. When it runs as unstable_cache's BACKGROUND revalidation, the exception
// never reaches a request handler: Next swallows it, the cache keeps serving the expired entry, and
// the only trace is a line Next itself prints to a 2 MB ring that dies with the container. That is
// how 717 failures over 72 hours produced `failed: []`, `health.probe.failed` empty and 863 green
// synthetic runs.
//
// Logging here rather than at the call site is deliberate: this is the one place both paths pass
// through. The sink is the durable NDJSON of task_063, so the record outlives the deploy that would
// otherwise erase it.
function cachedDiscover(chainId: number, stableOnly: boolean) {
  return unstable_cache(
    async () => {
      const key = `${stableOnly ? "stable-pools" : "all-pools"},${chainId}`;
      let r: DiscoveryResult;
      try {
        r = await discoverPools(chainId, { stableOnly });
      } catch (e) {
        logHealthLine(
          JSON.stringify({
            evt: "cache.revalidate.failed",
            t: Date.now(),
            key,
            reason: e instanceof Error ? e.message : "discovery failed",
            version: process.env.APP_COMMIT || "dev",
          }),
        );
        throw e;
      }
      // `probes` goes to the log and stays off the wire: `tried` is what the client, check:pools and
      // the duty's checklist read, and its shape does not change. What changes is that a "no pools"
      // line now says how each source answered — `{source:"subgraph",outcome:"error",ms:5002,
      // detail:"TimeoutError"}` instead of the bare name (task_120).
      const { probes, ...wire } = r;
      // The gateway had nothing and the reserve (the subgraph) served the shelf (task_189). Rare by
      // design and worth a durable line: it means the primary was down or empty for this chain, and
      // `tried` says how each source answered. The subgraph-over-gateway carry of task_164 is gone with
      // the reversal — a fresh gateway answer is now always the one that goes out.
      // The same for the known-pools source (task_195): every listing was empty and the shelf stands on
      // the local list. On Base that is the normal state today, so the line is hourly there.
      if ((wire.source === "subgraph" || wire.source === "onchain") && wire.pools.length > 0) {
        logHealthLine(
          JSON.stringify({
            evt: wire.source === "subgraph" ? "discovery.reserve.served" : "discovery.onchain.served",
            t: Date.now(),
            chainId,
            key,
            kept: wire.pools.length,
            tried: probes,
            version: process.env.APP_COMMIT || "dev",
          }),
        );
      }
      if (wire.pools.length === 0) {
        logHealthLine(
          JSON.stringify({
            evt: "cache.revalidate.failed",
            t: Date.now(),
            key,
            reason: "discovery returned no pools",
            tried: probes,
            version: process.env.APP_COMMIT || "dev",
          }),
        );
        throw new EmptyDiscovery(wire.tried); // never cache a blank chain
      }
      return { ...wire, updatedAt: Date.now() };
    },
    [stableOnly ? "stable-pools" : "all-pools", String(chainId)],
    { revalidate: POOLS_REVALIDATE_SECONDS, tags: [`pools-${chainId}`] },
  )();
}

export async function GET(req: Request, props: { params: Promise<{ chainId: string }> }) {
  const { chainId: rawChainId } = await props.params;
  const chainId = parseChainId(rawChainId);
  if (chainId === undefined) {
    return NextResponse.json({ error: `bad chainId ${rawChainId}` }, { status: 400 });
  }
  // Volatile discovery passes ?stableOnly=false; default (Stable) keeps stable/stable pairs.
  const stableOnly = new URL(req.url).searchParams.get("stableOnly") !== "false";
  // The same key the cache log records, so the snapshot file is stable-pools-1.json, not 1-true.json.
  const key = `${stableOnly ? "stable-pools" : "all-pools"},${chainId}`;
  try {
    const data = await cachedDiscover(chainId, stableOnly);
    lastGood.set(key, data);
    const now = Date.now();
    return NextResponse.json(
      // The gateway's own clock decides `stale` here, as on /api/prices (task_198/218): a frozen
      // snapshot answers 200 with every pool present, and only `dataAt` says since when. The APR is
      // withheld on the same (request) clock, not only on the clock of the cached discovery (task_221).
      { chainId, ...withholdStaleApr(data, now),...(gatewayStale(data.dataAt, now) ? { stale: true } : {}) },
      {
        // Let the browser/CDN reuse for a few minutes; revalidation happens server-side hourly.
        headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" },
      },
    );
  } catch (e) {
    const fallback = await lastGood.get(key);
    if (fallback) {
      return NextResponse.json(
        // `stale` here means "the upstream failed"; a fallback whose snapshot is also past the
        // threshold loses its APR as well (task_221).
        { chainId, ...withholdStaleApr(fallback, Date.now()), stale: true },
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
