import { privateKeyToAccount, nonceManager } from "viem/accounts";
import type { Account, Hex, PublicClient } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { ManagerEntry, McpConfig } from "./config.js";
import { redactUrls } from "./json.js";
import { pickActiveFile, resolvePassword, unlockFile, walletDir, type WalletSource } from "./wallet.js";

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
 * Resolve the operator account at startup: an encrypted keystore from the wallet dir if one is
 * available, otherwise the legacy OPERATOR_PRIVATE_KEY env var. One account serves every configured
 * chain (same EOA everywhere). Warnings (weak password source, env fallback) are returned rather than
 * printed so the caller owns the stderr channel.
 */
export function resolveOperatorAccount(cfg: McpConfig): {
  account: Account;
  source: WalletSource;
  warnings: string[];
} {
  const warnings: string[] = [];

  const file = pickActiveFile(cfg);
  if (file) {
    try {
      const { password, warning } = resolvePassword(cfg);
      if (warning) warnings.push(warning);
      return { account: unlockFile(cfg, file, password), source: { kind: "keystore", file }, warnings };
    } catch (e) {
      // A keystore that cannot be opened (no password configured, wrong password) must not hide an
      // otherwise working env key — report why and carry on, so the agent can explain the fix.
      if (!process.env.OPERATOR_PRIVATE_KEY) throw e;
      warnings.push(`Keystore ${file} unusable (${redactUrls((e as Error).message)}) — falling back to OPERATOR_PRIVATE_KEY.`);
    }
  }

  if (process.env.OPERATOR_PRIVATE_KEY) {
    warnings.push(
      `No managed keystore in ${walletDir(cfg)} — using the legacy OPERATOR_PRIVATE_KEY env key. ` +
        "Call generate_wallet (or import_wallet with fromEnv) to move onto an encrypted keystore.",
    );
    return { account: loadEnvAccount(), source: { kind: "env" }, warnings };
  }

  throw new Error(
    `No operator wallet. Expected a keystore in ${walletDir(cfg)} (create one with generate_wallet, or ` +
      "import an existing keystore with import_wallet), or OPERATOR_PRIVATE_KEY in the environment.",
  );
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
