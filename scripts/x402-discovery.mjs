// x402 discovery documents for the paid REST routes of the hosted server (task_302).
//
// Paying agents and x402 catalogs (x402scan / agentcash, Circle Agent Marketplace, paidbybots) find paid
// routes from files at the origin, not from /agents or the MCP tools: x402scan reads /openapi.json
// (`x-payment-info` on each paid operation), older crawlers /.well-known/x402 ({version: 1, resources}),
// and paidbybots asks for /.well-known/x402.json — the same document. A route is listed only if an unpaid
// probe of its URL gets a 402 challenge, so `resources` names only routes that answer one before any other
// check: today that is the executor top-up. create/{quoteId} needs a live 120-second quote first and is
// described in the OpenAPI document only (one-step create: task_304).
//
// Generated at build by gen-agent-dist.mjs, never committed, so the three files cannot drift apart.
// Honesty rules (qa-workspace growth/README.md): what a route does and what it costs — no yield, no TVL.

const ORIGIN = "https://unisafe.envelop.is";
const ADDRESS = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const RELAYER_CHAINS = [8453, 42161, 130];
const PAYMENT_NETWORKS = "USDC on Base (eip155:8453) or Arbitrum (eip155:42161)";
const json = (schema, description) => ({ description, content: { "application/json": { schema } } });
const err = (description) => json({ type: "object", properties: { error: { type: "string" } } }, description);
const paymentRequired = {
  description:
    "x402 v2 payment challenge: the PAYMENT-REQUIRED header (and the JSON body) carry the accepted networks, " +
    "the USDC amount in atomic units and payTo. Retry the same request with a PAYMENT-SIGNATURE header.",
  headers: { "PAYMENT-REQUIRED": { schema: { type: "string" }, description: "base64 x402 PaymentRequired" } },
  content: { "application/json": { schema: { type: "object" } } },
};

export function openapi(version) {
  return {
    openapi: "3.1.0",
    info: {
      title: "unisafe agent API (Envelop)",
      version,
      description:
        "Paid HTTP routes of the hosted unisafe server for Uniswap v4 LP managers (NFT-owned smart wallets) on " +
        "Base, Arbitrum and Unichain. Payments are x402 v2 in USDC (" + PAYMENT_NETWORKS + "), settled through the " +
        "Coinbase CDP facilitator only after the request is accepted. The same actions, and the free read tools, are " +
        "on the MCP server at " + ORIGIN + "/mcp (streamable HTTP, no API key). Docs: " + ORIGIN + "/agents",
      contact: { name: "Envelop", email: "tech@niftsy.io", url: ORIGIN + "/agents" },
    },
    servers: [{ url: ORIGIN }],
    externalDocs: { url: ORIGIN + "/agents", description: "Agent documentation" },
    paths: {
      "/v2/agent/quote": {
        post: {
          operationId: "quoteCreateManager",
          summary: "Quote creating a manager through Envelop's relayer (free)",
          description:
            "Returns a quoteId, the USDC price (gas × markup, at least 0.10 USDC) and payUrl. The quote is valid " +
            "for 120 seconds. Ethereum mainnet is not relayed.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["chainId", "owner"],
                  properties: {
                    chainId: { type: "integer", enum: RELAYER_CHAINS, description: "8453 Base, 42161 Arbitrum, 130 Unichain" },
                    owner: { ...ADDRESS, description: "Receives the manager NFT" },
                    strategy: { type: "string", description: "A Think Tank strategy id (think-tank/<slug>); supplies product and pools" },
                    product: { type: "string", enum: ["stable", "volatile"], description: "Without strategy" },
                    pools: { type: "array", minItems: 1, maxItems: 32, items: { type: "object" }, description: "Without strategy: the pool set, fixed at creation" },
                    name: { type: "string", maxLength: 64 },
                  },
                },
                example: { chainId: 8453, owner: "0x000000000000000000000000000000000000dEaD", strategy: "think-tank/<slug>" },
              },
            },
          },
          responses: {
            200: json({ type: "object", properties: { quoteId: { type: "string" }, payUrl: { type: "string" }, expiresAt: { type: "integer" } } }, "The quote"),
            400: err("Invalid arguments"),
          },
        },
      },
      "/v2/agent/create/{quoteId}": {
        post: {
          operationId: "createManager",
          summary: "Create a unisafe Uniswap v4 LP manager, paid by x402",
          description:
            "Envelop's relayer sends the creation transaction and pays its gas; the manager NFT goes to the quoted " +
            "owner. Price = the quote's (dynamic). Needs a quote from /v2/agent/quote no older than 120 seconds; an " +
            "unknown quote answers 404. Poll /v2/agent/op/{quoteId} for the manager's address.",
          "x-payment-info": { protocols: ["x402"], price: { mode: "dynamic", currency: "USD", min: "0.10", max: "5.00" } },
          parameters: [{ name: "quoteId", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            200: json({ type: "object" }, "Paid and accepted; the operation and its status"),
            402: paymentRequired,
            404: err("No such quote (expired or never issued)"),
          },
        },
      },
      "/v2/agent/op/{quoteId}": {
        get: {
          operationId: "getOperation",
          summary: "Status of a paid creation (free)",
          security: [],
          parameters: [{ name: "quoteId", in: "path", required: true, schema: { type: "string" } }],
          responses: { 200: json({ type: "object" }, "Status, transaction hash and, once mined, the manager address"), 404: err("No such quote") },
        },
      },
      "/v2/agent/executor/{chainId}/{manager}/topup": {
        post: {
          operationId: "executorTopup",
          summary: "Prepay the unisafe cloud executor for one manager, by x402",
          description:
            "Adds USDC credit that the cloud executor spends on the gas of the operations it runs for this manager " +
            "(recenter, claim, reinvest — as the owner's signed mandate allows; it can never withdraw). Price = amount. " +
            "The mandate (executor_prepare → executor_subscribe over MCP, signed by the manager's owner) is checked " +
            "when the payment is presented: without an active mandate the paid request answers 404 and nothing is settled.",
          "x-payment-info": { protocols: ["x402"], price: { mode: "dynamic", currency: "USD", min: "2.00", max: "200.00" } },
          parameters: [
            { name: "chainId", in: "path", required: true, schema: { type: "integer", enum: RELAYER_CHAINS } },
            { name: "manager", in: "path", required: true, schema: ADDRESS },
            { name: "amount", in: "query", required: false, schema: { type: "number", minimum: 2, maximum: 200, default: 2 }, description: "USDC" },
          ],
          responses: {
            200: json({ type: "object" }, "Credited; the executor status with the new balance"),
            400: err("amount out of range"),
            402: paymentRequired,
            404: err("No active mandate for this manager (only with a payment presented)"),
          },
        },
      },
      "/v2/agent/executor/{chainId}/{manager}": {
        get: {
          operationId: "executorStatus",
          summary: "Cloud executor status and credit for a manager (free)",
          security: [],
          parameters: [
            { name: "chainId", in: "path", required: true, schema: { type: "integer", enum: RELAYER_CHAINS } },
            { name: "manager", in: "path", required: true, schema: ADDRESS },
          ],
          responses: { 200: json({ type: "object" }, "Mandate, credit and today's spend") },
        },
      },
      "/v2/relayer": {
        get: {
          operationId: "relayerStatus",
          summary: "Relayer address, gas balance and capacity per chain (free)",
          security: [],
          responses: { 200: json({ type: "object" }, "Public snapshot, cached 120 s") },
        },
      },
    },
  };
}

