import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { fetchPool } from "@/lib/data/pools";
import { parseChainId } from "@/lib/server/chainRoute";

// Server-side single-pool stats (V4 subgraph). Keeps THEGRAPH_API_KEY off the client. Cached ~5 min
// (pool stats move faster than the discovery list). `liquidity` is a bigint, so it is cached/returned
// as a string and the client hook revives it.

export const revalidate = 300;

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
  try {
    const pool = await unstable_cache(
      async () => {
        const p = await fetchPool(chainId, poolId);
        return p ? { ...p, liquidity: p.liquidity.toString() } : null; // JSON-safe (no bigint)
      },
      ["pool", String(chainId), poolId.toLowerCase()],
      { revalidate, tags: [`pool-${chainId}-${poolId.toLowerCase()}`] },
    )();
    return NextResponse.json(
      { pool },
      { headers: { "cache-control": "public, max-age=60, stale-while-revalidate=300" } },
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : "pool fetch failed";
    return NextResponse.json({ pool: null, error: message }, { status: 502 });
  }
}
