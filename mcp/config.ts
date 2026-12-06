import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { getAddress, type Address } from "viem";
import { RPC_ENV_BY_CHAIN_ID } from "@config/chains";

// ---- Config schema ----
// ONE file describes every chain the server operates. Everything in here is user-specific and stays
// OUT of the published bundle: RPC URLs (the provider key sits inside the URL), manager addresses (the
// user creates those proxies), and the keystore + its password. Infrastructure addresses (UniLens,
// StateView, impls, factory fromBlock) are baked into the build from config/deployments.json, with an
// optional per-chain override here for a chain deployed after the package was published.

const AddressSchema = z
  .string()
  .refine((s) => /^0x[0-9a-fA-F]{40}$/.test(s), "must be a 0x-prefixed 20-byte address")
  .transform((s) => getAddress(s) as Address);

const ManagerEntrySchema = z.object({
  address: AddressSchema,
  type: z.enum(["stable", "volatile"]),
  label: z.string().optional(),
});

const PolicySchema = z.object({
  // Absolute limits enforced server-side before any write. The contract is the real trust boundary;
  // these are a second, operator-owned throttle the LLM cannot argue its way past.
  maxOpsPerHour: z.number().int().positive().default(20),
  maxLegsPerCall: z.number().int().positive().default(8),
  defaultSlippageBps: z.number().int().min(1).max(5000).default(50),
  // Optional per-token hard cap on the raw base-unit amount any single tx may consume (keyed by lower-
  // cased token address). Enforced on allocate legs (amount0/1Desired + swapAmountIn). No USD feed
  // needed — caps are in the token's own base units. Absent ⇒ only rate + whitelist apply.
  maxAmountPerTx: z.record(z.string(), z.string()).default({}),
  /** Ignored: every intent is simulated, always. Kept so old configs still parse. */
  requireSimulate: z.boolean().default(true),
});

const WalletSchema = z.object({
  // Directory holding Web3 Secret Storage (v3) keystores. Relative paths resolve against the CONFIG
  // file's directory (the package itself lives in node_modules and must never be written to).
  // Default: ~/.foundry/keystores when Foundry is installed, else ~/.config/envelop-mcp-lp/keystore.
  dir: z.string().optional(),
  // Which keystore to unlock. Optional: <dir>/active.state (written by use_wallet) wins, and a
  // directory with exactly one MANAGED keystore needs no pointer at all.
  active: z.string().optional(),
  // Password precedence: OPERATOR_KEYSTORE_PASSWORD (env) → passwordFile → this. "" means "no
  // passphrase" — a deliberate, supported choice (see wallet.ts).
  password: z.string().optional(),
  passwordFile: z.string().optional(),
  // "os": the password is in the operating system's store (macOS Keychain, libsecret, Windows DPAPI —
  // see secrets.ts), under the keystore's file name. Tried after the env var, before passwordFile.
  passwordStore: z.enum(["os"]).optional(),
  // scrypt cost for keystores WE generate. r=8, p=1 are fixed (geth standard); see wallet.ts.
  scrypt: z.object({ n: z.number().int().positive().default(262_144) }).prefault({}),
});

// Per-chain infrastructure override. Only needed for a chain (or redeploy) newer than this build.
const AddressOverrideSchema = z.object({
  lens: AddressSchema.optional(),
  stateView: AddressSchema.optional(),
  fromBlock: z.number().int().nonnegative().optional(),
});

const ChainSchema = z.object({
  // The provider URL usually embeds a secret key, so it is never baked in. `rpcUrlEnv` keeps it in the
  // MCP client's env instead of this file; as a last resort the chain's conventional env var is used.
  rpcUrl: z.url().optional(),
  rpcUrlEnv: z.string().optional(),
  // Reserve endpoint, tried when the primary is out of requests or unreachable. Same lookup order as the
  // primary: explicit URL → named env var → the conventional `<VAR>_FALLBACK` (e.g. ARBITRUM_RPC_URL_FALLBACK).
  rpcFallbackUrl: z.url().optional(),
  rpcFallbackUrlEnv: z.string().optional(),
  execute: z.boolean().default(false),
  managers: z.array(ManagerEntrySchema).default([]),
  addresses: AddressOverrideSchema.optional(),
  // Display-only, for chains this build has no metadata for.
  nativeSymbol: z.string().optional(),
  // Overrides the global intentTtlBlocks for this chain. One block count means very different times:
  // 200 blocks is ~50 s on Arbitrum (an intent expired while a human was still reading the plan) and
  // ~40 min on Ethereum (the audit's U11). Size it to the chain's block time.
  intentTtlBlocks: z.number().int().positive().optional(),
});

