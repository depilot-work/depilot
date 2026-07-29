import { defineChain } from "viem";
import { mainnet, arbitrum, base } from "viem/chains";

// Unichain chains are defined explicitly so the build does not depend on a specific
// viem version shipping them. Chain IDs are canonical.
//
// `contracts.multicall3` is not decoration: viem only coalesces reads into Multicall3 when the chain
// definition names one, and silently falls back to one `eth_call` per read otherwise. Without these
// entries the batching configured in lib/wagmi.ts was dead on both Unichain chains — including the
// app's default — so every manager card issued its reads one at a time. Deployed at the canonical
// address on both (verified on-chain).
const MULTICALL3 = { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } } as const;

export const unichain = defineChain({
  id: 130,
  name: "Unichain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["/api/rpc/130"] } },
  blockExplorers: { default: { name: "Uniscan", url: "https://uniscan.xyz" } },
  contracts: MULTICALL3,
});

export const unichainSepolia = defineChain({
  id: 1301,
  name: "Unichain Sepolia",
  testnet: true,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["/api/rpc/1301"] } },
  blockExplorers: { default: { name: "Uniscan Sepolia", url: "https://sepolia.uniscan.xyz" } },
  contracts: MULTICALL3,
});

// v1 launch set. Arbitrum/Base wired but gated until deployments.json has entries.
export const SUPPORTED_CHAINS = [unichainSepolia, unichain, mainnet, arbitrum, base] as const;

export type SupportedChainId = (typeof SUPPORTED_CHAINS)[number]["id"];

export const CHAIN_BY_ID = Object.fromEntries(
  SUPPORTED_CHAINS.map((c) => [c.id, c]),
) as Record<number, (typeof SUPPORTED_CHAINS)[number]>;

// chainId -> server-side env var holding the upstream RPC URL (used by the /api/rpc proxy).
export const RPC_ENV_BY_CHAIN_ID: Record<number, string> = {
  1: "MAINNET_RPC_URL",
  130: "UNICHAIN_RPC_URL",
  1301: "UNICHAIN_SEPOLIA_RPC_URL",
  42161: "ARBITRUM_RPC_URL",
  8453: "BASE_RPC_URL",
};

export const DEFAULT_CHAIN_ID = Number(
  process.env.NEXT_PUBLIC_DEFAULT_CHAIN_ID ?? "1301",
) as SupportedChainId;
