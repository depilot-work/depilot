import type { IncomingMessage } from "node:http";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AgentInputError } from "./errors.js";
import { createManagerShape } from "./prepare.js";
import { SAMPLE_QUOTE_ID } from "../relayer/sample.js";
import { fromGet, isObj, MCP_PAYMENT_META_KEY, paidResult, paymentFromMeta, request, type Raw, type ToolResult } from "./watch.js";

/**
 * Creating a manager for USDC (task_249, stage 2): the relayer pays the gas, the agent pays the relayer.
 *
 * This process still holds no key. The relayer is a separate container (`lp_relayer_prod`, insight/relayer.ts)
 * on an internal network; these tools and REST routes are a thin proxy to its API, as watch_* are to the
 * Watcher's. The quote is free and fixes everything about the creation; `create_manager(quoteId)` takes
 * only the quote and the payment:
 *
 *   - x402 MCP transport v2: the PaymentPayload in the tools/call `_meta["x402/payment"]` → the relayer as
 *     PAYMENT-SIGNATURE; the settle receipt comes back in `_meta["x402/payment-response"]`;
 *   - any other client (Claude, Cursor send no `_meta` payment): `payUrl` — POST /v2/agent/create/<quoteId>
 *     with a plain HTTP 402, which an x402 wallet tool pays.
 *
 * `GET /v2/relayer` is the public snapshot — the relayer's address and what it holds per chain — that the
 * site footer reads (task_250); its shape is a contract with that page.
 */

export type RelayerApiDeps = {
  /** e.g. http://lp_relayer_prod:8790 */
  baseUrl: string;
  /** The public host, for payUrl. */
  publicUrl: string;
  fetchFn?: typeof fetch;
};

const LABEL = "The relayer";
const zQuoteId = z.string().regex(/^q_[0-9a-f]{24}$/).describe("quoteId from quote_create_manager");
/** create_manager's input carries the sample quote as its example (task_333): a checker calling it gets the real 402. */
const zPaidQuoteId = zQuoteId.meta({ examples: [SAMPLE_QUOTE_ID] });

export const quoteToolShape = {
  chainId: z.number().int().positive().describe("Where the manager is created: 8453 Base, 42161 Arbitrum, 130 Unichain (Ethereum mainnet: prepare_create_manager, your own gas)"),
  owner: createManagerShape.owner,
  strategy: createManagerShape.strategy,
  product: createManagerShape.product,
  pools: createManagerShape.pools,
  name: createManagerShape.name,
};

const payUrlOf = (deps: RelayerApiDeps, quoteId: string) => `${deps.publicUrl.replace(/\/$/, "")}/v2/agent/create/${quoteId}`;

const PAY_HOW =
  `Payment is due. An x402 MCP client retries create_manager with the PaymentPayload in _meta["${MCP_PAYMENT_META_KEY}"]. ` +
  "Any other client pays by plain HTTP x402: POST to payUrl (empty JSON body), answer its 402 with a PAYMENT-SIGNATURE header " +
  "(an x402 wallet tool does this). USDC on Base or Arbitrum, whatever chain the manager is on. Then get_operation(quoteId).";

function answer(r: Raw): ToolResult {
  return fromGet(r);
}

export async function quoteCreate(deps: RelayerApiDeps, args: z.infer<z.ZodObject<typeof quoteToolShape>>): Promise<Raw & { json: unknown }> {
  const r = await request(deps, "POST", "/quote", args, {}, LABEL, 60_000);
  let json = r.body;
  if (r.status === 200 && isObj(r.body) && typeof r.body.quoteId === "string") {
    const payUrl = payUrlOf(deps, r.body.quoteId);
    json = {
      ...r.body,
      payUrl,
      next: [
        `create_manager({quoteId: "${r.body.quoteId}"}) — paid; before expiresAt.`,
        `Without x402 in your MCP client: POST ${payUrl} and pay its HTTP 402 with an x402 wallet.`,
        "get_operation(quoteId) for the result: the manager's address once mined.",
      ],
    };
  }
  return { ...r, body: json, json };
}

export async function createPaid(deps: RelayerApiDeps, quoteId: string, meta?: Record<string, unknown>): Promise<ToolResult> {
  const pay = paymentFromMeta(meta);
  if (pay.error) return { content: [{ type: "text", text: JSON.stringify({ error: pay.error }) }], isError: true };
  const r = await request(deps, "POST", `/create/${quoteId}`, {}, pay.header ? { "PAYMENT-SIGNATURE": pay.header } : {}, LABEL, 150_000);
  return paidResult(r, { payUrl: payUrlOf(deps, quoteId), payBody: {}, payHow: PAY_HOW });
}

