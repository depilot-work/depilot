import { privateKeyToAccount, nonceManager } from "viem/accounts";
import type { Account, Hex, PublicClient } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { ManagerEntry, McpConfig } from "./config.js";
import { pickActiveFile, resolvePassword, unlockFile, type WalletSource } from "./wallet.js";

// The operator key lives ONLY in memory — decrypted from a keystore or read from env, never logged and
// never written back out in the clear. Use a DEDICATED low-value key: on-chain, an operator can only
// allocate/recenter/claim/reinvest — it can never withdraw funds, change the oracle, or add operators —
// so a compromised operator key cannot drain the manager. Revoke instantly with setOperator(addr,false)
// from the owner wallet.
export function envPrivateKey(): Hex {
  const pk = process.env.OPERATOR_PRIVATE_KEY;
  if (!pk) {
    throw new Error("OPERATOR_PRIVATE_KEY is not set. Export the dedicated operator key (0x-prefixed) in the server env.");
  }
  const hex = (pk.startsWith("0x") ? pk : `0x${pk}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("OPERATOR_PRIVATE_KEY must be a 32-byte hex private key (0x + 64 hex chars).");
  }
  return hex;
}

export function loadEnvAccount(): Account {
  // nonceManager keeps sequential writes from reusing a nonce.
  return privateKeyToAccount(envPrivateKey(), { nonceManager });
}

/**
 * Resolve the operator account at startup: an encrypted keystore if the wallet section is configured
 * and holds one, otherwise the legacy OPERATOR_PRIVATE_KEY env var. Warnings (weak password source,
 * env fallback) are returned rather than printed so the caller owns the stderr channel.
 */
export function resolveOperatorAccount(cfg: McpConfig): {
  account: Account;
  source: WalletSource;
  warnings: string[];
} {
  const warnings: string[] = [];

  if (cfg.wallet) {
    const file = pickActiveFile(cfg.wallet);
    if (file) {
      const { password, warning } = resolvePassword(cfg.wallet);
      if (warning) warnings.push(warning);
      return { account: unlockFile(cfg.wallet, file, password), source: { kind: "keystore", file }, warnings };
    }
    warnings.push(
      "wallet section is configured but its keystore dir is empty — falling back to OPERATOR_PRIVATE_KEY. " +
        "Call generate_wallet (or import_wallet) to move onto an encrypted keystore.",
    );
  }

  return { account: loadEnvAccount(), source: { kind: "env" }, warnings };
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
