import { cache } from "react";
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { StableLPManagerAbi } from "@abi/index";

// Server-side read of a Manager's on-chain metadata for per-manager SEO/OG (title + share card).
// Reads the singleton NFT name() + tokenURI(1) over the chain's server RPC (kept out of the client).
// Always resolves — failures (bad address, no RPC, revert, timeout) degrade gracefully: name=null and
// stats=null so the OG card still renders.

// Portfolio figures lifted straight from the NFT metadata attributes (rendered on-chain by the
// position descriptor). Null when there's no descriptor / tokenURI reverts / parsing fails.
// v2.2's descriptor (uniswap-smart-wallet task_059) reports "Liquidity (USD)" and "Unclaimed Fees (USD)"
// and leaves both out when it cannot price every position or had to truncate the list; the older one
// says "Total Value (USD)". Either USD figure is optional — the position count alone is still true.
export type ManagerStats = { positions: number; liquidityUsdLabel?: string; feesUsdLabel?: string };
export type ManagerMeta = {
  name: string | null;
  address: Address;
  chainId: number;
  chainName?: string;
  stats: ManagerStats | null;
};

const TOKEN_ID = 1n; // singleton ownership NFT

// Parse the base64 (or URI-encoded) data:application/json tokenURI and pull the descriptor's
// attributes. Mirrors the shape emitted by WalletPositionDescriptor; returns null on any mismatch.
export function parseStats(tokenUri: string | undefined): ManagerStats | null {
  if (!tokenUri || !tokenUri.startsWith("data:application/json")) return null;
  try {
    const comma = tokenUri.indexOf(",");
    const payload = tokenUri.slice(comma + 1);
    const json = tokenUri.slice(0, comma).includes(";base64")
      ? Buffer.from(payload, "base64").toString("utf8")
      : decodeURIComponent(payload);
    const meta = JSON.parse(json) as { attributes?: { trait_type?: string; value?: string }[] };
    const attrs = new Map((meta.attributes ?? []).map((a) => [a.trait_type, a.value]));
    const positions = Number(attrs.get("Open Positions"));
    // `Est. APR (bps)` больше не читается (task_075): социальная карточка его не показывает, а
    // требование к нему в этой строке роняло ВЕСЬ блок статистики, если атрибут отсутствовал или был
    // нечисловым. Один необязательный атрибут не должен стирать число позиций и стоимость.
    if (!Number.isFinite(positions)) return null;
    const liquidityUsdLabel = attrs.get("Liquidity (USD)") ?? attrs.get("Total Value (USD)");
    const feesUsdLabel = attrs.get("Unclaimed Fees (USD)");
    return {
      positions,
      ...(liquidityUsdLabel !== undefined && { liquidityUsdLabel }),
      ...(feesUsdLabel !== undefined && { feesUsdLabel }),
    };
  } catch {
    return null;
  }
}

// cache() dedupes the RPC call across generateMetadata + opengraph-image within one request.
export const getManagerMeta = cache(async (chainId: number, addressRaw: string): Promise<ManagerMeta> => {
  const chain = CHAIN_BY_ID[chainId];
  const fallback: ManagerMeta = {
    name: null,
    address: isAddress(addressRaw) ? getAddress(addressRaw) : (addressRaw as Address),
    chainId,
    chainName: chain?.name,
    stats: null,
  };
  const rpc = process.env[RPC_ENV_BY_CHAIN_ID[chainId] ?? ""];
  if (!chain || !rpc || !isAddress(addressRaw)) return fallback;
  try {
    const client = createPublicClient({ chain, transport: http(rpc, { timeout: 4000 }) });
    const address = getAddress(addressRaw);
    // One round-trip for name() + tokenURI(1); tokenURI reverts without a descriptor, so allowFailure.
    const [nameRes, uriRes] = await client.multicall({
      allowFailure: true,
      contracts: [
        { address, abi: StableLPManagerAbi, functionName: "name" },
        { address, abi: StableLPManagerAbi, functionName: "tokenURI", args: [TOKEN_ID] },
      ],
    });
    const name = nameRes.status === "success" ? (nameRes.result as string)?.trim() || null : null;
    const stats = uriRes.status === "success" ? parseStats(uriRes.result as string) : null;
    return { ...fallback, name, stats };
  } catch {
    return fallback;
  }
});
