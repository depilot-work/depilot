import type { Address } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { stablecoinsFor } from "@config/stablecoins";
import type { ManagerConfig, PositionView } from "@/lib/types";
import type { ContractClient, LensReader } from "./strategy.js";
import { readMoveSupport, type CodeReader } from "@/lib/moveSupport";

/**
 * `UniLens` reads: the manager's configured pools and its open positions.
 *
 * These are on-chain and deliberately not routed through the source cascade. The cascade exists for
 * facts an index can hold better than a node — history, aggregates, things that need a scan. This is
 * present state, one call, authoritative, and a stale answer here would be worse than a slow one: the
 * candidate pools decide what a suggested move is even allowed to name.
 */
export function makeLens(clients: Map<number, ContractClient>): LensReader {
  const lensFor = (chainId: number) => {
    const client = clients.get(chainId);
    if (!client) throw new Error(`No RPC configured for chain ${chainId}`);
    const lens = deploymentAddresses(chainId)?.lens as Address | undefined;
    if (!lens) throw new Error(`No UniLens deployed on chain ${chainId}`);
    return { client, lens };
  };

  return {
    async managerConfig(chainId, manager) {
      const { client, lens } = lensFor(chainId);
      // `extraTokens` probes the chain's known stablecoins for stray idle balances — the same argument
      // the app passes, so both see the same manager.
      const extra = (stablecoinsFor(chainId) ?? []) as readonly Address[];
      return (await client.readContract({
        address: lens,
        abi: UniLensAbi,
        functionName: "managerConfig",
        args: [manager, extra],
      })) as ManagerConfig;
    },

    // The code behind the manager's EIP-1167 proxy, scanned for the move selectors. A client that cannot
    // read code (a test double) answers "cannot bridge", which only ever under-suggests.
    async moveSupport(chainId, manager) {
      const client = clients.get(chainId) as Partial<CodeReader> | undefined;
      if (!client?.getCode) return { move: false, bridge: false };
      return readMoveSupport(client as CodeReader, manager);
    },

    async positions(chainId, manager) {
      const { client, lens } = lensFor(chainId);
      return (await client.readContract({
        address: lens,
        abi: UniLensAbi,
        functionName: "positions",
        args: [manager],
      })) as readonly PositionView[];
    },
  };
}
