import { cache } from "react";
import { createPublicClient, erc20Abi, http, type Address, type Hex } from "viem";
import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { isNative, type PositionView, type TokenMeta } from "@/lib/types";

// Server-side reads for the read-only position page, so it can render as a Server Component (no wallet
// context needed). Both use the chain's server RPC (kept off the client). cache() dedupes within a
// request. Failures degrade to null / partial metas rather than throwing.

function serverClient(chainId: number) {
  const chain = CHAIN_BY_ID[chainId];
  const rpc = process.env[RPC_ENV_BY_CHAIN_ID[chainId] ?? ""];
  if (!chain || !rpc) return undefined;
  return createPublicClient({ chain, transport: http(rpc, { timeout: 5000 }) });
}

// Single position by (manager, salt) via UniLens.position — mirrors the client usePosition read.
export const fetchPositionView = cache(
  async (chainId: number, manager: Address, salt: Hex): Promise<PositionView | null> => {
    const lens = deploymentAddresses(chainId).lens;
    const client = serverClient(chainId);
    if (!lens || !client) return null;
    try {
      return (await client.readContract({
        abi: UniLensAbi,
        address: lens,
        functionName: "position",
        args: [manager, salt],
      })) as PositionView;
    } catch {
      return null;
    }
  },
);

// symbol/decimals for a set of currencies (native ⇒ ETH/18) in one multicall — mirrors useTokenMetas.
export const fetchTokenMetas = cache(
  async (chainId: number, addresses: readonly Address[]): Promise<Record<string, TokenMeta>> => {
    const out: Record<string, TokenMeta> = {};
    for (const a of addresses) {
      if (isNative(a)) out[a.toLowerCase()] = { address: a, symbol: "ETH", decimals: 18, isNative: true };
    }
    const erc20s = addresses.filter((a) => !isNative(a));
    const client = serverClient(chainId);
    if (!client || erc20s.length === 0) return out;
    try {
      const res = await client.multicall({
        allowFailure: true,
        contracts: erc20s.flatMap((address) => [
          { address, abi: erc20Abi, functionName: "symbol" } as const,
          { address, abi: erc20Abi, functionName: "decimals" } as const,
        ]),
      });
      erc20s.forEach((address, i) => {
        const symbol = res[i * 2]?.status === "success" ? (res[i * 2].result as string) : "?";
        const decimals = res[i * 2 + 1]?.status === "success" ? (res[i * 2 + 1].result as number) : 18;
        out[address.toLowerCase()] = { address, symbol, decimals, isNative: false };
      });
    } catch {
      /* leave whatever resolved; get() falls back to "?"/18 */
    }
    return out;
  },
);