// ─────────────────────────── the public snapshot (task_250's footer) ───────────────────────────

export type PublicChain = {
  chainId: number;
  name: string;
  balanceWei: string;
  balance: string;
  symbol: string;
  costWei: string;
  costUsd: number;
  capacity: number;
  status: "ok" | "low" | "empty" | "paused" | "unavailable";
};
export type PublicRelayer = { address: string; updatedAt: number; chains: PublicChain[] };

const STATUSES = new Set(["ok", "low", "empty", "paused", "unavailable"]);

/** The relayer's /status reduced to exactly the published fields — nothing internal (pause reasons) leaks. */
export function publicSnapshot(s: unknown): PublicRelayer | undefined {
  if (!isObj(s) || typeof s.address !== "string" || typeof s.updatedAt !== "number" || !Array.isArray(s.chains)) return undefined;
  return {
    address: s.address,
    updatedAt: s.updatedAt,
    chains: s.chains.filter(isObj).map((c) => ({
      chainId: Number(c.chainId),
      name: String(c.name),
      balanceWei: String(c.balanceWei),
      balance: String(c.balance),
      symbol: String(c.symbol ?? "ETH"),
      costWei: String(c.costWei),
      costUsd: Number(c.costUsd) || 0,
      capacity: Number(c.capacity) || 0,
      status: (STATUSES.has(String(c.status)) ? c.status : "unavailable") as PublicChain["status"],
    })),
  };
}

export async function relayerStatus(deps: RelayerApiDeps): Promise<{ status: number; body: PublicRelayer | { error: string } }> {
  let r: Raw;
  try {
    r = await request(deps, "GET", "/status", undefined, {}, LABEL, 15_000);
  } catch (e) {
    return { status: 503, body: { error: e instanceof AgentInputError ? e.message : "the relayer is unavailable" } };
  }
  const s = r.status === 200 ? publicSnapshot(r.body) : undefined;
  return s ? { status: 200, body: s } : { status: 503, body: { error: "the relayer is unavailable" } };
}

// ─────────────────────────── MCP ───────────────────────────

async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AgentInputError) return { content: [{ type: "text", text: JSON.stringify({ error: e.message, status: e.status }) }], isError: true };
    throw e;
  }
}

