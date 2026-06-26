// Uniswap V4 subgraph endpoints (The Graph decentralized network) for pool discovery.
// Free tier: 100k queries/month. Build the URL with NEXT_PUBLIC_THEGRAPH_API_KEY.
//
// Unichain Sepolia (testnet) is intentionally absent: the decentralized network does not
// serve testnet subgraphs. Sepolia pool discovery falls back to Ponder(Initialize) + StateView.
// See src/lib/data/pools.ts.

export const V4_SUBGRAPH_IDS: Record<number, string> = {
  // TODO(eth-subgraph): this ID is a minimal PoolManager Initialize-event indexer — its Pool type
  // has no totalValueLockedUSD / feeTier / token0{symbol}, so pool discovery errors against it.
  // Replace with the official Uniswap V4 *analytics* subgraph ID for mainnet (resolve via The
  // Graph Explorer) before StableLP ships on Ethereum. Until then chain 1 discovery is non-functional
  // (not user-visible: StableLP isn't deployed on Ethereum, so the create page never reaches it).
  1: "6XvRX3WHSvzBVTiPdF66XSBVbxWuHqijWANbjJxRDyzr", // Ethereum — minimal indexer, see TODO above
  130: "EoCvJ5tyMLMJcTnLQwWpjAtPdn74PcrZgzfcT5bYxNBH", // Unichain — verified analytics schema (TVL ok)
  // 42161 Arbitrum, 8453 Base — resolve IDs via The Graph Explorer when those chains go live.
};

export function v4SubgraphUrl(chainId: number): string | null {
  const id = V4_SUBGRAPH_IDS[chainId];
  if (!id) return null;
  const key = process.env.NEXT_PUBLIC_THEGRAPH_API_KEY;
  if (!key) return null;
  return `https://gateway.thegraph.com/api/${key}/subgraphs/id/${id}`;
}
