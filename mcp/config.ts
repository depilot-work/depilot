import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { getAddress, type Address } from "viem";
import { RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { isChainDeployed } from "@/lib/contracts";

// ---- Config schema (mcp.config.json) ----
// Everything the operator server needs that ISN'T a secret. Secrets (the operator key, RPC URLs) come
// from env so the config file can be checked in / shared. Validated with zod at startup so a typo is a
// loud error, not a silent misfire mid-trade.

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
  requireSimulate: z.boolean().default(true),
});

const WalletSchema = z.object({
  // Directory holding Web3 Secret Storage (v3) keystore files. Relative paths resolve against mcp/.
  // Gitignored: it holds encrypted operator keys.
  dir: z.string().default("./keystore"),
  // Which keystore in `dir` to unlock at startup. Optional: wallet.state.json (written by use_wallet)
  // wins, and a directory with exactly one keystore needs no pointer at all.
  active: z.string().optional(),
  // Password precedence: OPERATOR_KEYSTORE_PASSWORD (env) → passwordFile → this. The inline form is
  // what the operator asked for; it means the password sits on disk next to the keystore, so the only
  // protection left is file permissions (chmod 600). The server warns loudly when it uses this path.
  password: z.string().optional(),
  passwordFile: z.string().optional(),
  // scrypt cost for keystores WE generate. r=8, p=1 are fixed (geth standard) and deliberately not
  // configurable — see wallet.ts. n=262144 ≈ 1.3-2.6 s per unlock; 8192 is `cast wallet`'s cheap default.
  scrypt: z.object({ n: z.number().int().positive().default(262_144) }).prefault({}),
});

const ConfigSchema = z.object({
  chainId: z.number().int().positive(),
  // Optional explicit RPC URL; otherwise the per-chain env var (RPC_ENV_BY_CHAIN_ID) is used.
  rpcUrl: z.string().url().optional(),
  managers: z.array(ManagerEntrySchema).min(1),
  // prefault (not default): when `policy` is absent, feed `{}` THROUGH the schema so each field's
  // own default is applied. zod v4's .default({}) would short-circuit to a literal {} with every
  // field undefined at runtime — a silent hole in the policy guard.
  policy: PolicySchema.prefault({}),
  // Encrypted-keystore operator wallets. Absent ⇒ the server falls back to OPERATOR_PRIVATE_KEY and
  // behaves exactly as before; the wallet_* tools then report the env source and refuse to switch.
  wallet: WalletSchema.optional(),
  // A proposed intent is only executable within this many blocks of the block it was simulated at
  // (price/tick drift past that ⇒ re-propose). execute is re-simulated regardless.
  // 200 blocks: on fast chains a block is sub-second (Arbitrum ~0.25 s ⇒ 20 blocks was ~5 s, which
  // expired between propose and execute), while re-simulation at execute is what actually guards price.
  intentTtlBlocks: z.number().int().positive().default(200),
  // Master switch: false ⇒ propose/read only (execute_* refuse). A safe default for first bring-up.
  execute: z.boolean().default(false),
});

export type ManagerType = z.infer<typeof ManagerEntrySchema>["type"];
export type ManagerEntry = z.infer<typeof ManagerEntrySchema>;
export type PolicyConfig = z.infer<typeof PolicySchema>;
export type WalletConfig = z.infer<typeof WalletSchema>;
export type McpConfig = z.infer<typeof ConfigSchema> & { rpcUrl: string };

// The package directory (mcp/). Relative paths in the config resolve against it, not against the
// caller's cwd — an MCP client spawns this server from wherever it likes.
export function here() {
  return dirname(fileURLToPath(import.meta.url));
}

export function loadConfig(): McpConfig {
  const path = process.env.MCP_CONFIG
    ? resolve(process.env.MCP_CONFIG)
    : resolve(here(), "mcp.config.json");

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Cannot read MCP config at ${path}: ${(e as Error).message}. Copy mcp.config.example.json to mcp.config.json.`);
  }

  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid mcp.config.json:\n${z.prettifyError(parsed.error)}`);
  }
  const cfg = parsed.data;

  if (!isChainDeployed(cfg.chainId)) {
    throw new Error(`chainId ${cfg.chainId} has no deployment in config/deployments.json (factory+lens required).`);
  }

  // Resolve the RPC URL: explicit config wins, else the per-chain env var. The UI's /api/rpc proxy
  // (config/chains.ts default) is browser-only and useless to a headless process, so we require a real one.
  const envName = RPC_ENV_BY_CHAIN_ID[cfg.chainId];
  const rpcUrl = cfg.rpcUrl ?? (envName ? process.env[envName] : undefined);
  if (!rpcUrl) {
    throw new Error(
      `No RPC URL for chain ${cfg.chainId}. Set "rpcUrl" in mcp.config.json or the ${envName ?? "chain's RPC"} env var.`,
    );
  }

  return { ...cfg, rpcUrl };
}

// Find a whitelisted manager by address (case-insensitive). Returns undefined for anything not in config.
export function findManager(cfg: McpConfig, address: string): ManagerEntry | undefined {
  const a = address.toLowerCase();
  return cfg.managers.find((m) => m.address.toLowerCase() === a);
}
