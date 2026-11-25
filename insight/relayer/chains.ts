import type { Address } from "viem";

/**
 * What the relayer knows about each chain it pays gas on (task_249, stage 2). Base, Arbitrum and
 * Unichain only: Ethereum mainnet is out by the owner's decision (2026-11-12) — a creation there costs
 * dollars, not cents, and would want a key of its own.
 *
 * The gas numbers are MEASURED (`relayer/measure.ts`, 2026-11-12, v2.2.0 implementations; table in
 * tasks/task_249). `GAS_CEILING` is the most a creation may be given: the adversarial worst case —
 * 32 pools over 64 distinct currencies, the most `initialize` can store — plus 25 %. A quote whose
 * estimate is above it is refused, and `signCreate` refuses to sign a gas limit above it. `TYPICAL_GAS`
 * is a four-pool Stable manager, what the published capacity ("N creations left") is counted in.
 */

export const RELAYER_CHAINS = [8453, 42161, 130] as const;
export type RelayerChainId = (typeof RELAYER_CHAINS)[number];
export const isRelayerChain = (id: number): id is RelayerChainId => (RELAYER_CHAINS as readonly number[]).includes(id);

/** OP-stack chains: an L1 data fee (and an operator fee) on top of L2 gas. Arbitrum's L1 part is inside estimateGas. */
export const OP_STACK: ReadonlySet<number> = new Set([8453, 130]);
/** The OP-stack GasPriceOracle predeploy (same on Base and Unichain). */
export const GAS_PRICE_ORACLE: Address = "0x420000000000000000000000000000000000000F";

// Measured worst case 6,545,214 (Unichain) / 6,545,190 (Base) / 6,484,314 (Arbitrum). Arbitrum gets more room:
// its estimate carries the L1 posting cost as L2 gas units, which grows with L1 gas for the same 7.5 KB.
export const GAS_CEILING: Record<RelayerChainId, bigint> = {
  8453: 8_200_000n,
  42161: 12_000_000n,
  130: 8_200_000n,
};

// Four-pool Stable: 830,014 Base / 824,882 Arbitrum / 830,040 Unichain.
export const TYPICAL_GAS: Record<RelayerChainId, bigint> = {
  8453: 830_000n,
  42161: 830_000n,
  130: 830_000n,
};

/**
 * Highest maxFeePerGas the relayer will sign, in wei. Ordinary fees on these chains are 0.001–0.05 gwei;
 * the ceiling is two orders of magnitude above that, so a fee spike makes quotes dearer (the price
 * follows the estimate) and only a runaway one stops signing. Overridable per chain:
 * RELAYER_MAX_FEE_GWEI_<chainId>.
 */
export const MAX_FEE_CEILING_WEI: Record<RelayerChainId, bigint> = {
  8453: 2_000_000_000n,
  42161: 2_000_000_000n,
  130: 2_000_000_000n,
};

/**
 * Chainlink ETH/USD on the chain of execution — from uniswap-smart-wallet/script/oracle_feeds.json,
 * the feeds the managers' own oracle is wired with. `maxAgeSec` is the published heartbeat plus a margin
 * (the same `heartbeat` the oracle uses): an answer older than that is stale and not used.
 */
export const ETH_USD_FEED: Record<number, { address: Address; maxAgeSec: number }> = {
  // Ethereum mainnet: only the cloud executor (task_273) spends gas there, creations stay off.
  1: { address: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", maxAgeSec: 4200 },
  8453: { address: "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70", maxAgeSec: 2100 },
  42161: { address: "0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612", maxAgeSec: 2655 },
  130: { address: "0xBcE70e194940a157f3A80566505a7E96f5238CCa", maxAgeSec: 87300 },
};

/** The oracle-wired tokens per chain (uniswap-smart-wallet/script/oracle_tokens) — measure.ts builds pool sets from them. */
export const TOKENS_FOR_MEASURE: Record<RelayerChainId, Address[]> = {
  8453: [
    "0x0000000000000000000000000000000000000000",
    "0x4200000000000000000000000000000000000006",
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA",
    "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
    "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
    "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
    "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c",
    "0x88Fb150BDc53A65fe94Dea0c9BA0a6dAf8C6e196",
    "0x63706e401c06ac8513145b7687A14804d17f814b",
  ],
  42161: [
    "0x0000000000000000000000000000000000000000",
    "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
    "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
    "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
    "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f",
    "0x912CE59144191C1204E64559FE8253a0e49E6548",
  ],
  130: [
    "0x0000000000000000000000000000000000000000",
    "0x4200000000000000000000000000000000000006",
    "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c",
    "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
    "0x8f187aA05619a017077f5308904739877ce9eA21",
    "0xEF66491eab4bbB582c57b14778afd8dFb70D8A1A",
    "0x927B51f251480a681271180DA4de28D44EC4AfB8",
  ],
};
