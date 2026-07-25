import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getAddress, type Account, type Address, type Hex } from "viem";
import { loadConfig } from "./config.js";
import { makeClients, makeWalletClient } from "./chain.js";
import { resolveOperatorAccount, checkOperatorAuthorized, envPrivateKey, type OperatorStatus } from "./signer.js";
import {
  describeSource,
  generateWallet,
  importKeystore,
  importPrivateKey,
  listWallets,
  nativeBalance,
  requireWalletConfig,
  resolvePassword,
  unlockFile,
  walletDir,
  writeState,
  type WalletSource,
} from "./wallet.js";
import { Reader } from "./reads.js";
import { PolicyGuard, PolicyError } from "./policy.js";
import { IntentStore } from "./intents.js";
import { Writer, SimulateError, type AllocLegInput } from "./write.js";
import { ok, fail } from "./json.js";

// ---- reusable zod pieces ----
const zAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "0x-prefixed 20-byte address")
  .transform((s) => getAddress(s) as Address);
const zHex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "0x-prefixed 32-byte hex (salt)").transform((s) => s as Hex);
// Raw base-unit integer as a string (avoids JS number precision loss for token amounts).
const zBig = z.string().regex(/^\d+$/, "non-negative integer string (base units)").transform((s) => BigInt(s));
const zPreSwap = z
  .object({ zeroForOne: z.boolean(), swapAmountIn: zBig })
  .optional();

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

