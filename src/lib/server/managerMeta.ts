import { cache } from "react";
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { StableLPManagerAbi } from "@abi/index";

// Server-side read of a Manager's on-chain metadata for per-manager SEO/OG (title + share card).
// Reads the singleton NFT name() over the chain's server RPC (kept out of the client). Always
// resolves — failures (bad address, no RPC, revert, timeout) degrade to name=null so OG still renders.

export type ManagerMeta = { name: string | null; address: Address; chainId: number; chainName?: string };

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// cache() dedupes the RPC call across generateMetadata + opengraph-image within one request.
export const getManagerMeta = cache(async (chainId: number, addressRaw: string): Promise<ManagerMeta> => {
  const chain = CHAIN_BY_ID[chainId];
  const fallback: ManagerMeta = {
    name: null,
    address: (isAddress(addressRaw) ? getAddress(addressRaw) : (addressRaw as Address)),
    chainId,
    chainName: chain?.name,
  };
  const rpc = process.env[RPC_ENV_BY_CHAIN_ID[chainId] ?? ""];
  if (!chain || !rpc || !isAddress(addressRaw)) return fallback;
  try {
    const client = createPublicClient({ chain, transport: http(rpc, { timeout: 4000 }) });
    const name = (await client.readContract({
      address: getAddress(addressRaw),
      abi: StableLPManagerAbi,
      functionName: "name",
    })) as string;
    return { ...fallback, name: name?.trim() || null };
  } catch {
    return fallback;
  }
});
