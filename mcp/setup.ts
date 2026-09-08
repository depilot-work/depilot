import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createPublicClient, getAddress, http, type Address, type PublicClient } from "viem";
import { UniLensAbi } from "@abi/index";
import type { ManagerConfig } from "@/lib/types";
import { deploymentAddresses, isChainDeployed, knownImpls } from "@/lib/contracts";
import type { ManagerType } from "./config.js";

// First-run helpers. A published package knows nothing user-specific: not the RPC endpoint, not which
// manager proxies exist. The cheapest way for a human to hand all of it over is the URL they are already
// looking at — https://<frontend>/manager/<chainId>/<address> — which carries the chain, the manager and
// the frontend origin at once. Everything derived from it is verified on-chain before it is written.

// UniLens.managerConfig().oracleType: 3000 = stable product, 3001 = volatile (see src/lib/types.ts).
const ORACLE_TYPE_STABLE = 3000n;
const ORACLE_TYPE_VOLATILE = 3001n;

export type ParsedManagerUrl = { origin: string; chainId: number; manager: Address };

/**
 * Pull chain + manager + frontend origin out of a manager link. Accepts any path that starts with
 * /manager/<chainId>/<address> (the UI appends /allocate, /withdraw, /operators …).
 */
export function parseManagerUrl(input: string): ParsedManagerUrl {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(`Not a URL: "${input}". Expected something like https://unisafe.envelop.is/manager/42161/0x…`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Unsupported URL scheme "${url.protocol}" — expected http(s).`);
  }

  const parts = url.pathname.split("/").filter(Boolean);
  const idx = parts.indexOf("manager");
  if (idx < 0 || parts.length < idx + 3) {
    throw new Error(
      `Cannot find /manager/<chainId>/<address> in ${url.pathname}. Copy the manager page link from the app.`,
    );
  }

  const chainId = Number(parts[idx + 1]);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error(`Bad chain id "${parts[idx + 1]}" in the URL.`);

  let manager: Address;
  try {
    manager = getAddress(parts[idx + 2]) as Address;
  } catch {
    throw new Error(`Bad manager address "${parts[idx + 2]}" in the URL.`);
  }

  return { origin: url.origin, chainId, manager };
}

/** The 20-byte implementation baked into an EIP-1167 minimal proxy, or null if it isn't one. */
export function implFromProxyCode(code: string): Address | null {
  const m = /73([0-9a-fA-F]{40})5af43d82803e903d91602b57fd5bf3/.exec(code);
  return m ? (getAddress(`0x${m[1]}`) as Address) : null;
}

export type ManagerProbe = {
  chainId: number;
  manager: Address;
  type: ManagerType;
  owner: Address;
  name: string;
  managedStables: number;
  /** The managed tokens themselves — what a per-token spend cap would have to be keyed by. */
  managedTokens: { address: Address; symbol: string; decimals: number }[];
  pools: number;
  priceOracle: Address;
  oracleWired: boolean;
  /** How the type was established — useful when the answer is surprising. */
  detectedVia: "lens.oracleType" | "proxy.implementation";
};

/**
 * Verify a manager on-chain and classify it. Primary signal is UniLens.managerConfig().oracleType
 * (3000 stable / 3001 volatile) — one call, authoritative. If the lens read fails (wrong lens address,
 * not a manager at all), fall back to matching the EIP-1167 proxy's implementation against the
 * implementations this build knows.
 */
export async function probeManager(client: PublicClient, chainId: number, manager: Address): Promise<ManagerProbe> {
  const code = await client.getCode({ address: manager });
  if (!code || code === "0x") throw new Error(`${manager} has no contract code on chain ${chainId}.`);

  const lens = isChainDeployed(chainId) ? deploymentAddresses(chainId).lens : undefined;
  if (lens) {
    try {
      const cfg = (await client.readContract({
        address: lens,
        abi: UniLensAbi,
        functionName: "managerConfig",
        args: [manager, []],
      })) as ManagerConfig;

      const type: ManagerType | undefined =
        cfg.oracleType === ORACLE_TYPE_VOLATILE ? "volatile" : cfg.oracleType === ORACLE_TYPE_STABLE ? "stable" : undefined;
      if (type) {
        return {
          chainId,
          manager,
          type,
          owner: cfg.owner,
          name: cfg.name,
          managedStables: cfg.managed.length,
          managedTokens: cfg.managed.map((m) => ({ address: m.currency, symbol: m.symbol, decimals: m.decimals })),
          pools: cfg.pools.length,
          priceOracle: cfg.priceOracle,
          oracleWired: cfg.priceOracle !== "0x0000000000000000000000000000000000000000",
          detectedVia: "lens.oracleType",
        };
      }
    } catch {
      // fall through to the bytecode check
    }
  }

  const impl = implFromProxyCode(code);
  if (impl) {
    // Both the current implementations and the ones earlier deploys retired: a manager keeps the
    // implementation it was cloned from forever, so recognising only the newest pair would leave every
    // manager created before the last deploy unidentified on this path.
    const { stable, volatile } = knownImpls(chainId);
    const has = (list: readonly string[]) => list.some((a) => a.toLowerCase() === impl.toLowerCase());
    const type: ManagerType | undefined = has(volatile) ? "volatile" : has(stable) ? "stable" : undefined;
    if (type) {
      return {
        chainId,
        manager,
        type,
        owner: "0x0000000000000000000000000000000000000000",
        name: "",
        managedStables: 0,
        managedTokens: [],
        pools: 0,
        priceOracle: "0x0000000000000000000000000000000000000000",
        oracleWired: false,
        detectedVia: "proxy.implementation",
      };
    }
  }

  throw new Error(
    `${manager} on chain ${chainId} is not a recognizable Envelop LP manager` +
      (impl ? ` (proxy implementation ${impl} is not a known StableLPManager/VolatileLPManager).` : "."),
  );
}

/** A throwaway read-only client for setup probes, before any chain runtime exists. */
export function probeClient(chainId: number, rpcUrl: string): PublicClient {
  return createPublicClient({ transport: http(rpcUrl) }) as PublicClient;
}

export type ConfigDraft = Record<string, unknown>;

/**
 * Merge a probed manager into the config (existing file contents if any). Keeps unrelated chains and
 * settings untouched, never duplicates a manager, and leaves `execute` off unless asked.
 */
export function mergeIntoConfig(
  existing: ConfigDraft | undefined,
  input: {
    probe: ManagerProbe;
    rpcUrl?: string;
    rpcUrlEnv?: string;
    execute?: boolean;
    label?: string;
    frontendOrigin?: string;
    walletDir?: string;
  },
): ConfigDraft {
  const draft: ConfigDraft = existing ? JSON.parse(JSON.stringify(existing)) : {};
  const chains = (draft.chains as Record<string, Record<string, unknown>>) ?? {};
  const key = String(input.probe.chainId);
  const chain = chains[key] ?? {};

  if (input.rpcUrl) chain.rpcUrl = input.rpcUrl;
  if (input.rpcUrlEnv) chain.rpcUrlEnv = input.rpcUrlEnv;
  if (input.execute !== undefined) chain.execute = input.execute;
  else if (chain.execute === undefined) chain.execute = false;

  const managers = (chain.managers as { address: string; type: string; label?: string }[]) ?? [];
  const already = managers.some((m) => m.address.toLowerCase() === input.probe.manager.toLowerCase());
  if (!already) {
    managers.push({
      address: input.probe.manager,
      type: input.probe.type,
      ...(input.label ?? input.probe.name ? { label: input.label ?? input.probe.name } : {}),
    });
  }
  chain.managers = managers;
  chains[key] = chain;
  draft.chains = chains;

  // Write the policy block out explicitly, with the schema's own defaults, instead of leaving it
  // absent and letting Zod fill it in silently. The values are identical either way — the difference
  // is that the human reviewing this draft can SEE that `maxAmountPerTx` is empty, i.e. that no
  // per-token spend cap is in force. An absent block reads as "defaults are fine"; `get_status` then
  // echoes an empty cap map, which reads as "configured". It is neither.
  if (draft.policy === undefined) {
    draft.policy = {
      maxOpsPerHour: 20,
      maxLegsPerCall: 8,
      defaultSlippageBps: 50,
      // Per-token hard caps in base units, keyed by lower-cased token address. EMPTY MEANS NO CAP —
      // only the manager whitelist and the ops/hour limit apply. Fill this in before turning
      // `execute` on: uncappedTokens in the setup response lists this manager's managed tokens with
      // their decimals.
      maxAmountPerTx: {},
    };
  }

  if (input.frontendOrigin) {
    const frontend = (draft.frontend as Record<string, unknown>) ?? {};
    frontend.origin = input.frontendOrigin;
    if (frontend.enabled === undefined) frontend.enabled = false; // advisory data stays opt-in
    draft.frontend = frontend;
  }

  if (input.walletDir) {
    const wallet = (draft.wallet as Record<string, unknown>) ?? {};
    // Pin the directory we actually chose, so it can never drift between runs/hosts.
    if (wallet.dir === undefined) wallet.dir = input.walletDir;
    draft.wallet = wallet;
  }

  return draft;
}

/**
 * Copy of a config safe to put in a tool result.
 *
 * Two classes of secret live in this file and BOTH have to go, because what comes back through a tool
 * result lands in the conversation transcript:
 *
 *   * every `chains[*].rpcUrl` — these carry the provider API key;
 *   * the whole `wallet` block — `wallet.password` is the passphrase that decrypts every keystore in
 *     `wallet.dir` (see ConfigSchema). It gets here because `mergeIntoConfig` starts from a deep copy
 *     of the config already on disk, so an existing password rides along into a draft the agent asked
 *     to *review*. The block is dropped rather than masked: nothing the agent does with the draft —
 *     confirming chains, managers, caps — needs it.
 */
export function redactSecrets(config: ConfigDraft): ConfigDraft {
  const clone = JSON.parse(JSON.stringify(config)) as ConfigDraft;
  const chains = clone.chains as Record<string, Record<string, unknown>> | undefined;
  for (const chain of Object.values(chains ?? {})) {
    if (typeof chain.rpcUrl === "string") {
      try {
        chain.rpcUrl = `https://${new URL(chain.rpcUrl).host}/… (key hidden)`;
      } catch {
        chain.rpcUrl = "… (hidden)";
      }
    }
  }
  if (clone.wallet !== undefined) {
    const wallet = clone.wallet as Record<string, unknown>;
    // Keep the directory: it is not a secret and the agent quotes it back when telling the human where
    // keystores live. Everything else in the block goes.
    clone.wallet = typeof wallet.dir === "string" ? { dir: wallet.dir, "…": "(hidden)" } : "… (hidden)";
  }
  return clone;
}

export function readConfigDraft(path: string): ConfigDraft | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ConfigDraft;
  } catch {
    return undefined;
  }
}

/** Write the config with tight permissions (it can hold an RPC key and a keystore password). */
export function writeConfigFile(path: string, config: ConfigDraft): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