export function registerRelayerTools(server: McpServer, deps: RelayerApiDeps) {
  server.registerTool(
    "quote_create_manager",
    {
      title: "Quote: create a manager, gas paid by the Depilot relayer",
      description:
        "Step 1 of having a manager created WITHOUT gas of your own on Base, Arbitrum or Unichain: the Depilot relayer sends " +
        "LPManagerFactory.createManagerNondeterministic and the manager NFT goes to `owner` (explicit — never assumed to be the payer). " +
        "Either `strategy` (a Think Tank id) or `product` + `pools`. Returns quoteId, the price in USDC (gas × 1.2 × fee + L1 fee, " +
        "× 1.5, at least $0.10 — usually exactly $0.10), the networks to pay on (USDC on Base or Arbitrum), expiresAt (≈2 minutes), " +
        "the relayer's address, balance and how many creations it has gas for on that chain, and payUrl. Refused, with nothing to pay, " +
        "when the creation would revert or the relayer is out of gas. Next: create_manager(quoteId). Free.",
      inputSchema: quoteToolShape,
      // Not read-only: a quote is recorded at the relayer (one quote = one manager).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (a) =>
      guarded(async () => {
        const r = await quoteCreate(deps, a);
        return answer(r);
      }),
  );

  server.registerTool(
    "create_manager",
    {
      title: "Create a manager (paid, x402)",
      description:
        "Step 2: pay the quote and have the relayer create the manager. Costs the quoted USDC (usually $0.10, never above what " +
        "quote_create_manager said without asking again). Without payment the result is an error whose structuredContent is the x402 " +
        "PaymentRequired: an x402 MCP client retries with the payment in _meta[\"x402/payment\"]; any other client POSTs to `payUrl` and " +
        "pays its HTTP 402 with an x402 wallet. If gas rose since the quote a new PaymentRequired comes back and nothing is charged. " +
        "One quote creates one manager; calling again returns the operation. Returns the operation: status (sent/done/failed), the " +
        "manager address (from the factory's EnvelopV2Deployment event) once mined, the transaction.",
      inputSchema: { quoteId: zPaidQuoteId },
      // Destructive: it spends the payer's USDC (an x402 signature is still needed to pay).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ quoteId }, extra) => guarded(() => createPaid(deps, quoteId, extra._meta as Record<string, unknown> | undefined)),
  );

  server.registerTool(
    "get_operation",
    {
      title: "A relayed creation's status",
      description:
        "The state of quoteId: quoted / expired before payment; paid, sent, done (with `manager`, its app link and the " +
        "transaction) or failed (with the reason — a creation that fails after payment is refunded by hand). Free.",
      inputSchema: { quoteId: zQuoteId },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ quoteId }) => guarded(async () => answer(await request(deps, "GET", `/op/${quoteId}`, undefined, {}, LABEL))),
  );

  server.registerTool(
    "relayer_status",
    {
      title: "The relayer: address, balance, capacity",
      description:
        "the Depilot relayer address and, per chain (Base, Arbitrum, Unichain): its ETH balance, the typical cost of one creation " +
        "in wei and USD, how many creations it has gas for (`capacity`) and `status` — ok, low (< 5), empty, paused or unavailable. " +
        "Anyone may top the relayer up; it is the same snapshot the site footer shows. Free.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async () =>
      guarded(async () => {
        const r = await relayerStatus(deps);
        return r.status === 200 ? { content: [{ type: "text", text: JSON.stringify(r.body, null, 2) }] } : { content: [{ type: "text", text: JSON.stringify(r.body) }], isError: true };
      }),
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
 * REST twins, or undefined when the path is not one of them:
 *   POST /v2/agent/quote               quote_create_manager (JSON body = its arguments)
 *   POST /v2/agent/create/<quoteId>    create_manager by plain HTTP 402 (PAYMENT-SIGNATURE header)
 *   GET  /v2/agent/op/<quoteId>        get_operation
 *   GET  /v2/relayer                   the public snapshot (cached by Cloudflare for 120 s)
 */
export async function handleRelayerRest(req: IncomingMessage, url: URL, deps: RelayerApiDeps, readJson: () => Promise<unknown>): Promise<RestAnswer | undefined> {
  try {
    if (url.pathname === "/v2/relayer") {
      if (req.method !== "GET" && req.method !== "HEAD") return { status: 405, body: { error: "GET" }, headers: { allow: "GET" } };
      const r = await relayerStatus(deps);
      return { status: r.status, body: r.body, headers: r.status === 200 ? { "cache-control": "public, s-maxage=120" } : { "cache-control": "no-store" } };
    }
    if (url.pathname === "/v2/agent/quote") {
      if (req.method !== "POST") return { status: 405, body: { error: "POST a JSON body with quote_create_manager's arguments" }, headers: { allow: "POST" } };
      const a = z.object(quoteToolShape).safeParse(await readJson());
      if (!a.success) return { status: 400, body: { error: z.prettifyError(a.error) } };
      const r = await quoteCreate(deps, a.data);
      return { status: r.status, body: r.json, headers: { "cache-control": "no-store" } };
    }
    const create = url.pathname.match(/^\/v2\/agent\/create\/([^/]+)$/);
    if (create) {
      if (req.method !== "POST") return { status: 405, body: { error: "POST" }, headers: { allow: "POST" } };
      if (!zQuoteId.safeParse(create[1]).success) return { status: 404, body: { error: "no such quote" } };
      const sig = req.headers["payment-signature"];
      const h = Array.isArray(sig) ? sig[0] : sig;
      const r = await request(deps, "POST", `/create/${create[1]}`, {}, h ? { "PAYMENT-SIGNATURE": h } : {}, LABEL, 150_000);
      return { status: r.status, body: r.body, headers: { ...passHeaders(r.headers), "cache-control": "no-store" } };
    }
    const op = url.pathname.match(/^\/v2\/agent\/op\/([^/]+)$/);
    if (op) {
      if (!zQuoteId.safeParse(op[1]).success) return { status: 404, body: { error: "no such quote" } };
      const r = await request(deps, "GET", `/op/${op[1]}`, undefined, {}, LABEL);
      return { status: r.status, body: r.body, headers: { "cache-control": "no-store" } };
    }
    return undefined;
  } catch (e) {
    if (e instanceof AgentInputError) return { status: e.status, body: { error: e.message } };
    throw e;
  }
}
