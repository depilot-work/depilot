// Uniswap V4 subgraph endpoints (The Graph decentralized network) for pool discovery.
// Free tier: 100k queries/month. Build the URL with THEGRAPH_API_KEY (server-only — the subgraph is
// queried server-side via /api/pools and /api/pool, so the key never reaches the client bundle).
//
// Unichain Sepolia (testnet) is intentionally absent: the decentralized network does not
// serve testnet subgraphs. Sepolia pool discovery falls back to Ponder(Initialize) + StateView.
// See src/lib/data/pools.ts.

export const V4_SUBGRAPH_IDS: Record<number, string> = {
  130: "EoCvJ5tyMLMJcTnLQwWpjAtPdn74PcrZgzfcT5bYxNBH", // Unichain — verified analytics schema (TVL ok)
  // Ethereum (1), Arbitrum (42161), Base (8453): intentionally absent. The official Uniswap V4
  // *analytics* subgraphs for these chains are not currently served by a healthy indexer on The
  // Graph's decentralized network (probed: mainnet/arbitrum "indexer unavailable", base
  // "subgraph not found: no allocations"; the old mainnet id 6XvRX3… is a minimal Initialize-only
  // indexer with no TVL/feeTier/symbol, so discovery errored against it). These chains discover via
  // the explore gateway instead (they are in GATEWAY_CHAINS): Ethereum/Arbitrum through ExploreStats,
  // and Base through the topV4Pools fallback (ExploreStats returns 0 V4 for Base). See
  // config/discovery.ts + src/lib/data/{exploreGateway,discover}.ts.
};

export function v4SubgraphUrl(chainId: number): string | null {
  const id = V4_SUBGRAPH_IDS[chainId];
  if (!id) return null;
  const key = process.env.THEGRAPH_API_KEY;
  if (!key) return null;
  return `https://gateway.thegraph.com/api/${key}/subgraphs/id/${id}`;
}
