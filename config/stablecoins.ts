import type { Address } from "viem";

// Major USD-pegged stablecoins per chain. Used to filter V4 pool discovery to stable/stable pairs —
// at the GraphQL level on subgraph chains (token0_in / token1_in), and as the address allowlist for
// the explore-gateway path (combined with a symbol + price-peg guard, so the list need not be
// exhaustive). Addresses are stored checksummed for human verification and lowercased at query time.
export const STABLECOINS: Record<number, Address[]> = {
  // Ethereum mainnet (1)
  1: [
    "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", // USDC
    "0xdAC17F958D2ee523a2206206994597C13D831ec7", // USDT
    "0x6B175474E89094C44Da98b954EedeAC495271d0F", // DAI
    "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3", // USDe (Ethena)
    "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8", // PYUSD
    "0x853d955aCEf822Db058eb8505911ED77F175b99e", // FRAX
    "0x5f98805A4E8be255a32880FDeC7F6728C6568bA0", // LUSD
    "0x57Ab1ec28D129707052df4dF418D58a2D46d5f51", // sUSD
    "0x0000000000085d4780B73119b644AE5ecd22b376", // TUSD
    "0xdC035D45d973E3EC169d2276DDab16f1e407384F", // USDS (Sky)
  ],
  // Unichain mainnet (130) — verified against developers.uniswap.org contract-addresses
  130: [
    "0x078D782b760474a361dDA0AF3839290b0EF57AD6", // USDC
    "0x9151434b16b9763660705744891fA906F660EcC5", // USDT0
    "0x7E10036Acc4B56d4dFCa3b77810356CE52313F9C", // USDS
    "0x14d9143BEcC348920b68D123687045db49a016C6", // sUSDC (savings)
    "0xA06b10Db9F390990364A3984C04FaDf1c13691b5", // sUSDS (savings)
  ],
  // Arbitrum One (42161) — explore-gateway discovery (no served analytics subgraph)
  42161: [
    "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", // USDC (native)
    "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", // USDC.e (bridged)
    "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", // USDT
    "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", // DAI
    "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34", // USDe (Ethena)
  ],
  // Base (8453) — explore-gateway discovery (no served analytics subgraph)
  8453: [
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // USDC (native)
    "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", // USDbC (bridged)
    "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", // DAI
    "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34", // USDe (Ethena)
  ],
};

// Stablecoin allowlist for a chain, or null when none is configured (no subgraph / not in scope).
export function stablecoinsFor(chainId: number): Address[] | null {
  const list = STABLECOINS[chainId];
  return list && list.length ? list : null;
}
