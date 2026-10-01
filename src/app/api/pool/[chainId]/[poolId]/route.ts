import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { fetchGatewayPoolAprs } from "@/lib/data/exploreGateway";
import { loadPoolView } from "@/lib/data/poolView";
import { cachedPoolLoader, toWirePool, type WirePoolStats } from "@/lib/data/poolCache";
import { parseChainId } from "@/lib/server/chainRoute";
import { tokenPricesUsd } from "@/lib/server/tokenPrices";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// Server-side single-pool stats (V4 subgraph). Keeps THEGRAPH_API_KEY off the client. Cached ~5 min
// (pool stats move faster than the discovery list). `liquidity` is a bigint, so it is cached AND
// returned as a string, and the client hook revives it. Since task_074 those two conversions are one
// function (`lib/data/poolCache.ts`): splitting them once already cost a cache that never filled.
//
// Three fields, deliberately separate:
//
//   pool      — the subgraph's full record, or null. Never synthesised: `liquidity` drives a
//               position's pool share and `days` drives the 14-day fee bars, and the gateway can
//               supply neither, so filling them with zeroes would turn "we don't know" into a
//               confident wrong answer.
//   apr       — just the fee APR, from whichever source can produce one, with the window it averaged.
//               See src/lib/data/poolApr.ts for why a second source exists at all.
//   poolError — the subgraph failed. Rides along on a 200 whether or not something else answered:
//               the client shows the APR when there is one and reports the fee history as broken
//               rather than merely absent. Until task_116 "poolError and no apr" was a 502 — the rule
//               "only a total loss is a server error", written when the subgraph was the only source
//               of pool metadata. Through Cloudflare a 502 body never reaches the browser (the edge
//               substitutes its own `error code: 502`), so the code carried nothing the client could
//               act on, and a real pool below the gateway's cutoff looked exactly like a broken
//               route. A 502 is now reserved for the route itself failing.
//   reason    — beside `poolError` when the index answered and its record was refused rather than
//               failing: "impossible-balance" for a negative TVL or token amount (task_125). Absent
//               for an outage, so a client can tell "wait a minute" from "this index is wrong".
//   indexedAt — when the subgraph index last saw the chain (unix s), beside `pool` so a client can
//               judge the age of the data without digging (task_121).

export const revalidate = 300;

// `liquidity` is a bigint in PoolStats and not JSON-serialisable, so it crosses as a string.
type WirePool = WirePoolStats | null;

// One gateway request serves every pool on the chain, so it is cached per chain rather than per pool.
// Deliberately the same TTL as /api/pools/[chainId]: the create wizard and the position card must not
// print two different "% APR" for the same pool at the same moment — that confusion is what task_031
// was opened to fix.
const cachedGatewayAprs = (chainId: number) =>
  unstable_cache(() => fetchGatewayPoolAprs(chainId), ["gateway-aprs", String(chainId)], {
    revalidate: POOLS_REVALIDATE_SECONDS,
    tags: [`gateway-aprs-${chainId}`],
  })();

export async function GET(
  _req: Request,
  props: { params: Promise<{ chainId: string; poolId: string }> }
) {
  const params = await props.params;
  const chainId = parseChainId(params.chainId);
  const poolId = params.poolId;
  if (chainId === undefined || !poolId) {
    return NextResponse.json({ error: "bad params" }, { status: 400 });
  }

  // A failing subgraph must not take the APR down with it. The Graph's decentralised indexers go
  // stale in windows ("bad indexers: … indexing_error" — Unichain was answering exactly that while
  // this was written), and letting it throw here would re-create the very dash task_056 exists to
  // remove, on the one chain that still has a subgraph. discoverPools has degraded this way since
  // task_029; this route did too, and since task_066 the degradation itself lives in
  // `lib/data/poolView.ts`, shared with the page that renders the same pool.
  //
  // `loadCandidates` is deliberately not passed: the wire format of this route is fixed and the page
  // is the only consumer that needs the gateway's metadata, so the API path keeps its single
  // upstream call.
  let view;
  try {
    view = await loadPoolView(chainId, poolId, {
      // Кэш и конвертация `bigint` -> строка склеены в `cachedPoolLoader` и разъехаться не могут:
      // порознь они уже разъезжались (task_074), и стоило это молчаливо неработающего кэша.
      // TVL by our prices, like the shelf and the page (task_155).
      loadPool: cachedPoolLoader(unstable_cache, { keyPrefix: "pool", revalidate, prices: (c) => tokenPricesUsd(c).catch(() => ({})) }),
      loadGatewayAprs: cachedGatewayAprs,
    });
  } catch (e) {
    // The route itself, not a source: `loadPoolView` folds every source failure into the view.
    return NextResponse.json({ pool: null, error: e instanceof Error ? e.message : "pool view failed" }, { status: 502 });
  }

  // `liquidity` is a bigint in PoolStats and not JSON-serialisable, so it crosses as a string.
  const pool: WirePool = view.pool ? toWirePool(view.pool) : null;
  const { apr, poolError, reason } = view;

  return NextResponse.json(
    { pool, apr, poolError, reason, indexedAt: view.pool?.indexedAt },
    // A failed index is cached for the minute the negative cache holds it, not for the 5 min a
    // good answer gets: the next request after that should find out whether it recovered.
    { headers: { "cache-control": poolError !== undefined ? "public, max-age=60" : "public, max-age=60, stale-while-revalidate=300" } },
  );
}
