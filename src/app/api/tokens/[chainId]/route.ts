import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { fetchTokenList } from "@/lib/data/tokenList";

// Daily-cached, server-side Uniswap token list per chain, for the Manual pool picker's symbol search.
// Mirrors /api/pools + /api/prices.

export const runtime = "nodejs";
// Token lists change slowly; refresh daily. Route-segment literal (Next 16 / Turbopack).
export const revalidate = 86400;

function cachedTokens(chainId: number) {
  return unstable_cache(
    async () => ({ tokens: await fetchTokenList(chainId), updatedAt: Date.now() }),
    ["token-list", String(chainId)],
    { revalidate: 86400, tags: [`tokens-${chainId}`] },
  )();
}

export async function GET(_req: Request, props: { params: Promise<{ chainId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  if (!Number.isInteger(chainId) || chainId <= 0) {
    return NextResponse.json({ error: `bad chainId ${params.chainId}` }, { status: 400 });
  }
  try {
    const data = await cachedTokens(chainId);
    return NextResponse.json(
      { chainId, ...data },
      { headers: { "cache-control": "public, max-age=3600, stale-while-revalidate=86400" } },
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : "token list fetch failed";
    return NextResponse.json({ chainId, tokens: [], error: message }, { status: 502 });
  }
}