const ConfigSchema = z.object({
  wallet: WalletSchema.optional(),
  // prefault (not default): feed `{}` THROUGH the schema so each field's own default applies. zod v4's
  // .default({}) would short-circuit to a literal {} with every field undefined — a silent hole.
  policy: PolicySchema.prefault({}),
  // A proposed intent is only executable within this many blocks of the block it was simulated at.
  // 200: a block is sub-second on L2s (Arbitrum ~0.25 s, so 20 blocks was ~5 s and expired between
  // propose and execute); re-simulation at execute time is what actually guards against price drift.
  intentTtlBlocks: z.number().int().positive().default(200),
  // Optional, ADVISORY-ONLY data source: the stablelp-ui deployment (pool discovery, USD prices, token
  // metadata — it holds the subgraph key). It NEVER supplies calldata: transactions are built and
  // simulated locally, so a compromised frontend cannot decide what this server signs.
  frontend: z
    .object({ origin: z.url(), enabled: z.boolean().default(false) })
    .optional(),
  chains: z.record(z.string(), ChainSchema).default({}),
  // The engine's shared state (task_200): budget windows, journal, tick samples and the send lock that
  // keeps this server and the `run` executor from signing at the same time. Default directory per OS
  // (engine.fs.ts); `enabled: false` keeps everything in this process's memory, as before 1.6.
  engine: z.object({ stateDir: z.string().optional(), enabled: z.boolean().default(true) }).prefault({}),
});

export type ManagerType = z.infer<typeof ManagerEntrySchema>["type"];
export type ManagerEntry = z.infer<typeof ManagerEntrySchema>;
export type PolicyConfig = z.infer<typeof PolicySchema>;
export type WalletConfig = z.infer<typeof WalletSchema>;
export type AddressOverride = z.infer<typeof AddressOverrideSchema>;

/**
 * A single chain's operating context. Shaped so PolicyGuard/Writer can keep treating it as "the
 * config" — they only ever read chainId / managers / policy / intentTtlBlocks / execute.
 */
export type ChainConfig = {
  chainId: number;
  rpcUrl?: string;
  rpcUrlEnv?: string;
  rpcFallbackUrl?: string;
  rpcFallbackUrlEnv?: string;
  execute: boolean;
  managers: ManagerEntry[];
  addresses?: AddressOverride;
  nativeSymbol?: string;
  policy: PolicyConfig;
  intentTtlBlocks: number;
};

export type McpConfig = {
  /** Absolute path of the file this came from; every relative path in it resolves against its dir. */
  configPath: string;
  wallet?: WalletConfig;
  policy: PolicyConfig;
  intentTtlBlocks: number;
  frontend?: { origin: string; enabled: boolean };
  engine?: { stateDir?: string; enabled: boolean };
  chains: Record<number, ChainConfig>;
};

// The package directory. Only used for reading files that ship WITH the package — never for user data.
export function here() {
  return dirname(fileURLToPath(import.meta.url));
}

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

/** Resolve a user-supplied path: `~` expands, relative paths are relative to the config file's dir. */
export function resolveUserPath(cfg: McpConfig, p: string): string {
  const expanded = expandHome(p);
  return isAbsolute(expanded) ? expanded : resolve(dirname(cfg.configPath), expanded);
}

export function xdgConfigDir(): string {
  const base = process.env.XDG_CONFIG_HOME?.trim();
  return join(base && isAbsolute(base) ? base : join(homedir(), ".config"), "envelop-mcp-lp");
}

/**
 * Where the config lives, in order: $MCP_CONFIG → `--config <path>` → ./envelop-mcp-lp.json in the
 * CWD → $XDG_CONFIG_HOME/envelop-mcp-lp/config.json. Returns the first EXISTING candidate, or the
 * last one as the place to create (setup_write_config writes there).
 */
export function findConfigPath(argv: readonly string[] = process.argv.slice(2)): {
  path: string;
  exists: boolean;
  searched: string[];
} {
  const flagIdx = argv.findIndex((a) => a === "--config" || a === "-c");
  const fromFlag = flagIdx >= 0 ? argv[flagIdx + 1] : argv.find((a) => a.startsWith("--config="))?.split("=", 2)[1];

  const candidates = [
    process.env.MCP_CONFIG?.trim(),
    fromFlag?.trim(),
    join(process.cwd(), "envelop-mcp-lp.json"),
    join(xdgConfigDir(), "config.json"),
  ]
    .filter((p): p is string => !!p)
    .map((p) => resolve(expandHome(p)));

  const found = candidates.find((p) => existsSync(p));
  return { path: found ?? candidates[candidates.length - 1], exists: !!found, searched: candidates };
}

/**
 * Validate a config object WITHOUT writing or loading it.
 *
 * `setup_write_config` accepts a caller-supplied object and used to write it verbatim, so a malformed
 * one only surfaced on the next reconnect — as a server that boots straight into unconfigured mode,
 * with the previous working config already overwritten. Validating first turns that into a tool error
 * the agent can act on.
 */
export function validateConfigDraft(raw: unknown): { ok: true } | { ok: false; error: string } {
  const parsed = ConfigSchema.safeParse(normalizeLegacy(raw));
  return parsed.success ? { ok: true } : { ok: false, error: z.prettifyError(parsed.error) };
}

