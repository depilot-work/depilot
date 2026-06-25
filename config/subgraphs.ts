// Uniswap V4 subgraph endpoints (The Graph decentralized network) for pool discovery.
// Free tier: 100k queries/month. Build the URL with NEXT_PUBLIC_THEGRAPH_API_KEY.
//
// Unichain Sepolia (testnet) is intentionally absent: the decentralized network does not
// serve testnet subgraphs. Sepolia pool discovery falls back to Ponder(Initialize) + StateView.
// See src/lib/data/pools.ts.

export const V4_SUBGRAPH_IDS: Record<number, string> = {
  1: "6XvRX3WHSvzBVTiPdF66XSBVbxWuHqijWANbjJxRDyzr", // Ethereum
  130: "EoCvJ5tyMLMJcTnLQwWpjAtPdn74PcrZgzfcT5bYxNBH", // Unichain
  // 42161 Arbitrum, 8453 Base — resolve IDs via The Graph Explorer when those chains go live.
};

export function v4SubgraphUrl(chainId: number): string | null {
  const id = V4_SUBGRAPH_IDS[chainId];
  if (!id) return null;
  const key = process.env.NEXT_PUBLIC_THEGRAPH_API_KEY;
  if (!key) return null;
  return `https://gateway.thegraph.com/api/${key}/subgraphs/id/${id}`;
}