async function main() {
  const cfg = loadConfig();
  const { account, source, warnings } = resolveOperatorAccount(cfg);
  // One mutable Clients object shared with the Writer: a wallet switch replaces `walletClient` on THIS
  // object, so every already-constructed component signs with the new operator (see switchTo below).
  const clients = makeClients(cfg.chainId, cfg.rpcUrl, account);
  const { publicClient, chain } = clients;
  const reader = new Reader(publicClient, cfg.chainId);
  const store = new IntentStore();
  const policy = new PolicyGuard(cfg);
  const writer = new Writer(clients, reader, cfg, store, policy);

  // Live operator identity. Read through `session` everywhere — never close over `account`, or a tool
  // would keep reporting the wallet the server booted with.
  const session: { account: Account; source: WalletSource; authStatus: OperatorStatus[] } = {
    account,
    source,
    authStatus: await checkOperatorAuthorized(publicClient, account.address, cfg.managers),
  };

  // Startup diagnostics to STDERR only (stdout is the MCP protocol channel).
  for (const w of warnings) console.error(`[lp-operator-mcp] WARNING: ${w}`);
  const logIdentity = () => {
    console.error(
      `[lp-operator-mcp] chain=${cfg.chainId} operator=${session.account.address} ` +
        `source=${describeSource(session.source)} execute=${cfg.execute}`,
    );
    for (const s of session.authStatus) {
      console.error(
        `[lp-operator-mcp] manager ${s.label ?? s.manager} (${s.type}) authorized=${s.authorized}` +
          (s.authorized ? "" : "  ← run setOperator(operator,true) from the owner wallet"),
      );
    }
  };
  logIdentity();

  /**
   * Hot-swap the signing wallet. Rebuilds the wallet client in place, drops every pending intent (they
   * were simulated from the old operator), re-checks on-chain authorization, and persists the choice so
   * a restart comes back on the same wallet. The rate limiter is deliberately NOT reset — the ops/hour
   * budget belongs to the server, otherwise switching wallets would be a way around it.
   */
  async function switchTo(next: Account, nextSource: WalletSource) {
    const previous = { address: session.account.address, source: describeSource(session.source) };
    clients.walletClient = makeWalletClient(chain, cfg.rpcUrl, next);
    session.account = next;
    session.source = nextSource;
    const intentsCleared = store.clear();
    session.authStatus = await checkOperatorAuthorized(publicClient, next.address, cfg.managers);
    if (nextSource.kind === "keystore") writeState(requireWalletConfig(cfg), nextSource.file, next.address);
    logIdentity();

    const authorized = session.authStatus.some((s) => s.authorized);
    return {
      previous,
      active: { address: next.address, source: describeSource(nextSource) },
      intentsCleared,
      managers: session.authStatus,
      balance: await nativeBalance(publicClient, next.address, chain.nativeCurrency.symbol),
      ...(authorized
        ? {}
        : {
            warning:
              `${next.address} is NOT an authorized operator on any configured manager: every execute_* will ` +
              "fail-closed with NotAuthorized. Run setOperator(address,true) from the owner wallet " +
              "(stablelp-ui → manager → Operators), then fund the address with gas.",
          }),
    };
  }

  const server = new McpServer({ name: "lp-operator-mcp", version: "0.1.0" });

  // Uniform handler wrapper: turn PolicyError/SimulateError into structured `isError` payloads the agent
  // can read and correct, instead of throwing opaque protocol errors.
  const handle = <T>(fn: (a: T) => Promise<unknown>) => async (a: T) => {
    try {
      return ok(await fn(a));
    } catch (err) {
      if (err instanceof PolicyError) return fail({ error: err.message, reason: err.reason });
      if (err instanceof SimulateError) return fail({ error: err.friendly, reason: "simulation_reverted", errorName: err.errorName });
      return fail({ error: (err as Error).message ?? String(err), reason: "internal_error" });
    }
  };

  // ---------------- READ TOOLS (safe, no guard) ----------------
  server.tool(
    "get_status",
    "Server + operator status: chain, operator address, where its key comes from, gas balance, whether execution is enabled, and per-manager operator authorization. Call first to confirm setup.",
    {},
    handle(async () => ({
      chainId: cfg.chainId,
      operator: session.account.address,
      walletSource: describeSource(session.source),
      walletDir: cfg.wallet ? walletDir(cfg.wallet) : null,
      walletBalance: await nativeBalance(publicClient, session.account.address, chain.nativeCurrency.symbol),
      execute: cfg.execute,
      intentTtlBlocks: cfg.intentTtlBlocks,
      policy: cfg.policy,
      managers: session.authStatus,
    })),
  );

  server.tool(
    "get_portfolio",
    "All open LP positions for a managed manager (UniLens.positions): principal, accrued fees, tick range, live price. `manager` must be whitelisted in the server config.",
    { manager: zAddress },
    handle(async ({ manager }) => {
      policy.requireManager(manager);
      return { manager, positions: await reader.portfolio(manager) };
    }),
  );

  server.tool(
    "get_manager_config",
    "Manager config (UniLens.managerConfig): owner, protocol fee bps, treasury, oracle, managed/extra stablecoins with decimals+idle, and configured pools with live prices. Use the decimals to size allocate amounts.",
    { manager: zAddress },
    handle(async ({ manager }) => {
      policy.requireManager(manager);
      return { manager, config: await reader.managerConfig(manager) };
    }),
  );

  server.tool(
    "list_positions",
    "Compact position list keyed by salt (salt, poolId, ticks, liquidity, amounts, fees, live price) — the inputs for propose_recenter / propose_claim_fees / propose_reinvest.",
    { manager: zAddress },
    handle(async ({ manager }) => {
      policy.requireManager(manager);
      return { manager, positions: await reader.listPositions(manager) };
    }),
  );

  server.tool(
    "get_pool_price",
    "Live pool price (StateView.getSlot0): sqrtPriceX96 + current tick + lp fee for a v4 PoolKey. hasSource=false when the chain has no StateView configured.",
    {
      currency0: zAddress,
      currency1: zAddress,
      fee: z.number().int().nonnegative(),
      tickSpacing: z.number().int().positive(),
      hooks: zAddress.optional(),
    },
    handle(async ({ currency0, currency1, fee, tickSpacing, hooks }) =>
      reader.poolPrice({ currency0, currency1, fee, tickSpacing, hooks: hooks ?? ("0x0000000000000000000000000000000000000000" as Address) }),
    ),
  );

  server.tool(
    "oracle_status",
    "Operator-swap guard status: the manager's wired price oracle and its maxDeviationBps. Operator swaps fail-closed unless an oracle is set and the price stays within deviation. Pre-check before a pre-swap allocate/recenter.",
    { manager: zAddress },
    handle(async ({ manager }) => {
      policy.requireManager(manager);
      return reader.oracleStatus(manager);
    }),
  );

  server.tool(
    "list_operators",
    "Current operator set for a manager (folded from OperatorSet logs). Confirms whether this server's operator key is authorized.",
    { manager: zAddress },
    handle(async ({ manager }) => {
      policy.requireManager(manager);
      return { manager, operator: session.account.address, operators: await reader.operators(manager) };
    }),
  );

  // ---------------- WALLET TOOLS (manage the operator key itself) ----------------
  server.tool(
    "get_wallet",
    "The operator wallet this server signs with: address, key source (keystore file or env), native gas balance, current gas price, roughly how many more operations that balance covers, and per-manager authorization.",
    {},
    handle(async () => ({
      address: session.account.address,
      source: describeSource(session.source),
      balance: await nativeBalance(publicClient, session.account.address, chain.nativeCurrency.symbol),
      managers: session.authStatus,
    })),
  );

  server.tool(
    "list_wallets",
    "Every encrypted keystore in the server's wallet directory (address is read from the file, nothing is decrypted), flagging the active one. Empty when the server runs on the legacy OPERATOR_PRIVATE_KEY env key.",
    {},
    handle(async () => {
      const wallet = requireWalletConfig(cfg);
      const activeFile = session.source.kind === "keystore" ? session.source.file : undefined;
      return { dir: walletDir(wallet), active: activeFile ?? null, wallets: listWallets(wallet, activeFile) };
    }),
  );

  server.tool(
    "generate_wallet",
    "Create a NEW random operator wallet, encrypted into the server's keystore directory with the configured password. Returns the address only — the private key is never disclosed. The new address is not an operator yet: the manager owner must call setOperator(address,true) and send it gas. Set activate=true to start signing with it immediately.",
    {
      label: z.string().max(40).optional(),
      activate: z.boolean().optional(),
    },
    handle(async ({ label, activate }) => {
      const wallet = requireWalletConfig(cfg);
      const { password, warning } = resolvePassword(wallet);
      const { address, file } = generateWallet(wallet, password, label);
      const created = {
        address,
        keystoreFile: file,
        dir: walletDir(wallet),
        ...(warning ? { passwordWarning: warning } : {}),
        nextSteps: [
          `setOperator(${address}, true) from the manager owner wallet (stablelp-ui → manager → Operators)`,
          `send ${chain.nativeCurrency.symbol} to ${address} for gas`,
          activate ? "already active" : `use_wallet({ address: "${address}" }) to start signing with it`,
        ],
      };
      if (!activate) return created;
      return { ...created, switched: await switchTo(unlockFile(wallet, file, password), { kind: "keystore", file }) };
    }),
  );

  server.tool(
    "import_wallet",
    "Import an existing wallet into the server's keystore directory, re-encrypted under the server's configured password. Sources: keystorePath (a Web3 Secret Storage v3 file — preferred), keystoreJson (inline), or fromEnv=true to migrate the plaintext OPERATOR_PRIVATE_KEY the server booted with off env and onto an encrypted keystore. A keystoreJson/password passed as arguments ends up in the conversation transcript; never paste a raw private key. Returns the address only.",
    {
      keystorePath: z.string().optional(),
      keystoreJson: z.string().optional(),
      fromEnv: z.boolean().optional(),
      password: z.string().optional(),
      label: z.string().max(40).optional(),
      activate: z.boolean().optional(),
    },
    handle(async ({ keystorePath, keystoreJson, fromEnv, password: filePassword, label, activate }) => {
      const wallet = requireWalletConfig(cfg);
      const { password, warning } = resolvePassword(wallet);
      const { address, file } = fromEnv
        ? importPrivateKey(wallet, password, envPrivateKey(), label ?? "env-migrated")
        : importKeystore(wallet, password, {
            keystorePath,
            keystoreJson,
            password: filePassword,
            label,
          });
      const imported = {
        address,
        keystoreFile: file,
        dir: walletDir(wallet),
        ...(warning ? { passwordWarning: warning } : {}),
      };
      if (!activate) return imported;
      return { ...imported, switched: await switchTo(unlockFile(wallet, file, password), { kind: "keystore", file }) };
    }),
  );

  server.tool(
    "use_wallet",
    "Switch the signing wallet to another keystore (by address or file name) without restarting: rebuilds the signer, drops every pending intent, re-checks on-chain authorization, and remembers the choice across restarts. Only switch when the human asked for it.",
    {
      address: zAddress.optional(),
      file: z.string().optional(),
    },
    handle(async ({ address, file }) => {
      const wallet = requireWalletConfig(cfg);
      const entries = listWallets(wallet);
      const target = file
        ? entries.find((e) => e.file === file)
        : address
          ? entries.find((e) => e.address === address)
          : undefined;
      if (!target) {
        throw new Error(
          `No keystore matching ${file ?? address ?? "(nothing given — pass address or file)"} in ${walletDir(wallet)}. ` +
            `Present: ${entries.map((e) => `${e.file}${e.address ? ` (${e.address})` : ""}`).join(", ") || "(none)"}`,
        );
      }
      const { password } = resolvePassword(wallet);
      return switchTo(unlockFile(wallet, target.file, password), { kind: "keystore", file: target.file });
    }),
  );

  // ---------------- PROPOSE TOOLS (build + simulate, no broadcast) ----------------
  server.tool(
    "propose_allocate",
    "Build + simulate an allocate (Stable or Volatile). Deploys idle balance into per-pool legs. Amounts are RAW base units (strings); ticks default to a band around the live price. Set `from` (Stable only) for allocateFrom(stable, amount, legs). Returns a decoded plan + intentId; call execute_allocate to broadcast.",
    {
      manager: zAddress,
      legs: z.array(zAllocLeg).min(1),
      from: z.object({ stable: zAddress, amount: zBig }).optional(),
    },
    handle(async ({ manager, legs, from }) =>
      writer.proposeAllocate({ manager, legs: legs as AllocLegInput[], from }),
    ),
  );

  server.tool(
    "propose_recenter",
    "Build + simulate a recenter (Volatile only): move an open position (by salt) to a new range in one tx (remove → optional rebalancing swap → re-add). Omit ticks to auto-center on the live price keeping current width. `autoBalance` computes the balancing pre-swap. Returns plan + intentId; call execute_recenter.",
    {
      manager: zAddress,
      salt: zHex32,
      newTickLower: z.number().int().optional(),
      newTickUpper: z.number().int().optional(),
      slippageBps: z.number().int().min(1).max(5000).optional(),
      autoBalance: z.boolean().optional(),
      preSwap: zPreSwap,
    },
    handle(async (a) => writer.proposeRecenter(a)),
  );

  server.tool(
    "propose_claim_fees",
    "Build + simulate claimFees(salt) — harvest a position's accrued fees to idle (Stable or Volatile). Returns plan + intentId; call execute_claim_fees.",
    { manager: zAddress, salt: zHex32 },
    handle(async (a) => writer.proposeClaimFees(a)),
  );

  server.tool(
    "propose_reinvest",
    "Build + simulate reinvest(leg) (Stable only): compound a position's accrued fees (minus protocol cut) back into the same pool. Returns plan + intentId; call execute_reinvest.",
    { manager: zAddress, salt: zHex32, slippageBps: z.number().int().min(1).max(5000).optional() },
    handle(async (a) => writer.proposeReinvest(a)),
  );

  // ---------------- EXECUTE TOOLS (re-simulate + broadcast) ----------------
  const execTool = (op: string, label: string) =>
    server.tool(
      `execute_${op}`,
      `Re-simulate the proposed ${label} intent at the current block, enforce policy limits, then broadcast it and return the tx hash + decoded events. Requires "execute": true in the server config.`,
      { intentId: zHex32 },
      handle(async ({ intentId }) => writer.execute(intentId, op)),
    );
  execTool("allocate", "allocate");
  execTool("recenter", "recenter");
  execTool("claim_fees", "claimFees");
  execTool("reinvest", "reinvest");

  await server.connect(new StdioServerTransport());
  console.error("[lp-operator-mcp] ready (stdio)");
}

main().catch((err) => {
  console.error("[lp-operator-mcp] fatal:", err);
  process.exit(1);
});
