import { createPublicClient, http } from "viem";
import { CHAIN_BY_ID, RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { deploymentAddresses } from "@/lib/contracts";
import { readPoolState, type PoolChainState, type StateViewReader } from "@/lib/data/poolState";

// The server half of lib/data/poolState.ts: a viem client on the server's own RPC for the chain (the
// same env the /api/rpc proxy and the OG image read), 4 s per call like managerMeta.ts.

/** Whether the pool page can read this chain at all: a StateView address and an RPC URL. */
export function canReadPoolState(chainId: number, env: Record<string, string | undefined> = process.env): boolean {
  return !!deploymentAddresses(chainId).stateView && !!CHAIN_BY_ID[chainId] && !!env[RPC_ENV_BY_CHAIN_ID[chainId] ?? ""];
}

/**
 * One pool's live state, or null when the chain cannot be read (no StateView, no RPC) or the pool is
 * not initialised. Throws on an RPC failure.
 */
export async function loadPoolStateRpc(
  chainId: number,
  poolId: string,
  env: Record<string, string | undefined> = process.env,
  reader?: StateViewReader,
): Promise<PoolChainState | null> {
  const stateView = deploymentAddresses(chainId).stateView;
  const chain = CHAIN_BY_ID[chainId];
  const rpc = env[RPC_ENV_BY_CHAIN_ID[chainId] ?? ""];
  if (!stateView || (!reader && (!chain || !rpc))) return null;
  const client = reader ?? (createPublicClient({ chain, transport: http(rpc, { timeout: 4_000 }) }) as unknown as StateViewReader);
  return readPoolState(client, stateView, poolId);
}
