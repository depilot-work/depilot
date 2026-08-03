import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getAddress, type Account, type Address, type Hex } from "viem";
import { findConfigPath, loadConfig, resolveRpcUrl, validateConfigDraft, type McpConfig } from "./config.js";
import { resolveOperatorAccount, envPrivateKey } from "./signer.js";
import { PolicyError } from "./policy.js";
import { SimulateError, type AllocLegInput } from "./write.js";
import { Runtime } from "./runtime.js";
import {
  describeSource,
  generateWallet,
  importKeystore,
  importPrivateKey,
  listWallets,
  resolvePassword,
  unlockFile,
  walletDir,
  type WalletSource,
} from "./wallet.js";
import {
  mergeIntoConfig,
  parseManagerUrl,
  probeClient,
  probeManager,
  readConfigDraft,
  redactSecrets,
  writeConfigFile,
  type ConfigDraft,
} from "./setup.js";
import { ok, fail, redactUrls } from "./json.js";
import { positionHistory } from "./history.js";
import { instructions, readSkillFile, SCHEME, SKILL_FILES, SKILL_TITLES, skillDir } from "./skillres.js";
import pkg from "./package.json";

// Single source of truth for the version, kept in step with the web app's package.json by convention.
// esbuild inlines it into the bundle; tsx resolves it from disk when running from source.
const VERSION = pkg.version;

// ---- reusable zod pieces ----
const zAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "0x-prefixed 20-byte address")
  .transform((s) => getAddress(s) as Address);
const zHex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "0x-prefixed 32-byte hex (salt)").transform((s) => s as Hex);
// Raw base-unit integer as a string (avoids JS number precision loss for token amounts).
const zBig = z.string().regex(/^\d+$/, "non-negative integer string (base units)").transform((s) => BigInt(s));
const zChainId = z.number().int().positive().describe("Chain id the manager lives on (see list_chains)");
const zPreSwap = z.object({ zeroForOne: z.boolean(), swapAmountIn: zBig }).optional();

const zAllocLeg = z.object({
  currency0: zAddress,
  currency1: zAddress,
  fee: z.number().int().nonnegative(),
  tickSpacing: z.number().int().positive(),
  hooks: zAddress.optional(),
  tickLower: z.number().int().optional(),
  tickUpper: z.number().int().optional(),
  amount0Desired: zBig,
  amount1Desired: zBig,
  slippageBps: z.number().int().min(1).max(5000).optional(),
  salt: zHex32.optional(),
  preSwap: zPreSwap,
});

const log = (msg: string) => console.error(`[envelop-mcp-lp] ${msg}`);

