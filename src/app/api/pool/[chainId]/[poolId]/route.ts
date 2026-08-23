import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { fetchGatewayPoolAprs } from "@/lib/data/exploreGateway";
import { loadPoolView } from "@/lib/data/poolView";
import { cachedPoolLoader, toWirePool, type WirePoolStats } from "@/lib/data/poolCache";
import { parseChainId } from "@/lib/server/chainRoute";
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
//   poolError — the subgraph failed but something else answered. Not fatal, so it rides along on a
//               200; the client shows the APR and still reports the fee history as broken rather
//               than merely absent.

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
  const view = await loadPoolView(chainId, poolId, {
    // Кэш и конвертация `bigint` -> строка склеены в `cachedPoolLoader` и разъехаться не могут:
    // порознь они уже разъезжались (task_074), и стоило это молчаливо неработающего кэша.
    loadPool: cachedPoolLoader(unstable_cache, { keyPrefix: "pool", revalidate }),
    loadGatewayAprs: cachedGatewayAprs,
  });

  // `liquidity` is a bigint in PoolStats and not JSON-serialisable, so it crosses as a string.
  const pool: WirePool = view.pool ? toWirePool(view.pool) : null;
  const { apr, poolError } = view;

  // Only a total loss is a server error.
  if (poolError !== undefined && apr === undefined) {
    return NextResponse.json({ pool: null, error: poolError }, { status: 502 });
  }
  return NextResponse.json(
    { pool, apr, poolError },
    { headers: { "cache-control": "public, max-age=60, stale-while-revalidate=300" } },
  );
}