/**
 * Read + validate the config. Returns null when no config file exists yet — the server then boots in
 * unconfigured mode and exposes only the setup tools (a fresh `npx` install must not dead-end).
 * Throws only when a file exists but is broken, so a typo is loud instead of silently ignored.
 */
export function loadConfig(argv?: readonly string[]): McpConfig | null {
  const { path, exists } = findConfigPath(argv);
  if (!exists) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Cannot parse config at ${path}: ${(e as Error).message}`);
  }

  const parsed = ConfigSchema.safeParse(normalizeLegacy(raw));
  if (!parsed.success) throw new Error(`Invalid config at ${path}:\n${z.prettifyError(parsed.error)}`);
  const data = parsed.data;

  const chains: Record<number, ChainConfig> = {};
  for (const [key, chain] of Object.entries(data.chains)) {
    const chainId = Number(key);
    if (!Number.isInteger(chainId) || chainId <= 0) {
      throw new Error(`Invalid chain key "${key}" in ${path}: expected a numeric chain id.`);
    }
    chains[chainId] = { chainId, ...chain, policy: data.policy, intentTtlBlocks: chain.intentTtlBlocks ?? data.intentTtlBlocks };
  }
  if (Object.keys(chains).length === 0) {
    throw new Error(`No chains configured in ${path}. Add a "chains" entry (see the README) or run setup_from_manager_url.`);
  }

  return {
    configPath: path,
    wallet: data.wallet,
    policy: data.policy,
    intentTtlBlocks: data.intentTtlBlocks,
    frontend: data.frontend,
    engine: data.engine,
    chains,
  };
}

/**
 * Accept the pre-multichain layout (`chainId`/`rpcUrl`/`managers`/`execute` at the top level) by
 * folding it into `chains`, so an existing single-chain install keeps working after an upgrade.
 */
function normalizeLegacy(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const o = raw as Record<string, unknown>;
  if (o.chains || typeof o.chainId !== "number") return raw;

  const { chainId, rpcUrl, rpcUrlEnv, managers, execute, addresses, nativeSymbol, ...rest } = o;
  return {
    ...rest,
    chains: {
      [String(chainId)]: {
        ...(rpcUrl !== undefined ? { rpcUrl } : {}),
        ...(rpcUrlEnv !== undefined ? { rpcUrlEnv } : {}),
        ...(managers !== undefined ? { managers } : {}),
        ...(execute !== undefined ? { execute } : {}),
        ...(addresses !== undefined ? { addresses } : {}),
        ...(nativeSymbol !== undefined ? { nativeSymbol } : {}),
      },
    },
  };
}

/**
 * The RPC endpoint for a chain: explicit URL → the env var the user named → the chain's conventional
 * env var. Resolved lazily (on first use of that chain), so one missing URL cannot block startup for
 * the chains that are fine.
 */
export function resolveRpcUrl(chain: ChainConfig): string {
  if (chain.rpcUrl) return chain.rpcUrl;

  const named = chain.rpcUrlEnv ? process.env[chain.rpcUrlEnv] : undefined;
  if (named) return named;

  const conventional = RPC_ENV_BY_CHAIN_ID[chain.chainId];
  const fromEnv = conventional ? process.env[conventional] : undefined;
  if (fromEnv) return fromEnv;

  throw new Error(
    `No RPC URL for chain ${chain.chainId}. Set "rpcUrl" for it in the config, or "rpcUrlEnv": "<VAR>"` +
      (conventional ? `, or export ${conventional}.` : ".") +
      " The URL usually contains a provider key, so it is never bundled with the server.",
  );
}

/**
 * The reserve endpoint for a chain, or undefined: explicit URL → the env var the user named → the chain's
 * conventional `<VAR>_FALLBACK`. Never the primary itself — a "reserve" equal to it adds nothing.
 */
export function resolveRpcFallback(chain: ChainConfig, primary?: string): string | undefined {
  const conventional = RPC_ENV_BY_CHAIN_ID[chain.chainId];
  const url =
    chain.rpcFallbackUrl ||
    (chain.rpcFallbackUrlEnv ? process.env[chain.rpcFallbackUrlEnv] : undefined) ||
    (conventional ? process.env[`${conventional}_FALLBACK`] : undefined) ||
    undefined;
  return url && url !== primary ? url : undefined;
}

/** Find a whitelisted manager on a chain (case-insensitive). Undefined ⇒ not whitelisted. */
export function findManager(chain: ChainConfig, address: string): ManagerEntry | undefined {
  const a = address.toLowerCase();
  return chain.managers.find((m) => m.address.toLowerCase() === a);
}

/** The chain, or a PolicyError-shaped complaint the agent can act on. */
export function requireChainConfig(cfg: McpConfig, chainId: number): ChainConfig {
  const chain = cfg.chains[chainId];
  if (!chain) {
    const known = Object.keys(cfg.chains).join(", ") || "(none)";
    throw new Error(`Chain ${chainId} is not configured in ${cfg.configPath}. Configured chains: ${known}.`);
  }
  return chain;
}
