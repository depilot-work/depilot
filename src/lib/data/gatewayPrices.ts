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

/** The gateway answered, and the answer priced nothing. Distinct from "no gateway for this chain". */
export class EmptyPrices extends Error {
  constructor(readonly chainId: number) {
    super("gateway returned no prices");
  }
}

/**
 * The price map the route is allowed to cache. A chain without a gateway (Unichain Sepolia) has no
 * prices by configuration and `{}` is its honest answer. A gateway chain answering `{}` is a failed
 * fetch wearing a 200 — ExploreStats has been seen returning an empty `poolStats` — and caching it
 * for an hour valued every volatile token on the chain at nothing (task_078). So that case throws:
 * unstable_cache does not store a rejected promise, the last good map keeps serving, and the next
 * request retries.
 */
export async function fetchGatewayTokenPricesStrict(chainId: number): Promise<{ prices: Record<string, number>; source: "gateway" | "none" }> {
  if (!exploreStatsUrl(chainId)) return { prices: {}, source: "none" };
  const prices = await fetchGatewayTokenPrices(chainId);
  if (Object.keys(prices).length === 0) throw new EmptyPrices(chainId);
  return { prices, source: "gateway" };
}
