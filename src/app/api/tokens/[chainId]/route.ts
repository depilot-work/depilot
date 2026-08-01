import { unstable_cache } from "next/cache";
import { fetchTokenList } from "@/lib/data/tokenList";
import { handleChainRoute } from "@/lib/server/chainRoute";

// Daily-cached, server-side Uniswap token list per chain, for the Manual pool picker's symbol search.
// Mirrors /api/pools + /api/prices; the shared request skeleton lives in lib/server/chainRoute.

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
  return handleChainRoute(props.params, {
    load: cachedTokens,
    cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
    emptyPayload: { tokens: [] },
    errorMessage: "token list fetch failed",
  });
}
