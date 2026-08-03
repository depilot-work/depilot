import { encodeAbiParameters, encodeFunctionData, keccak256, type Abi, type Address, type Hex } from "viem";
import type { ManagerType } from "./config.js";

// A proposed-but-not-executed write. propose_* builds and simulates one, stores it here, and returns its
// id + a human/agent-readable summary. execute_<op>(intentId) re-simulates and broadcasts it. Binding the
// id to the block it simulated at + a TTL means a stale plan (price moved) can't be blind-fired later.
export interface Intent {
  id: Hex;
  op: string; // "allocate" | "recenter" | "claim_fees" | "reinvest"
  manager: Address;
  managerType: ManagerType;
  chainId: number;
  functionName: string;
  args: readonly unknown[];
  abi: Abi;
  createdBlock: bigint;
  // Per-token spend for the amount-cap re-check at execute time (empty for non-allocate ops).
  spendByToken: Record<string, string>;
  summary: unknown;
  /**
   * Set the instant before the transaction is handed to the node, and never cleared.
   *
   * `execute` used to broadcast, then record the op, then delete the intent. Anything thrown between
   * the node accepting the transaction and that delete — a 429 on the response, a socket reset, a
   * timeout — left the intent alive and uncounted, while the tool reported a generic failure. The
   * agent's documented reaction to a failure is to try again, and the second try would have sent a
   * second real transaction. This flag is what makes that impossible: once set, the id is spent.
   */
  broadcast?: { at: number; hash?: Hex };
}

// intentId = keccak256(abi.encode(chainId, manager, calldata, blockNumber)). Deterministic in the plan's
// contents + the block it was built at, so two identical proposals at the same block share an id and a
// re-proposal at a later block gets a fresh one.
export function computeIntentId(args: {
  chainId: number;
  manager: Address;
  abi: Abi;
  functionName: string;
  callArgs: readonly unknown[];
  blockNumber: bigint;
}): Hex {
  const calldata = encodeFunctionData({ abi: args.abi, functionName: args.functionName, args: args.callArgs as unknown[] });
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "bytes" }, { type: "uint256" }],
      [BigInt(args.chainId), args.manager, calldata, args.blockNumber],
    ),
  );
}

export class IntentStore {
  private map = new Map<string, Intent>();

  put(intent: Intent): void {
    this.map.set(intent.id.toLowerCase(), intent);
  }

  get(id: string): Intent | undefined {
    return this.map.get(id.toLowerCase());
  }

  delete(id: string): void {
    this.map.delete(id.toLowerCase());
  }

  // Every stored intent was simulated FROM a specific operator account, so a wallet switch invalidates
  // all of them (a new operator may not even be authorized). Returns how many were dropped.
  clear(): number {
    const n = this.map.size;
    this.map.clear();
    return n;
  }

  // A plan is stale once the chain has advanced past its TTL — force a re-propose so sizing/limits are
  // re-derived from a fresh price.
  isExpired(intent: Intent, currentBlock: bigint, ttlBlocks: number): boolean {
    return currentBlock - intent.createdBlock > BigInt(ttlBlocks);
  }
}
