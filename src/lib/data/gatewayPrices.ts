import { exploreStatsUrl, EXPLORE_HEADERS } from "@config/discovery";

// Uniswap-API token USD prices (the PRIMARY pricing source). Reuses the same explore-gateway
// ExploreStats endpoint the pool discovery uses: every pool carries per-token `price.value` in USD, so
// one fetch yields a token-address → USD map covering the chain's most liquid tokens. Server-side only
// (gateway headers stay off the client). Returns {} on an unsupported chain.
type GwToken = { address?: string; price?: { value?: number } };
type GwPool = { token0: GwToken; token1: GwToken };

export async function fetchGatewayTokenPrices(chainId: number): Promise<Record<string, number>> {
  const url = exploreStatsUrl(chainId);
  if (!url) return {};
  const res = await fetch(url, { headers: EXPLORE_HEADERS });
  if (!res.ok) throw new Error(`explore gateway ${res.status}`);
  const json = (await res.json()) as { stats?: { poolStats?: GwPool[] } };
  const pools = json.stats?.poolStats ?? [];

  const out: Record<string, number> = {};
  for (const p of pools) {
    for (const t of [p.token0, p.token1]) {
      const a = (t?.address || "").toLowerCase();
      const v = t?.price?.value;
      if (a && typeof v === "number" && Number.isFinite(v) && v > 0 && !(a in out)) out[a] = v;
    }
  }
  return out;
}
