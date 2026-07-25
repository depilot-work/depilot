import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getAddress, type Address, type Hex } from "viem";
import { loadConfig } from "./config.js";
import { makeClients } from "./chain.js";
import { loadOperatorAccount, checkOperatorAuthorized } from "./signer.js";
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
  const account = loadOperatorAccount();
  const { publicClient, walletClient, chain } = makeClients(cfg.chainId, cfg.rpcUrl, account);
  const reader = new Reader(publicClient, cfg.chainId);
  const store = new IntentStore();
  const policy = new PolicyGuard(cfg);
  const writer = new Writer({ publicClient, walletClient, chain }, reader, cfg, store, policy);

  // Startup diagnostics to STDERR only (stdout is the MCP protocol channel).
  const authStatus = await checkOperatorAuthorized(publicClient, account.address, cfg.managers);
  console.error(`[lp-operator-mcp] chain=${cfg.chainId} operator=${account.address} execute=${cfg.execute}`);
  for (const s of authStatus) {
    console.error(
      `[lp-operator-mcp] manager ${s.label ?? s.manager} (${s.type}) authorized=${s.authorized}` +
        (s.authorized ? "" : "  ← run setOperator(operator,true) from the owner wallet"),
    );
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
    "Server + operator status: chain, operator address, whether execution is enabled, and per-manager operator authorization. Call first to confirm setup.",
    {},
    handle(async () => ({
      chainId: cfg.chainId,
      operator: account.address,
      execute: cfg.execute,
      intentTtlBlocks: cfg.intentTtlBlocks,
      policy: cfg.policy,
      managers: authStatus,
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
      return { manager, operator: account.address, operators: await reader.operators(manager) };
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
