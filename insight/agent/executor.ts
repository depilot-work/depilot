import type { IncomingMessage } from "node:http";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AgentInputError } from "./errors.js";
import { fromGet, MCP_PAYMENT_META_KEY, paidResult, paymentFromMeta, request, type ToolResult } from "./watch.js";
import type { RelayerApiDeps } from "./relayer.js";

/**
 * The cloud executor (task_273) on the hosted MCP: Envelop's relayer runs a manager on a strategy, as its
 * operator, for owners who cannot run the local depilot-operator. This process still holds no key — these
 * tools and REST routes are a thin proxy to the relayer's /executor/* API, like create_manager's.
 *
 * The owner's path, all from an agent: create_manager (or an existing manager) → prepare_set_operator
 * (relayer address, signed by the owner) → executor_prepare → the owner signs the Mandate →
 * executor_subscribe → executor_topup (x402) → executor_status.
 */

const LABEL = "The cloud executor";
const zChain = z.number().int().positive().describe("8453 Base, 42161 Arbitrum, 130 Unichain, 1 Ethereum");
const zAddr = z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("The manager address");

export const prepareToolShape = {
  chainId: zChain,
  manager: zAddr,
  strategy: z.string().min(1).max(220).describe("envelop/follow-price (Volatile), envelop/compound (Stable), or a Think Tank id think-tank/<slug> (list_strategies)"),
  maxOpsPerDay: z.number().int().min(1).max(48).optional().describe("Operations a day the executor may send (default 6, or the strategy's own lower budget)"),
  maxUsdcPerDay: z.number().positive().max(1000).optional().describe("USDC a day it may charge the manager's credit (default 2)"),
  days: z.number().int().min(1).max(366).optional().describe("How long the mandate runs (default 90)"),
};
const signedShape = {
  chainId: zChain,
  message: z.record(z.string(), z.unknown()).describe("The typed data's `message`, exactly as signed"),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/).describe("The owner's eth_signTypedData_v4 signature"),
};
const topupShape = { chainId: zChain, manager: zAddr, amountUsdc: z.number().min(1).max(1000).describe("USDC to add (2–200 by default; executor_terms)") };

const payUrlOf = (deps: RelayerApiDeps, chainId: number, manager: string, amount: number) =>
  `${deps.publicUrl.replace(/\/$/, "")}/v2/agent/executor/${chainId}/${manager.toLowerCase()}/topup?amount=${amount}`;

const PAY_HOW =
  `Payment is due. An x402 MCP client retries executor_topup with the PaymentPayload in _meta["${MCP_PAYMENT_META_KEY}"]. ` +
  "Any other client pays by plain HTTP x402: POST to payUrl (empty JSON body) and answer its 402 with a PAYMENT-SIGNATURE header " +
  "(an x402 wallet tool does this). USDC on Base or Arbitrum, whatever chain the manager is on.";

async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AgentInputError) return { content: [{ type: "text", text: JSON.stringify({ error: e.message, status: e.status }) }], isError: true };
    throw e;
  }
}

export async function topupPaid(deps: RelayerApiDeps, a: z.infer<z.ZodObject<typeof topupShape>>, meta?: Record<string, unknown>): Promise<ToolResult> {
  const pay = paymentFromMeta(meta);
  if (pay.error) return { content: [{ type: "text", text: JSON.stringify({ error: pay.error }) }], isError: true };
  const path = `/executor/topup/${a.chainId}/${a.manager.toLowerCase()}?amount=${a.amountUsdc}`;
  const r = await request(deps, "POST", path, {}, pay.header ? { "PAYMENT-SIGNATURE": pay.header } : {}, LABEL, 150_000);
  return paidResult(r, { payUrl: payUrlOf(deps, a.chainId, a.manager, a.amountUsdc), payBody: {}, payHow: PAY_HOW });
}

