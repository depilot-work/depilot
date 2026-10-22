import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { fetchGatewayPool, fetchGatewayPoolAprs } from "@/lib/data/exploreGateway";
import { loadPoolView } from "@/lib/data/poolView";
import { cachedPoolLoader, toWirePool, type WirePoolStats } from "@/lib/data/poolCache";
import { parseChainId } from "@/lib/server/chainRoute";
import { tokenPricesUsd } from "@/lib/server/tokenPrices";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";

// Server-side single-pool stats. Since task_189 the Uniswap gateway's per-pool record is the primary
// source and the V4 subgraph (The Graph) a reserve, asked only when the gateway has no answer and a
// key is configured — the key stopped being paid for on 2026-10-22, and the plumbing stays so paying
// again just works. Keeps THEGRAPH_API_KEY off the client. Cached ~5 min. `liquidity` (reserve record
// only) is a bigint, so it is cached AND returned as a string, and the client hook revives it.
//
// Fields:
//
//   pool        — the subgraph's full record, or null. Null on every healthy day now: the gateway
//                 answered and the reserve was not asked. Never synthesised.
//   apr         — the fee APR (24h) from whichever source can produce one. See src/lib/data/poolApr.ts.
//   days        — daily volume and fees, newest first, for the position card's fee bars; `daysSource`
//                 names where they came from ("gateway" | "subgraph").
//   gatewayError— the gateway was asked for this pool and did not answer (not the same as not listing it).
//   poolError   — the reserve was asked and failed. Rides along on a 200; a 502 is reserved for the
//                 route itself failing (task_116).
//   reserve     — "off" when the reserve was needed and has no key or a refused one, "failed" when it
//                 errored — so the card can say "the backup index is off" instead of "try again".
//   reason      — beside `poolError` when the reserve answered and its record was refused
//                 ("impossible-balance" / "implausible", task_125/155).
//   indexedAt   — when the subgraph index last saw the chain (unix s), beside `pool` (task_121).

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

// One pool's gateway record, cached like the reserve's (5 min). A null — "not listed" — is an answer
// and is cached; a throw is not, so the next request asks again.
const cachedGatewayPool = (chainId: number, poolId: string) =>
  unstable_cache(() => fetchGatewayPool(chainId, poolId), ["gateway-pool", String(chainId), poolId.toLowerCase()], {
    revalidate,
    tags: [`pool-${chainId}-${poolId.toLowerCase()}`],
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

  // Every source failure folds into the view (lib/data/poolView.ts, shared with the page that renders
  // the same pool); the gateway first, the reserve only when it has no answer. `loadCandidates` is
  // not passed: the page is the only consumer that needs discovery's metadata.
  let view;
  try {
    view = await loadPoolView(chainId, poolId, {
      // Кэш и конвертация `bigint` -> строка склеены в `cachedPoolLoader` и разъехаться не могут:
      // порознь они уже разъезжались (task_074), и стоило это молчаливо неработающего кэша.
      // TVL by our prices, like the shelf and the page (task_155).
      loadPool: cachedPoolLoader(unstable_cache, { keyPrefix: "pool", revalidate, prices: (c) => tokenPricesUsd(c).catch(() => ({})) }),
      loadGatewayAprs: cachedGatewayAprs,
      loadGatewayPool: cachedGatewayPool,
    });
  } catch (e) {
    // The route itself, not a source: `loadPoolView` folds every source failure into the view.
    return NextResponse.json({ pool: null, error: e instanceof Error ? e.message : "pool view failed" }, { status: 502 });
  }

  // `liquidity` is a bigint in PoolStats and not JSON-serialisable, so it crosses as a string.
  const pool: WirePool = view.pool ? toWirePool(view.pool) : null;
  const { apr, poolError, reason, days, daysSource, gatewayError, reserve } = view;
  const failed = poolError !== undefined || gatewayError !== undefined;

  return NextResponse.json(
    { pool, apr, days, daysSource, gatewayError, poolError, reserve, reason, indexedAt: view.pool?.indexedAt },
    // A failed source is cached for a minute, not for the 5 min a good answer gets: the next request
    // after that should find out whether it recovered.
    { headers: { "cache-control": failed ? "public, max-age=60" : "public, max-age=60, stale-while-revalidate=300" } },
  );
}
