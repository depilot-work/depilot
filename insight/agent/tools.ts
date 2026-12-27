import type { IncomingMessage } from "node:http";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AgentInputError } from "./errors.js";
import {
  createManagerShape,
  depositShape,
  prepareCreateManager,
  prepareDeposit,
  prepareSetOperator,
  prepareWithdraw,
  setOperatorShape,
  withdrawShape,
  type PrepareDeps,
} from "./prepare.js";
import { getStrategy, listStrategies, type StrategyDeps } from "./strategies.js";
import {
  watchPost,
  watchPrepare,
  watchPrepareShape,
  watchSignedShape,
  watchStatus,
  watchStrategy,
  watchTerms,
  type ToolResult,
  type WatchApiDeps,
} from "./watch.js";

/**
 * The agent entry point (task_249, stage 1): Think Tank strategies, the Watcher, and unsigned owner
 * transactions — registered on the MCP server and served as REST from the same functions (server.ts's
 * rule: what an agent can ask and what a plain HTTP client can ask must not differ).
 *
 * Still no key and no signing: every write here is either typed data or an unsigned transaction for the
 * owner's own wallet, or a proxy to the Watcher, which verifies the owner's signature itself.
 */

export type AgentDeps = {
  prepare: PrepareDeps;
  strategies: StrategyDeps;
  watch: WatchApiDeps;
};

const json = (v: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(v, null, 2) }] });

/** An AgentInputError becomes an `isError` result the agent can read; anything else is thrown (a tool error). */
async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AgentInputError) return { content: [{ type: "text", text: JSON.stringify({ error: e.message, status: e.status }) }], isError: true };
    throw e;
  }
}

const zChainId = z.number().int().positive().describe("EVM chain id, e.g. 42161 for Arbitrum One");
const zManager = z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Manager NFT contract address");

const OWNER_TX =
  "Returns an UNSIGNED transaction {chainId, to, data, value} plus `simulation` — an eth_call of exactly it from `from` " +
  "(ok, or the revert decoded by name) — `warnings` and `next`. This server signs nothing: the sender signs and sends it " +
  "with their own wallet and pays the gas. ";