export function registerExecutorTools(server: McpServer, deps: RelayerApiDeps) {
  server.registerTool(
    "executor_terms",
    {
      title: "Cloud executor: terms",
      description:
        "Depilot's cloud executor runs a manager on a strategy as its OPERATOR — automated rebalancing: allocate, recenter, move, claim, reinvest, " +
        "never withdraw — for owners who cannot run the local depilot-operator server (claude.ai chat, a phone, any agent with only " +
        "this URL). Returns the operator address the owner allows, the chains, the price (each sent operation: its gas × 1.5, at " +
        "least a per-chain minimum), top-up limits, the mandate defaults and the conditions (credit is per manager and not refunded). Free.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async () => guarded(async () => fromGet(await request(deps, "GET", "/executor/terms", undefined, {}, LABEL))),
  );

  server.registerTool(
    "executor_prepare",
    {
      title: "Cloud executor: the Mandate to sign",
      description:
        "Builds the EIP-712 Mandate the manager's OWNER signs to let the cloud executor run it: manager, strategy and its sha256, " +
        "operations and USDC a day, expiry. Checks the manager (type from its implementation) and that the strategy fits it. Also says " +
        "whether the executor is already the manager's operator — if not, the owner first sends setOperator(operator, true) " +
        "(prepare_set_operator). Sign `typedData` with eth_signTypedData_v4 within 10 minutes, then executor_subscribe. Free.",
      inputSchema: prepareToolShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => fromGet(await request(deps, "POST", "/executor/prepare", a, {}, LABEL, 60_000))),
  );

  server.registerTool(
    "executor_subscribe",
    {
      title: "Cloud executor: turn it on",
      description:
        "Hands the owner-signed Mandate to the executor. Refused unless the signer is the manager's ownerOf(1), the signature is " +
        "under 10 minutes old and new, the strategy still hashes to what was signed, and the executor is already the manager's operator. " +
        "Returns the status and `telegram`: a t.me link the owner opens to get the executor's notes (acted, held a decision, stopped) — handed out only here. Then executor_topup — without credit the executor only observes. Free.",
      inputSchema: signedShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (a) => guarded(async () => fromGet(await request(deps, "POST", "/executor/subscribe", a, {}, LABEL, 60_000))),
  );

  server.registerTool(
    "executor_topup",
    {
      title: "Cloud executor: add credit (paid, x402)",
      description:
        "Adds prepaid USDC credit to a manager the executor runs; each sent operation is charged from it (gas × 1.5, at least the " +
        "chain's minimum). Without payment the result is an error whose structuredContent is the x402 PaymentRequired: an x402 MCP " +
        "client retries with _meta[\"x402/payment\"]; any other client POSTs to `payUrl` and pays its HTTP 402. Anyone may pay; the " +
        "credit only ever pays for this manager's operations and is not refunded.",
      inputSchema: topupShape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (a, extra) => guarded(() => topupPaid(deps, a, extra._meta as Record<string, unknown> | undefined)),
  );

  server.registerTool(
    "executor_status",
    {
      title: "Cloud executor: a manager's mandate, credit and recent work",
      description:
        "Whether the executor runs this manager (and why not), the mandate, the credit left, today's operations and charges, the " +
        "last ledger entries (top-ups, charges with their transactions) and the engine's recent notes (held decisions, refusals). Free.",
      inputSchema: { chainId: zChain, manager: zAddr },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager }) => guarded(async () => fromGet(await request(deps, "GET", `/executor/status/${chainId}/${manager.toLowerCase()}`, undefined, {}, LABEL))),
  );

  server.registerTool(
    "executor_cancel",
    {
      title: "Cloud executor: stop it",
      description:
        "Without `signature`: returns the EIP-712 Revoke typed data for the owner to sign. With `message` + `signature`: stops " +
        "the executor on this manager. The owner can also stop it without us at any time: setOperator(operator, false). Free.",
      inputSchema: { chainId: zChain, manager: zAddr, message: signedShape.message.optional(), signature: signedShape.signature.optional() },
      // Destructive: it ends a paid service on the manager (task_303), the same as watch_cancel.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ chainId, manager, message, signature }) =>
      guarded(async () =>
        message && signature
          ? fromGet(await request(deps, "POST", "/executor/cancel", { chainId, message, signature }, {}, LABEL, 60_000))
          : fromGet(await request(deps, "POST", "/executor/revoke-data", { chainId, manager }, {}, LABEL)),
      ),
  );
}

// ─────────────────────────── REST ───────────────────────────

export type RestAnswer = { status: number; body: unknown; headers?: Record<string, string> };

const passHeaders = (h: Headers): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const k of ["payment-required", "payment-response"]) {
    const v = h.get(k);
    if (v) out[k.toUpperCase()] = v;
  }
  return out;
};

/**
 * REST twins under /v2/agent/executor, or undefined when the path is not one of them:
 *   GET  /v2/agent/executor/terms
 *   POST /v2/agent/executor/prepare | subscribe | cancel | revoke-data   (JSON body = the tool's arguments)
 *   GET  /v2/agent/executor/<chainId>/<manager>                          executor_status
 *   POST /v2/agent/executor/<chainId>/<manager>/topup?amount=<usdc>      executor_topup by plain HTTP 402
 */
export async function handleExecutorRest(req: IncomingMessage, url: URL, deps: RelayerApiDeps, readJson: () => Promise<unknown>): Promise<RestAnswer | undefined> {
  const p = url.pathname;
  if (!p.startsWith("/v2/agent/executor/")) return undefined;
  const noStore = { "cache-control": "no-store" };
  try {
    if (p === "/v2/agent/executor/terms") {
      const r = await request(deps, "GET", "/executor/terms", undefined, {}, LABEL);
      return { status: r.status, body: r.body, headers: noStore };
    }
    const named = p.match(/^\/v2\/agent\/executor\/(prepare|subscribe|cancel|revoke-data)$/);
    if (named) {
      if (req.method !== "POST") return { status: 405, body: { error: "POST a JSON body" }, headers: { allow: "POST" } };
      const r = await request(deps, "POST", `/executor/${named[1]}`, await readJson(), {}, LABEL, 60_000);
      return { status: r.status, body: r.body, headers: noStore };
    }
    const st = p.match(/^\/v2\/agent\/executor\/(\d+)\/(0x[0-9a-fA-F]{40})$/);
    if (st) {
      const r = await request(deps, "GET", `/executor/status/${st[1]}/${st[2].toLowerCase()}`, undefined, {}, LABEL);
      return { status: r.status, body: r.body, headers: noStore };
    }
    const tp = p.match(/^\/v2\/agent\/executor\/(\d+)\/(0x[0-9a-fA-F]{40})\/topup$/);
    if (tp) {
      if (req.method !== "POST") return { status: 405, body: { error: "POST" }, headers: { allow: "POST" } };
      // No ?amount= (a catalog probe of the bare path, task_302): the relayer asks for the smallest top-up.
      const raw = url.searchParams.get("amount");
      const amount = raw === null ? undefined : Number(raw);
      if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) return { status: 400, body: { error: "amount: USDC, e.g. ?amount=5" } };
      const sig = req.headers["payment-signature"];
      const h = Array.isArray(sig) ? sig[0] : sig;
      const r = await request(deps, "POST", `/executor/topup/${tp[1]}/${tp[2].toLowerCase()}${amount === undefined ? "" : `?amount=${amount}`}`, {}, h ? { "PAYMENT-SIGNATURE": h } : {}, LABEL, 150_000);
      return { status: r.status, body: r.body, headers: { ...passHeaders(r.headers), ...noStore } };
    }
    return { status: 404, body: { error: "not found" } };
  } catch (e) {
    if (e instanceof AgentInputError) return { status: e.status, body: { error: e.message } };
    throw e;
  }
}