/** The legacy fan-out document: full URLs that answer an unpaid probe with 402. */
export function wellKnownX402() {
  return {
    version: 1,
    resources: [`${ORIGIN}/v2/agent/executor/8453/0x0000000000000000000000000000000000000000/topup?amount=2`],
    instructions:
      "Paid routes are described in " + ORIGIN + "/openapi.json (x402 v2, " + PAYMENT_NETWORKS + "). " +
      "The executor top-up answers 402 for any manager; the payment is refused before settlement unless the " +
      "manager's owner has signed a mandate (MCP executor_subscribe). Creating a manager is quote-then-pay: " +
      "POST /v2/agent/quote, then POST the returned payUrl. All tools, free reads included: " + ORIGIN + "/mcp. Docs: " + ORIGIN + "/agents",
  };
}

export function checkDiscovery(spec, doc) {
  const problems = [];
  const paid = Object.entries(spec.paths).flatMap(([p, ops]) => Object.entries(ops).filter(([, o]) => o["x-payment-info"]).map(([m, o]) => ({ p, m, o })));
  for (const { p, o } of paid) {
    const pr = o["x-payment-info"].price;
    if (!o.responses?.[402]) problems.push(`${p}: a paid operation without a 402 response`);
    if (pr.mode === "dynamic" && !(Number(pr.min) > 0 && Number(pr.max) >= Number(pr.min))) problems.push(`${p}: dynamic price needs min ≤ max`);
  }
  for (const url of doc.resources) {
    const path = new URL(url).pathname;
    const hit = paid.find(({ p }) => new RegExp(`^${p.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(path));
    if (!hit) problems.push(`/.well-known/x402: ${url} is not a paid operation of openapi.json`);
  }
  const text = JSON.stringify([spec, doc]);
  for (const w of [/\baudited\b/i, /\bTVL\b/, /\bAPY\b/]) if (w.test(text)) problems.push(`discovery text says ${w}`);
  return problems;
}
