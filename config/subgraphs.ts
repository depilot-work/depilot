// Uniswap V4 subgraph endpoints (The Graph decentralized network) for pool discovery.
// Free tier: 100k queries/month. Build the URL with THEGRAPH_API_KEY (server-only — the subgraph is
// queried server-side via /api/pools and /api/pool, so the key never reaches the client bundle).
//
// Unichain Sepolia (testnet) is intentionally absent: the decentralized network does not
// serve testnet subgraphs. Sepolia pool discovery falls back to Ponder(Initialize) + StateView.
// See src/lib/data/pools.ts.

export const V4_SUBGRAPH_IDS: Record<number, string> = {
  130: "EoCvJ5tyMLMJcTnLQwWpjAtPdn74PcrZgzfcT5bYxNBH", // Unichain — verified analytics schema (TVL ok)
  // Base — "uniswap-v4-base-3", re-probed 2026-07-29 and healthy: synced to within seconds of the
  // chain head, no indexing errors, full analytics schema (feeTier/tickSpacing/TVL/symbols/
  // poolDayData), and its fee+tickSpacing reproduce each poolId exactly (6/6 checked). Added because
  // Base had lost BOTH gateway surfaces — ExploreStats returns 0 V4 for it, and the topV4Pools
  // fallback that existed for exactly that case started answering `null`, leaving the chain with no
  // source at all. It also finds stable/stable pairs the gateway never surfaced.
  8453: "Gqm2b5J85n1bhCyDMpGbtbVn4935EvvdyHdHrx3dibyj",
  // Ethereum (1) and Arbitrum (42161): intentionally absent. Their official V4 *analytics* subgraphs
  // were not served by a healthy indexer when probed ("indexer unavailable"; the old mainnet id
  // 6XvRX3… is a minimal Initialize-only indexer with no TVL/feeTier/symbol, so discovery errored
  // against it). Both discover fine through ExploreStats, so there is nothing to fix there — worth
  // re-probing if that ever changes.
  //
  // Note this is a *preference*, not a replacement: discoverPools tries the subgraph first and falls
  // through to the gateway when it is missing, unhealthy or empty (config/discovery.ts +
  // src/lib/data/{exploreGateway,discover}.ts). A subgraph going stale therefore costs latency, not
  // availability.
};

// `key` is a parameter with the env as its default so callers that already hold an environment —
// the /api/health probes, which are driven with an injected env in tests — do not have to mutate
// process.env to ask what the URL would be.
export function v4SubgraphUrl(chainId: number, key = process.env.THEGRAPH_API_KEY): string | null {
  const id = V4_SUBGRAPH_IDS[chainId];
  if (!id) return null;
  if (!key) return null;
  return `https://gateway.thegraph.com/api/${key}/subgraphs/id/${id}`;
}