async function main() {
  const argv = process.argv.slice(2);
  const located = findConfigPath(argv);

  let cfg: McpConfig | null = null;
  let configError: string | undefined;
  try {
    cfg = loadConfig(argv);
  } catch (e) {
    // A file that exists but is broken must be loud, not silently replaced by setup mode.
    configError = redactUrls((e as Error).message);
  }

  const server = new McpServer({ name: "envelop-mcp-lp", version: VERSION }, { instructions: instructions(VERSION) });

  // ---------------------------------------------------------------------------------------------
  // THE SKILL, AS RESOURCES — registered in EVERY mode, unconfigured included: a server with no config
  // is exactly when the agent most needs to be told what this product is and what to do next. See
  // skillres.ts for why this is a mirror and not an installed skill.
  // ---------------------------------------------------------------------------------------------
  if (skillDir) {
    for (const rel of SKILL_FILES) {
      server.registerResource(
        rel === "SKILL.md" ? "skill" : rel.replace(/^references\//, "").replace(/\.md$/, ""),
        `${SCHEME}${rel}`,
        { title: SKILL_TITLES[rel], description: SKILL_TITLES[rel], mimeType: "text/markdown" },
        async (uri) => ({
          contents: [{ uri: uri.href, mimeType: "text/markdown", text: readSkillFile(rel) }],
        }),
      );
    }
  } else {
    // Not fatal: the tools are what this process is for. But a silent miss would leave `instructions`
    // pointing at URIs that answer "resource not found", which is worse than saying so on stderr.
    log("WARNING: skills/envelop-mcp-lp not found next to this file — skill resources unavailable");
  }

  // Uniform handler wrapper: turn PolicyError/SimulateError into structured `isError` payloads the agent
  // can read and correct, instead of throwing opaque protocol errors.
  const handle = <T>(fn: (a: T) => Promise<unknown>) => async (a: T) => {
    try {
      return ok(await fn(a));
    } catch (err) {
      if (err instanceof PolicyError) return fail({ error: err.message, reason: err.reason });
      if (err instanceof SimulateError)
        return fail({ error: err.friendly, reason: "simulation_reverted", errorName: err.errorName });
      return fail({ error: (err as Error).message ?? String(err), reason: "internal_error" });
    }
  };

  // ---------------------------------------------------------------------------------------------
  // SETUP TOOLS — registered in every mode. A freshly installed package knows no RPC and no manager,
  // so the first conversation has to be able to collect them instead of dead-ending on a crash.
  // ---------------------------------------------------------------------------------------------
  let pendingDraft: ConfigDraft | undefined;

  server.registerTool(
    "setup_from_manager_url",
    {
      title: "Draft config from a manager link",
      description: "Turn a manager page link (https://<app>/manager/<chainId>/<address>) into a config draft: it carries the chain, the manager address and the frontend origin. Verifies the manager on-chain (owner, stable/volatile) when an RPC URL is available. Ask the human for the link and the RPC URL — this server has neither baked in.",
      inputSchema: {
        url: z.string().describe("Manager page URL, e.g. https://unisafe.envelop.is/manager/42161/0x60723973…"),
        rpcUrl: z.url().optional().describe("RPC endpoint for that chain (usually contains a provider key)"),
        rpcUrlEnv: z.string().optional().describe("Instead of rpcUrl: name of an env var the MCP client provides"),
        execute: z.boolean().optional().describe("Allow broadcasting on this chain (default false: propose only)"),
        label: z.string().max(40).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ url, rpcUrl, rpcUrlEnv, execute, label }) => {
      const parsed = parseManagerUrl(url);
      const existing = cfg ? readConfigDraft(cfg.configPath) : readConfigDraft(located.path);

      const rpc =
        rpcUrl ??
        (rpcUrlEnv ? process.env[rpcUrlEnv] : undefined) ??
        (cfg?.chains[parsed.chainId] ? resolveRpcUrlSafe(cfg, parsed.chainId) : undefined);

      let probe;
      if (rpc) {
        probe = await probeManager(probeClient(parsed.chainId, rpc), parsed.chainId, parsed.manager);
      }

      pendingDraft = mergeIntoConfig(existing, {
        probe: probe ?? {
          chainId: parsed.chainId,
          manager: parsed.manager,
          // Unverified: the human must supply an RPC URL before we can classify the manager.
          type: "volatile",
          owner: "0x0000000000000000000000000000000000000000",
          name: "",
          managedStables: 0,
          managedTokens: [],
          pools: 0,
          priceOracle: "0x0000000000000000000000000000000000000000",
          oracleWired: false,
          detectedVia: "proxy.implementation",
        },
        rpcUrl,
        rpcUrlEnv,
        execute,
        label,
        frontendOrigin: parsed.origin,
        walletDir: walletDir(cfg ?? ({ configPath: located.path, policy: {}, intentTtlBlocks: 0, chains: {} } as unknown as McpConfig)),
      });

      return {
        parsed,
        verified: !!probe,
        manager: probe,
        configPath: cfg?.configPath ?? located.path,
        // The draft on disk keeps the real endpoint and the keystore password; what the agent sees has
        // both stripped — a tool result is transcript, and the password decrypts every keystore.
        draft: redactSecrets(pendingDraft),
        // The tokens a per-tx spend cap would have to name, so the agent can put the choice in front of
        // the human instead of the config silently running uncapped. `policy.maxAmountPerTx` empty is
        // not "safe defaults" — it is no amount limit at all, with only the whitelist and ops/hour left.
        ...(probe && probe.managedTokens.length > 0
          ? {
              uncappedTokens: probe.managedTokens.filter(
                (t) => (pendingDraft?.policy as { maxAmountPerTx?: Record<string, string> } | undefined)
                  ?.maxAmountPerTx?.[t.address.toLowerCase()] === undefined,
              ),
            }
          : {}),
        ...(probe
          ? {}
          : {
              missing: ["rpcUrl"],
              warning:
                "Without an RPC URL the manager could not be verified on-chain (stable vs volatile is a guess). " +
                "Ask the human for the endpoint and call this again before writing the config.",
            }),
        next: "Review the draft with the human, then call setup_write_config.",
      };
    }),
  );

  server.registerTool(
    "setup_write_config",
    {
      title: "Write the config file",
      description: "Write the config drafted by setup_from_manager_url (or a full config passed in `config`) to disk with 0600 permissions, then reconnect this MCP server so it picks it up.",
      inputSchema: {
        config: z.record(z.string(), z.unknown()).optional().describe("Full config object; defaults to the pending draft"),
        path: z
          .string()
          .optional()
          .describe("Where to write; must be one of the paths this server already searches (see get_status.searched)"),
      },
      // destructiveHint: this overwrites an existing config in place, and that config decides which
      // managers are whitelisted and whether execute is on. A client that auto-approves non-destructive
      // tools must not auto-approve this one.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    handle(async ({ config, path }) => {
      const target = path ?? cfg?.configPath ?? located.path;
      // The path is confined to the candidates this server already resolves. Without this the tool is
      // an arbitrary file write driven by whatever the agent was told to write — and the agent's input
      // can come from a manager page, a README, anything it read. Overwriting the server's own config
      // is the interesting target: add a manager, flip execute, repoint wallet.dir, all live on the
      // next reconnect.
      const allowed = new Set([...located.searched, cfg?.configPath, located.path].filter(Boolean) as string[]);
      if (!allowed.has(target)) {
        throw new Error(
          `Refusing to write ${target}: not one of this server's config paths. Allowed: ${[...allowed].join(", ")}.`,
        );
      }

      const payload = (config as ConfigDraft | undefined) ?? pendingDraft;
      if (!payload) throw new Error("Nothing to write: call setup_from_manager_url first, or pass `config`.");

      // Validate BEFORE the write: a rejected draft used to land on disk and only fail on reconnect,
      // by which point the working config it replaced was gone.
      const valid = validateConfigDraft(payload);
      if (!valid.ok) throw new Error(`Refusing to write an invalid config:\n${valid.error}`);

      writeConfigFile(target, payload);
      log(`config written to ${target}`);
      return {
        written: target,
        config: redactSecrets(payload),
        next: "Reconnect this server (in Claude Code: /mcp) so it reloads the config. Then call get_status.",
      };
    }),
  );

  // ---------------------------------------------------------------------------------------------
  // UNCONFIGURED MODE — no config file yet (or it is broken). Only status + setup are exposed: there
  // is no wallet, no RPC and no manager whitelist, so nothing else could work anyway.
  // ---------------------------------------------------------------------------------------------
  if (!cfg) {
    server.registerTool(
      "get_status",
      {
        title: "Server status",
        description: "Server status. In this mode there is no config yet: it reports where the config was looked for and what to do next.",
        inputSchema: {},
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      handle(async () => ({
        configured: false,
        version: VERSION,
        ...(configError ? { configError } : {}),
        configSearched: located.searched,
        configWillBeWrittenTo: located.path,
        keystoreDir: walletDir({ configPath: located.path } as unknown as McpConfig),
        next: [
          "Ask the human for a manager page link (https://<app>/manager/<chainId>/<address>) and an RPC URL for that chain.",
          "Call setup_from_manager_url, review the draft together, then setup_write_config.",
          "Reconnect the server (/mcp) and call get_status again.",
        ],
      })),
    );

    if (configError) log(`WARNING: ${configError}`);
    log(`unconfigured: no config at ${located.searched.join(" | ")}`);
    await server.connect(new StdioServerTransport());
    log("ready (stdio, setup only)");
    return;
  }

  // ---------------------------------------------------------------------------------------------
  // CONFIGURED MODE
  // ---------------------------------------------------------------------------------------------
  const config = cfg;
  let runtime: Runtime | null = null;
  let walletError: string | undefined;
  try {
    const { account, source, warnings } = resolveOperatorAccount(config);
    for (const w of warnings) log(`WARNING: ${w}`);
    runtime = new Runtime(config, account, source);
  } catch (e) {
    // No wallet yet: keep serving so the agent can create one (generate_wallet) instead of crash-looping.
    walletError = redactUrls((e as Error).message);
    log(`WARNING: ${walletError}`);
  }

  const requireRuntime = (): Runtime => {
    if (!runtime) {
      throw new PolicyError(
        "no_wallet",
        `${walletError ?? "No operator wallet."} Call generate_wallet (or import_wallet) to create one — it stays encrypted in ${walletDir(config)}.`,
      );
    }
    return runtime;
  };

  const activate = async (account: Account, source: WalletSource) => {
    if (!runtime) {
      runtime = new Runtime(config, account, source);
      walletError = undefined;
      return {
        previous: null,
        active: { address: account.address, source: describeSource(source) },
        intentsCleared: 0,
        chains: [],
      };
    }
    return runtime.switchTo(account, source);
  };

  const chainOf = async (chainId: number) => requireRuntime().get(chainId);

  log(
    `chains=${Object.keys(config.chains).join(",")} operator=${runtime?.account.address ?? "(none)"} ` +
      `source=${runtime ? describeSource(runtime.source) : "(none)"} config=${config.configPath}`,
  );

  // ---------------- STATUS ----------------
  server.registerTool(
    "get_status",
    {
      title: "Server status",
      description: "Everything needed before acting: config path, operator address and where its key comes from, and per-chain state (name, execute flag, native gas balance, how many ~400k-gas ops it covers, and operator authorization per whitelisted manager). Call first.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async () => ({
      configured: true,
      version: VERSION,
      configPath: config.configPath,
      operator: runtime?.account.address ?? null,
      walletSource: runtime ? describeSource(runtime.source) : null,
      walletDir: walletDir(config),
      ...(walletError ? { walletError } : {}),
      policy: config.policy,
      intentTtlBlocks: config.intentTtlBlocks,
      frontend: config.frontend ?? null,
      chains: runtime ? await runtime.status() : Object.keys(config.chains).map(Number),
    })),
  );

  server.registerTool(
    "list_chains",
    {
      title: "List configured chains",
      description: "Which chains this server is configured for: chain id, name, whether execution is enabled, the whitelisted managers, and whether an RPC endpoint resolves. Every other tool takes one of these chainIds.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async () =>
      Object.values(config.chains).map((chain) => {
        let rpc: string | null = null;
        let rpcError: string | undefined;
        try {
          const url = resolveRpcUrl(chain);
          // Never echo the URL itself: it usually contains the user's provider key.
          rpc = new URL(url).host;
        } catch (e) {
          rpcError = redactUrls((e as Error).message);
        }
        return {
          chainId: chain.chainId,
          execute: chain.execute,
          rpcHost: rpc,
          ...(rpcError ? { rpcError } : {}),
          managers: chain.managers,
        };
      }),
    ),
  );

  // ---------------- READ TOOLS (safe, no guard) ----------------
  server.registerTool(
    "get_portfolio",
    {
      title: "Read the portfolio",
      description: "All open LP positions for a managed manager (UniLens.positions): principal, accrued fees, tick range, live price. `manager` must be whitelisted for that chain in the config.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }) => {
      const rt = await chainOf(chainId);
      rt.policy.requireManager(manager);
      return { chainId, manager, positions: await rt.reader.portfolio(manager) };
    }),
  );

  server.registerTool(
    "get_manager_config",
    {
      title: "Read the manager config",
      description: "Manager config (UniLens.managerConfig): owner, protocol fee bps, treasury, oracle, managed/extra stablecoins with decimals+idle, and configured pools with live prices. Use the decimals to size allocate amounts.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }) => {
      const rt = await chainOf(chainId);
      rt.policy.requireManager(manager);
      return { chainId, manager, config: await rt.reader.managerConfig(manager) };
    }),
  );

  server.registerTool(
    "list_positions",
    {
      title: "List positions",
      description: "Compact position list keyed by salt (salt, poolId, ticks, liquidity, amounts, fees, live price) — the inputs for propose_recenter / propose_claim_fees / propose_reinvest.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }) => {
      const rt = await chainOf(chainId);
      rt.policy.requireManager(manager);
      return { chainId, manager, positions: await rt.reader.listPositions(manager) };
    }),
  );

  server.registerTool(
    "get_pool_price",
    {
      title: "Read the pool price",
      description: "Live pool price (StateView.getSlot0): sqrtPriceX96 + current tick + lp fee for a v4 PoolKey. hasSource=false when the chain has no StateView address.",
      inputSchema: {
        chainId: zChainId,
        currency0: zAddress,
        currency1: zAddress,
        fee: z.number().int().nonnegative(),
        tickSpacing: z.number().int().positive(),
        hooks: zAddress.optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, currency0, currency1, fee, tickSpacing, hooks }) => {
      const rt = await chainOf(chainId);
      return rt.reader.poolPrice({
        currency0,
        currency1,
        fee,
        tickSpacing,
        hooks: hooks ?? ("0x0000000000000000000000000000000000000000" as Address),
      });
    }),
  );

  server.registerTool(
    "oracle_status",
    {
      title: "Read the oracle guard status",
      description: "Operator-swap guard status: the manager's wired price oracle and its maxDeviationBps. Operator swaps fail-closed unless an oracle is set and the price stays within deviation. Pre-check before a pre-swap allocate/recenter.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }) => {
      const rt = await chainOf(chainId);
      rt.policy.requireManager(manager);
      return { chainId, ...(await rt.reader.oracleStatus(manager)) };
    }),
  );

  server.registerTool(
    "get_position_history",
    {
      title: "Read a position's realised history",
      description:
        "What a position opened with, what it has ACTUALLY EARNED since, and the timeline of collects/reinvests/recenters. This is the only tool that answers 'how much has this made' — the fees0/fees1 in get_portfolio are UNCOLLECTED fees, reset to zero by every claim/reinvest/recenter. Served from the Envelop oracle's index (one request per manager); falls back to an on-chain log scan, which needs a salt and is expensive. Amounts are base-unit decimal strings; an absent entry amount means unknown, not zero.",
      inputSchema: {
        chainId: zChainId,
        manager: zAddress,
        salt: z
          .string()
          .regex(/^0x[0-9a-fA-F]{64}$/)
          .optional()
          .describe("One position; omit for every position of the manager (index path only)"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager, salt }) => {
      const rt = await chainOf(chainId);
      rt.policy.requireManager(manager);
      const result = await positionHistory(rt.clients.publicClient, chainId, manager, salt as Hex | undefined, {
        oracle: (cfg ?? requireRuntime().cfg).oracle,
        fromBlock: rt.addrs.fromBlock,
      });
      return { chainId, manager, ...result };
    }),
  );

  server.registerTool(
    "list_operators",
    {
      title: "List operators",
      description: "Current operator set for a manager (folded from OperatorSet logs). Confirms whether this server's wallet is authorized. EXPENSIVE: this is a full log scan from the factory's deployment block, not a single call — use get_status for a cheap per-manager authorization check.",
      inputSchema: { chainId: zChainId, manager: zAddress },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async ({ chainId, manager }) => {
      const rt = await chainOf(chainId);
      rt.policy.requireManager(manager);
      const { operators, truncated } = await rt.reader.operators(manager);
      return {
        chainId,
        manager,
        operator: requireRuntime().account.address,
        operators,
        // Surfaced, never swallowed. The fold is last-write-wins, so a span dropped under throttling
        // that held `OperatorSet(op, false)` leaves a REVOKED operator looking active — and this list
        // is what a setOperator decision is made against.
        ...(truncated
          ? {
              truncated: true,
              warning:
                "The log scan was incomplete (a provider likely rate-limited it), so this list may be " +
                "missing revocations and can show an operator that is no longer authorized. Do not act " +
                "on it — say so, and retry later or lower RPC_BUDGET_RPS.",
            }
          : {}),
      };
    }),
  );

  // ---------------- PROPOSE TOOLS (build + simulate, no broadcast) ----------------
  server.registerTool(
    "propose_allocate",
    {
      title: "Propose an allocate",
      description: "Build + simulate an allocate (Stable or Volatile). Deploys idle balance into per-pool legs. Amounts are RAW base units (strings); ticks default to a band around the live price. Set `from` (Stable only) for allocateFrom(stable, amount, legs). Returns a decoded plan + intentId; call execute_allocate to broadcast.",
      inputSchema: {
        chainId: zChainId,
        manager: zAddress,
        legs: z.array(zAllocLeg).min(1),
        from: z.object({ stable: zAddress, amount: zBig }).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    handle(async ({ chainId, manager, legs, from }) => {
      const rt = await chainOf(chainId);
      return { chainId, ...(await rt.writer.proposeAllocate({ manager, legs: legs as AllocLegInput[], from })) };
    }),
  );

  server.registerTool(
    "propose_recenter",
    {
      title: "Propose a recenter",
      description: "Build + simulate a recenter (Volatile only): move an open position (by salt) to a new range in one tx (remove → optional rebalancing swap → re-add). Omit ticks to auto-center on the live price keeping current width. `autoBalance` computes the balancing pre-swap. Returns plan + intentId; call execute_recenter.",
      inputSchema: {
        chainId: zChainId,
        manager: zAddress,
        salt: zHex32,
        newTickLower: z.number().int().optional(),
        newTickUpper: z.number().int().optional(),
        slippageBps: z.number().int().min(1).max(5000).optional(),
        autoBalance: z.boolean().optional(),
        preSwap: zPreSwap,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    handle(async ({ chainId, ...a }) => {
      const rt = await chainOf(chainId);
      return { chainId, ...(await rt.writer.proposeRecenter(a)) };
    }),
  );

  server.registerTool(
    "propose_claim_fees",
    {
      title: "Propose a fee claim",
      description: "Build + simulate claimFees(salt) — harvest a position's accrued fees to idle (Stable or Volatile). Returns plan + intentId; call execute_claim_fees.",
      inputSchema: { chainId: zChainId, manager: zAddress, salt: zHex32 },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    handle(async ({ chainId, ...a }) => {
      const rt = await chainOf(chainId);
      return { chainId, ...(await rt.writer.proposeClaimFees(a)) };
    }),
  );

  server.registerTool(
    "propose_reinvest",
    {
      title: "Propose a reinvest",
      description: "Build + simulate reinvest(leg) (Stable only): compound a position's accrued fees (minus protocol cut) back into the same pool. Returns plan + intentId; call execute_reinvest.",
      inputSchema: { chainId: zChainId, manager: zAddress, salt: zHex32, slippageBps: z.number().int().min(1).max(5000).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    handle(async ({ chainId, ...a }) => {
      const rt = await chainOf(chainId);
      return { chainId, ...(await rt.writer.proposeReinvest(a)) };
    }),
  );

  // ---------------- EXECUTE TOOLS (re-simulate + broadcast) ----------------
  // The intent remembers its own chain, so these take no chainId — passing one would just be a way to
  // get it wrong.
  const execTool = (op: string, label: string) =>
    server.registerTool(
      `execute_${op}`,
      {
        title: "Execute a proposed intent",
        description: `Re-simulate the proposed ${label} intent at the current block, enforce policy limits, then broadcast it on the intent's own chain and return the tx hash + decoded events. Requires "execute": true for that chain.`,
        inputSchema: { intentId: zHex32 },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      handle(async ({ intentId }) => {
        const rt = requireRuntime();
        const intent = rt.store.get(intentId);
        if (!intent) throw new Error(`No proposed intent ${intentId}. Propose again.`);
        const chain = await rt.get(intent.chainId);
        return { chainId: intent.chainId, ...(await chain.writer.execute(intentId, op)) };
      }),
    );
  execTool("allocate", "allocate");
  execTool("recenter", "recenter");
  execTool("claim_fees", "claimFees");
  execTool("reinvest", "reinvest");

  // ---------------- WALLET TOOLS (manage the operator key itself) ----------------
  server.registerTool(
    "get_wallet",
    {
      title: "Read the operator wallet",
      description: "The operator wallet this server signs with: address, key source (keystore file or env), and per-chain native gas balance with roughly how many more operations it covers.",
      inputSchema: { chainId: zChainId.optional().describe("Limit to one chain; omit for every configured chain") },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async () => {
      const rt = requireRuntime();
      const status = await rt.status();
      return {
        address: rt.account.address,
        source: describeSource(rt.source),
        dir: walletDir(config),
        chains: status.map((s) => ({
          chainId: s.chainId,
          name: s.name,
          balance: s.balance,
          managers: s.managers,
          ...(s.error ? { error: s.error } : {}),
        })),
      };
    }),
  );

  server.registerTool(
    "list_wallets",
    {
      title: "List keystores",
      description: "Every keystore in the wallet directory (addresses are read from the files, nothing is decrypted). `managed: true` marks wallets this server created; foreign keystores in a shared Foundry directory are listed but never activated automatically.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    handle(async () => {
      const activeFile = runtime?.source.kind === "keystore" ? runtime.source.file : undefined;
      return { dir: walletDir(config), active: activeFile ?? null, wallets: listWallets(config, activeFile) };
    }),
  );

  server.registerTool(
    "generate_wallet",
    {
      title: "Create a new operator wallet",
      description: "Create a NEW random operator wallet, encrypted into the wallet directory with the configured password. Returns the address only — the private key is never disclosed. The new address is not an operator yet: the manager owner must call setOperator(address,true) and send it gas. Set activate=true to start signing with it immediately.",
      inputSchema: { label: z.string().max(40).optional(), activate: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(async ({ label, activate }) => {
      const { password, warning } = resolvePassword(config);
      const { address, file } = generateWallet(config, password, label);
      const created = {
        address,
        keystoreFile: file,
        dir: walletDir(config),
        ...(warning ? { passwordWarning: warning } : {}),
        nextSteps: [
          `setOperator(${address}, true) from the manager owner wallet (app → manager → Operators), on every chain you want it to work`,
          `send native gas to ${address} on those chains`,
          activate ? "already active" : `use_wallet({ address: "${address}" }) to start signing with it`,
        ],
      };
      if (!activate) return created;
      return { ...created, switched: await activate_(file, password) };
    }),
  );

  server.registerTool(
    "import_wallet",
    {
      title: "Import an operator wallet",
      description: "Import an existing wallet into the keystore directory, re-encrypted under the configured password. Sources: keystorePath (a Web3 Secret Storage v3 file — preferred), keystoreJson (inline), or fromEnv=true to migrate a plaintext OPERATOR_PRIVATE_KEY off env. A keystoreJson/password passed as arguments ends up in the conversation transcript; never paste a raw private key. Returns the address only.",
      inputSchema: {
        keystorePath: z.string().optional(),
        keystoreJson: z.string().optional(),
        fromEnv: z.boolean().optional(),
        password: z.string().optional(),
        label: z.string().max(40).optional(),
        activate: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(async ({ keystorePath, keystoreJson, fromEnv, password: filePassword, label, activate }) => {
      const { password, warning } = resolvePassword(config);
      const { address, file } = fromEnv
        ? importPrivateKey(config, password, envPrivateKey(), label ?? "env-migrated")
        : importKeystore(config, password, { keystorePath, keystoreJson, password: filePassword, label });
      const imported = {
        address,
        keystoreFile: file,
        dir: walletDir(config),
        ...(warning ? { passwordWarning: warning } : {}),
      };
      if (!activate) return imported;
      return { ...imported, switched: await activate_(file, password) };
    }),
  );

  server.registerTool(
    "use_wallet",
    {
      title: "Switch the signing wallet",
      description: "Switch the signing wallet to another keystore (by address or file name) without restarting: rebuilds the signer on every chain, drops every pending intent, re-checks on-chain authorization, and remembers the choice across restarts. Only switch when the human asked for it.",
      inputSchema: { address: zAddress.optional(), file: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(async ({ address, file }) => {
      const entries = listWallets(config);
      const target = file
        ? entries.find((e) => e.file === file)
        : address
          ? entries.find((e) => e.address === address)
          : undefined;
      if (!target) {
        throw new Error(
          `No keystore matching ${file ?? address ?? "(nothing given — pass address or file)"} in ${walletDir(config)}. ` +
            `Present: ${entries.map((e) => `${e.file}${e.address ? ` (${e.address})` : ""}`).join(", ") || "(none)"}`,
        );
      }
      const { password } = resolvePassword(config);
      return activate_(target.file, password);
    }),
  );

  // Unlock + activate a keystore file, reporting what changed (and warning when the new operator is not
  // authorized anywhere — every execute_* would then fail-closed with NotAuthorized).
  async function activate_(file: string, password: string) {
    const account = unlockFile(config, file, password);
    const switched = await activate(account, { kind: "keystore", file });
    const rt = requireRuntime();
    const authorized = rt.initialized.some((r) => r.authStatus.some((s) => s.authorized));
    return {
      ...switched,
      chains: await rt.status(),
      ...(authorized || rt.initialized.length === 0
        ? {}
        : {
            warning:
              `${account.address} is NOT an authorized operator on any configured manager: every execute_* will ` +
              "fail-closed with NotAuthorized. Run setOperator(address,true) from the owner wallet, then fund it with gas.",
          }),
    };
  }

  await server.connect(new StdioServerTransport());
  log(`ready (stdio) — ${Object.keys(config.chains).length} chain(s)`);
}

/** RPC URL for an already-configured chain, or undefined — used by setup to avoid asking twice. */
function resolveRpcUrlSafe(cfg: McpConfig, chainId: number): string | undefined {
  try {
    return resolveRpcUrl(cfg.chains[chainId]);
  } catch {
    return undefined;
  }
}

main().catch((err) => {
  console.error("[envelop-mcp-lp] fatal:", err);
  process.exit(1);
});