export function registerAgentTools(server: McpServer, deps: AgentDeps) {
  // ── Think Tank ──
  server.registerTool(
    "list_strategies",
    {
      title: "Think Tank strategies",
      description:
        "The liquidity strategies for stablecoin and volatile Uniswap v4 pools that the Depilot Think Tank factory has released (the shelf on Depilot's landing and /strategies): id, title, chain, " +
        "product (stable/volatile), pools, the paper run's live numbers and the backtest, and `blocked` — null when it may be started now, " +
        "otherwise why not. `fresh` says how old the shelf is. Free, read-only. Next: get_strategy(id) for one in full.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async () => guarded(async () => json(await listStrategies(deps.strategies))),
  );

  server.registerTool(
    "get_strategy",
    {
      title: "One Think Tank strategy in full",
      description:
        "One strategy by id (think-tank/<slug>) or slug: the shelf entry, its playbook, its `actions`, its agent rules " +
        "(strategy.json + STRATEGY.md) — returned only when they hash to the sha256 the shelf publishes, otherwise `rules.ok: false` " +
        "with the reason — and its manager template (the pools a manager for it is created with). `next` says how to run it: " +
        "prepare_create_manager with this strategy, then deposit and an operator, and watch_strategy for the Watcher.",
      inputSchema: { id: z.string().min(1).max(220).describe("think-tank/<slug> or <slug>") },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ id }) => guarded(async () => json(await getStrategy(id, deps.strategies))),
  );

  // ── Watcher (Сторож) ──
  server.registerTool(
    "watch_terms",
    {
      title: "Watcher: price and terms",
      description:
        "The Watcher follows a manager's positions against a Think Tank strategy and says when the strategy calls for an " +
        "action (Telegram to the owner; in `agent` mode it audits the owner's agent). Price per manager per period in USDC " +
        "(`priceUsdc` 0 = free beta), `periodDays`, how payment is taken (x402, in USDC) and the Telegram bot.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async () => guarded(() => watchTerms(deps.watch)),
  );

  server.registerTool(
    "watch_strategy",
    {
      title: "Watcher: can it follow this strategy?",
      description:
        "Whether the Watcher can follow a strategy, and how: `action` recenter (it says when to recenter) or notify (it says the " +
        "position is out of range), and the wait before it speaks. `ok: false` with a reason — do not ask the owner to sign or pay for it.",
      inputSchema: { id: z.string().min(1).max(220).describe("think-tank/<slug> or <slug>") },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ id }) => guarded(() => watchStrategy(deps.watch, id)),
  );

  server.registerTool(
    "watch_status",
    {
      title: "Watcher: a manager's watches",
      description:
        "A manager's watches (strategy, positions, mode, status, paid `until`) and the Watcher's current advice per position " +
        "(`due` = act now, `waiting` = out of range, inside the strategy's wait), plus the owner's shared strategy bindings. Public.",
      inputSchema: { chainId: zChainId, manager: zManager },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager }) => guarded(() => watchStatus(deps.watch, chainId, manager)),
  );

  server.registerTool(
    "watch_prepare",
    {
      title: "Watcher: typed data for the owner to sign",
      description:
        "Step 1 of starting (Watch), stopping (Unwatch) or sharing (Bind) a watch. Returns EIP-712 `typedData` for the manager's " +
        "OWNER (ownerOf(1) — `signer` names them) to sign with their own wallet, valid 10 minutes, and `next`: the tool to pass " +
        "{chainId, message, signature} to — watch_subscribe, watch_cancel or watch_bind. This server signs nothing and an agent's " +
        "own key is not the owner's unless it owns the manager.",
      inputSchema: watchPrepareShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => json(await watchPrepare(a, { publicUrl: deps.watch.publicUrl, clientFor: deps.prepare.clientFor }))),
  );

  server.registerTool(
    "watch_subscribe",
    {
      title: "Watcher: start or update a watch (may be paid)",
      description:
        "Step 2 of a Watch: the owner-signed message from watch_prepare. Free inside the manager's paid period or during the beta; " +
        "otherwise one period costs the `priceUsdc` watch_terms returns, paid by x402. Without payment the " +
        "result is an error whose structuredContent is the x402 PaymentRequired: an x402 MCP client retries with the payment in " +
        "_meta[\"x402/payment\"]; any other client POSTs `payBody` to `payUrl` and pays its HTTP 402 with an x402 wallet. " +
        "`extend: true` buys one more period now. Returns the watch and a Telegram link for the owner.",
      inputSchema: { ...watchSignedShape, extend: z.boolean().optional().describe("Pay for one more period even inside a paid one") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (a, extra) => guarded(() => watchPost("Watch", a, deps.watch, extra._meta as Record<string, unknown> | undefined)),
  );

  server.registerTool(
    "watch_cancel",
    {
      title: "Watcher: stop a watch",
      description: "Stop watching a manager for a strategy: the owner-signed `Unwatch` message from watch_prepare(kind: Unwatch). A paid period is not refunded and stays usable.",
      inputSchema: watchSignedShape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async (a) => guarded(() => watchPost("Unwatch", a, deps.watch)),
  );

  server.registerTool(
    "watch_bind",
    {
      title: "Watcher: share which positions follow a strategy",
      description:
        "The owner-signed `Bind` from watch_prepare(kind: Bind): which positions of the manager follow which strategy, so every " +
        "browser (and agent) sees it. No positions forgets the binding. No watching, no payment. Free.",
      inputSchema: watchSignedShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (a) => guarded(() => watchPost("Bind", a, deps.watch)),
  );

  // ── Owner transactions ──
  server.registerTool(
    "prepare_set_operator",
    {
      title: "Owner tx: allow or revoke an operator",
      description:
        OWNER_TX +
        "Owner only. An operator may rebalance (allocate, recenter, move, claim, reinvest) inside the manager's pools and can never " +
        "withdraw. To hand a manager to an operator agent, allow the address of the local depilot-operator server's operator wallet.",
      inputSchema: setOperatorShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => json(await prepareSetOperator(a, deps.prepare))),
  );

  server.registerTool(
    "prepare_deposit",
    {
      title: "Owner tx: deposit into a manager",
      description:
        OWNER_TX +
        "A plain transfer to the manager (an ERC-20 `transfer`, or a native value send) — managers do not pull, so there is no " +
        "approve. Amount in raw base units. The funds land idle; an operator or the owner then allocates them into positions.",
      inputSchema: depositShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => json(await prepareDeposit(a, deps.prepare))),
  );

  server.registerTool(
    "prepare_withdraw",
    {
      title: "Owner tx: withdraw idle funds",
      description:
        OWNER_TX +
        "Owner only. Moves idle balance (not in a position) out of the manager to `recipient`, one row per token, through the " +
        "owner escape hatch `executeEncodedTxBatch`. Liquidity inside positions is withdrawn in the app's Withdraw page, which " +
        "plans it against live prices.",
      inputSchema: withdrawShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => json(await prepareWithdraw(a, deps.prepare))),
  );

  server.registerTool(
    "prepare_create_manager",
    {
      title: "Tx: create a manager",
      description:
        OWNER_TX +
        "LPManagerFactory.createManagerNondeterministic on Base, Arbitrum, Unichain or Ethereum; `from` pays its gas. To create " +
        "without gas of your own on Base, Arbitrum or Unichain, use quote_create_manager → create_manager instead (the Depilot relayer, " +
        "paid in USDC; mainnet has no relayer). Anyone may send it; the manager NFT goes to `owner`. Either `strategy` (a Think Tank id: its " +
        "template fixes product and pools) or `product` + `pools`. The pool set is fixed forever; the chain's price oracle is wired in. " +
        "The new address is the `proxy` of the factory's EnvelopV2Deployment event in the receipt.",
      inputSchema: createManagerShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => json(await prepareCreateManager(a, deps.prepare))),
  );
}

// ─────────────────────────── REST ───────────────────────────

export type RestAnswer = { status: number; body: unknown; headers?: Record<string, string> };

const PREPARE = {
  set_operator: [setOperatorShape, prepareSetOperator],
  deposit: [depositShape, prepareDeposit],
  withdraw: [withdrawShape, prepareWithdraw],
  create_manager: [createManagerShape, prepareCreateManager],
} as const;

/**
 * REST twins of the tools above, or undefined when the path is not one of them:
 *   GET  /v2/strategies               list_strategies
 *   GET  /v2/strategies/<slug>        get_strategy
 *   POST /v2/prepare/<set_operator|deposit|withdraw|create_manager>   prepare_*  (JSON body = the tool's arguments)
 *   POST /v2/prepare/watch            watch_prepare
 * The Watcher's own REST (`/v2/watch/*`) is served by the monitor and routed to it by Traefik ahead of this
 * process, so its proxy tools have no twin here — they ARE the twin.
 */
export async function handleAgentRest(
  req: IncomingMessage,
  url: URL,
  deps: AgentDeps,
  readJson: () => Promise<unknown>,
): Promise<RestAnswer | undefined> {
  try {
    if (req.method === "GET" && url.pathname === "/v2/strategies") return { status: 200, body: await listStrategies(deps.strategies) };
    const one = url.pathname.match(/^\/v2\/strategies\/([A-Za-z0-9_-]{1,200})$/);
    if (req.method === "GET" && one) return { status: 200, body: await getStrategy(one[1], deps.strategies) };

    const prep = url.pathname.match(/^\/v2\/prepare\/([a-z_]+)$/);
    if (!prep) return undefined;
    if (req.method !== "POST") return { status: 405, body: { error: "POST a JSON body with the tool's arguments" }, headers: { allow: "POST" } };
    const body = await readJson();
    if (prep[1] === "watch") {
      const a = z.object(watchPrepareShape).safeParse(body);
      if (!a.success) return { status: 400, body: { error: z.prettifyError(a.error) } };
      return { status: 200, body: await watchPrepare(a.data, { publicUrl: deps.watch.publicUrl, clientFor: deps.prepare.clientFor }) };
    }
    const entry = PREPARE[prep[1] as keyof typeof PREPARE];
    if (!entry) return { status: 404, body: { error: `no such prepare: ${prep[1]}` } };
    const [shape, fn] = entry;
    const a = z.object(shape).safeParse(body);
    if (!a.success) return { status: 400, body: { error: z.prettifyError(a.error) } };
    return { status: 200, body: await (fn as (x: unknown, d: PrepareDeps) => Promise<unknown>)(a.data, deps.prepare) };
  } catch (e) {
    if (e instanceof AgentInputError) return { status: e.status, body: { error: e.message } };
    throw e;
  }
}
