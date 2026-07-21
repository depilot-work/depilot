import type { Address } from "viem";

// Canonical wrapped-native (WETH) per chain. Native ETH (0x0) is not priced by the Uniswap explore
// gateway (which keys by the ERC-20), so native positions alias to WETH for USD pricing.
export const WETH_BY_CHAIN: Record<number, Address> = {
  1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", // mainnet
  8453: "0x4200000000000000000000000000000000000006", // base
  42161: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", // arbitrum-one
  130: "0x4200000000000000000000000000000000000006", // unichain (OP stack)
  1301: "0x4200000000000000000000000000000000000006", // unichain-sepolia
};
