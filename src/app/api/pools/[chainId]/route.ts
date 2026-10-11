import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { parseChainId } from "@/lib/server/chainRoute";
import { carryBackfill, carrySubgraph, discoverPools, type DiscoveryProbe, type DiscoveryResult } from "@/lib/data/discover";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";
import { logHealthLine } from "@/lib/server/healthLog";
import { Cushion } from "@/lib/server/cushion";

// Hourly-cached, server-side stable/stable V4 pool discovery for the create flow. The browser GETs
// /api/pools/<chainId>; the result is recomputed at most once per hour (Next Data Cache), so the
// upstream subgraph/gateway is hit rarely and the Graph key + gateway headers stay server-side.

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
//
// `carriedFrom` is set only on a shelf that is the previous subgraph answer standing in for a poorer
// gateway one (task_164): when the subgraph last actually answered. `updatedAt` stays the time of this
// snapshot, because that is what the discovery probe's age check is for — whether revalidation runs.
const lastGood = new Cushion<Omit<DiscoveryResult, "probes" | "backfillFailed"> & { updatedAt: number; carriedFrom?: number }>();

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
      const { probes, backfillFailed, ...wire } = r;
      // The gateway backfill timed out: put back the rows it delivered last cycle rather than cache, for
      // the whole hour, a shelf that lost them — and then overwrite the cushion with it (task_157). In the
      // durable log, not only stdout: stdout dies with every deploy.
      if (backfillFailed !== undefined) {
        const carry = carryBackfill(wire.pools, await lastGood.get(key));
        wire.pools = carry.pools;
        logHealthLine(
          JSON.stringify({
            evt: "discovery.tvl.backfill.failed",
            t: Date.now(),
            key,
            reason: backfillFailed,
            carried: carry.carried,
            kept: wire.pools.length,
            version: process.env.APP_COMMIT || "dev",
          }),
        );
      }
      // The subgraph failed or came back empty and the gateway stood in. Until task_158 the reason was
      // only logged when the stand-in was empty too, so the Base shelf sat on the gateway for days —
      // 1 pair instead of 8 — with nothing in any log saying why.
      //
      // And then it no longer stands in when it is poorer than the subgraph's last answer (task_164): on
      // Base the indexer misses its budget most cycles, and each miss cached 2 gateway pairs over 8 for
      // the hour. `served` tells the duty which of the two went out.
      const sub = probes.find((p) => p.source === "subgraph");
      if (wire.source === "gateway" && wire.pools.length > 0 && sub && sub.outcome !== "ok") {
        const now = Date.now();
        const carried = carrySubgraph(wire, await lastGood.get(key), now);
        logHealthLine(
          JSON.stringify({
            evt: "discovery.subgraph.fallback",
            t: now,
            chainId,
            key,
            kept: wire.pools.length,
            served: carried ? "carried" : "gateway",
            ...(carried ? { carriedPools: carried.pools.length, carriedAgeMin: Math.round((now - carried.carriedFrom) / 60_000) } : {}),
            tried: probes,
            version: process.env.APP_COMMIT || "dev",
          }),
        );
        if (carried) return { ...carried, updatedAt: now };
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
    return NextResponse.json(
      { chainId, ...data },
      {
        // Let the browser/CDN reuse for a few minutes; revalidation happens server-side hourly.
        headers: { "cache-control": "public, max-age=300, stale-while-revalidate=3600" },
      },
    );
  } catch (e) {
    const fallback = await lastGood.get(key);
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
