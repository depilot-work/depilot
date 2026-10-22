// Uniswap V4 subgraph endpoints (The Graph decentralized network) — the RESERVE pool-data source
// since task_189 (see the note at the end of V4_SUBGRAPH_IDS).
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
  // Ethereum — the official V4 analytics subgraph from the Uniswap docs. Re-probed 2026-09-13/14:
  // at the chain head, full schema, and all 12 top hookless pools reproduce their poolId from
  // feeTier/tickSpacing (no effective-fee rows on mainnet). Added by task_106 because the explore
  // gateway had become the only source for mainnet and its effective fees (6, 9, 12, 31, 57, 86)
  // stopped reproducing any key: the stable shelf showed one pool of eight and discovery:1 went red
  // every cycle (task_105). The gateway's indexers for this id flap ("bad indexers", 2026-09-16
  // evening) — that costs a subgraph:1 probe going non-critical red and a fall-through to the
  // gateway, not availability (discoverPools).
  1: "DiYPVdygkfjDWhbxGSqAQxwBKmfKnkWQojqeM2rkLb3G",
  // Arbitrum — official V4 analytics subgraph, one of three live ids (G5Ts… and A2Dk… index the same
  // deployment; G5Ts… prices a synthetic USDC/1xUSDC pool at $1B and is skipped for that). At the
  // head, no indexing errors, 14-day poolDayData. Its feeTier IS an effective fee (625 for 500/10,
  // 3499 for 3000/60), so it depends on the poolId verification in fetchHooklessPools (task_105):
  // enabling it before that landed would have shipped wrong PoolKeys to a fourth chain.
  42161: "EpEZyTnADuwvqpMh7vcTPFHDN3MwqiUN9QHapCBPbRWW",
  //
  // Since task_189 (2026-10-22) the subgraph is a RESERVE, not a preference: the key started answering
  // "payment required" on all four chains and is not being paid for. Every reader asks the Uniswap
  // explore gateway first and comes here only when the gateway has no answer and a key is set
  // (config/discovery.ts + src/lib/data/{exploreGateway,discover,poolView}.ts). The ids and the key
  // plumbing stay, so paying again just works.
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
