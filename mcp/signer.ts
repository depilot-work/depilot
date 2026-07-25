import { privateKeyToAccount, nonceManager } from "viem/accounts";
import type { Account, Hex, PublicClient } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { ManagerEntry } from "./config.js";

// The operator key lives ONLY in memory, loaded from env, never logged or written to disk. Use a
// DEDICATED low-value key: on-chain, an operator can only allocate/recenter/claim/reinvest — it can
// never withdraw funds, change the oracle, or add operators — so a compromised operator key cannot
// drain the manager. Revoke instantly with setOperator(addr,false) from the owner wallet.
export function loadOperatorAccount(): Account {
  const pk = process.env.OPERATOR_PRIVATE_KEY;
  if (!pk) {
    throw new Error("OPERATOR_PRIVATE_KEY is not set. Export the dedicated operator key (0x-prefixed) in the server env.");
  }
  const hex = (pk.startsWith("0x") ? pk : `0x${pk}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("OPERATOR_PRIVATE_KEY must be a 32-byte hex private key (0x + 64 hex chars).");
  }
  // nonceManager keeps sequential writes from reusing a nonce.
  return privateKeyToAccount(hex, { nonceManager });
}

export type OperatorStatus = { manager: string; label?: string; type: string; authorized: boolean };

// `operators(address) -> bool` is a public getter on both managers (base selector). Read it for every
// configured manager at startup so we can warn loudly if setOperator hasn't been run yet — writes would
// otherwise fail-closed on-chain with NotAuthorized only at execute time.
export async function checkOperatorAuthorized(
  publicClient: PublicClient,
  operator: `0x${string}`,
  managers: ManagerEntry[],
): Promise<OperatorStatus[]> {
  return Promise.all(
    managers.map(async (m) => {
      let authorized = false;
      try {
        authorized = (await publicClient.readContract({
          address: m.address,
          abi: StableLPManagerAbi,
          functionName: "operators",
          args: [operator],
        })) as boolean;
      } catch {
        authorized = false;
      }
      return { manager: m.address, label: m.label, type: m.type, authorized };
    }),
  );
}
