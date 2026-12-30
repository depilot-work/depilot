import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Address, Hex } from "viem";
import { isAddress, loadConfig, makeClients, maxLagBlocks } from "./config.js";
import { headBlock, lagVerdict } from "./lag.js";
import { openIndexDb } from "./indexDb.js";
import { makeReads, historyToJson, operatorsToJson } from "./service/reads.js";
import { makeLens } from "./service/lens.js";
import { rankPools, suggestMove, type ContractClient } from "./service/strategy.js";
import { makePrices, type GasClient } from "./service/prices.js";
import { makeTopPools, TOP_POOLS_MAX_LIMIT } from "./service/topPools.js";
import { listOwnedManagers } from "./service/owners.js";
import { indexedToBlock } from "./sources/graphHistory.js";
import { NoSourceAnswered } from "./sources/types.js";
import { LEGACY_SCHEME, SCHEME, SKILL_FILES, SKILL_TITLES, instructions, legacySkillFile, readSkillFile, skillDir } from "./skill.js";
import { makeUsage } from "./usage.js";
import { handleAgentRest, registerAgentTools, type AgentDeps } from "./agent/tools.js";
import { AgentInputError } from "./agent/errors.js";
import type { SimClient } from "./agent/prepare.js";
import { handleRelayerRest, registerRelayerTools, type RelayerApiDeps } from "./agent/relayer.js";
import { handleExecutorRest, registerExecutorTools } from "./agent/executor.js";
import { forDirectory } from "./agent/directory.js";
import { makeLedger, LedgerUnavailable, LedgerRpcUnavailable } from "./ledger/service.js";
import { redactUrls } from "../mcp/json.js";
import { ledgerToJson } from "./ledger/answer.js";

/**
 * One process, two surfaces over the same reads: MCP over HTTP for an agent, plain REST for the
 * frontend. They are the same functions — a difference between what an agent can ask and what the app
 * can ask would be a bug waiting to be found by whichever one is used less.
 *
 * There is no signer here and no key. The service answers questions and makes suggestions; a
 * suggestion is numbers, and turning an operator's numbers into a transaction happens in the local MCP
 * server, which re-derives every parameter and checks it against chain state before anything is signed.
 * Since task_249 it also hands a manager's OWNER unsigned transactions (prepare_*) and EIP-712 typed data
 * (watch_prepare) — built by the app's own encoders and simulated, signed by the owner's wallet or not at
 * all. That boundary is the point, so it is worth being blunt: nothing in this process can spend
 * anything, however wrong it gets. The relayer that creates managers for USDC (task_249, stage 2) is a
 * separate container with its own key; this process passes it a quoteId and a payment, nothing else.
 */

const config = loadConfig();
const index = config.index ? openIndexDb(config.index.dsn, { caFile: config.index.caFile }) : undefined;
const clients = makeClients();
const reads = makeReads({ config, db: index, clients });
const lens = makeLens(clients as unknown as Map<number, ContractClient>);
// Market-wide pool ranking for an agent without a manager (task_307); one cache per process.
const topPools = makeTopPools();
const prices = makePrices({ clientFor: (chainId) => clients.get(chainId) as unknown as GasClient | undefined });
// Call counts for the hosted server (task_171): on the shared volume when there is one, so a deploy does
// not reset the week the duty report compares against.
// The agent entry point (task_249): Think Tank strategies, the Watcher (a proxy to the lp-monitor process
// over the docker network) and unsigned owner transactions. Still no key here.
const publicBase = (process.env.INSIGHT_PUBLIC_URL?.trim() || "https://depilot.work").replace(/\/$/, "");
const agent: AgentDeps = {
  prepare: {
    clientFor: (chainId) => clients.get(chainId) as unknown as SimClient | undefined,
    strategies: { publicBase },
  },
  strategies: { publicBase },
  watch: { baseUrl: process.env.WATCH_API_URL?.trim() || "http://lp_monitor_prod:8788", publicUrl: publicBase },
};
// The relayer (task_249, stage 2): a separate container with its own key; this process only proxies to it.
const relayerApi: RelayerApiDeps = { baseUrl: process.env.RELAYER_URL?.trim() || "http://lp_relayer_prod:8790", publicUrl: publicBase };
// Every manager's liquidity changes and deposits, scanned once per chain in the background (task_289).
const ledger = makeLedger({
  clients: clients as unknown as Map<number, unknown>,
  dir: process.env.INSIGHT_LEDGER_DIR?.trim() || "/data/ledger",
  log: (s) => console.log(s),
});
if (process.env.INSIGHT_LEDGER !== "false") ledger.start();
const usage = makeUsage({ file: process.env.INSIGHT_USAGE_FILE?.trim() || "/data/insight-usage.json" });
setInterval(() => usage.flush(), 60_000).unref();
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    usage.flush();
    process.exit(0);
  });
}

// ─────────────────────────── MCP ───────────────────────────

const zChainId = z.number().int().positive().describe("EVM chain id, e.g. 42161 for Arbitrum One");
const zManager = z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Manager NFT contract address");
const zOwner = z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Wallet address that owns the managers (an EOA or a smart account)");
const zSalt = z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe("Position key");

// Keep equal to insight/package.json and server.json (the registry job checks those two, not this).
const VERSION = "0.11.0";

function buildMcpServer(directory = false) {
  const server = new McpServer(
    { name: "depilot", version: VERSION },
    { instructions: instructions(VERSION, { directory }) },
  );
  // /mcp/directory: the read-only listing for the Anthropic and OpenAI directories (task_284). The filter
  // goes on before the first tool, so the excluded ones are never registered.
  if (directory) forDirectory(server);

  // The skill, as resources — the same files the local server serves, under this server's scheme. For a
  // client that can only reach remote servers this is the only copy of the manual there is. See skill.ts.
  // Not on /mcp/directory: the skill is the full product's manual — operator actions, prepare_*, paid
  // services — and the directory listing reads data only (task_285).
  if (skillDir && !directory) {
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
    // The same files under the pre-rebrand scheme, readable but not listed (task_322).
    server.registerResource(
      "skill-legacy",
      new ResourceTemplate(`${LEGACY_SCHEME}{+path}`, { list: undefined }),
      { title: "depilot skill under its old envelop-lp-insight:// address", mimeType: "text/markdown" },
      async (uri) => {
        const rel = legacySkillFile(uri.href, LEGACY_SCHEME);
        if (!rel) throw new Error(`no skill file at ${uri.href}`);
        return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: readSkillFile(rel) }] };
      },
    );
  }

  server.registerTool(
    "get_position_history",
    {
      title: "Position history",
      description:
        "Every position of a manager, or one position by salt: when it opened, its pool, the fees " +
        "collected since it opened (current uncollected fees are not included: add them for the total) and its events. Answered from the index, falling back to the Depilot history API and then " +
        "to a log scan; the answer says which one served it and how current that source is.",
      inputSchema: { chainId: zChainId, manager: zManager, salt: zSalt.optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager, salt }) => {
      const a = await reads.positionHistory({ chainId, manager: manager as Address, salt: salt as Hex | undefined });
      return json(historyToJson(a));
    },
  );

  server.registerTool(
    "list_managers",
    {
      title: "Managers a wallet owns",
      description:
        "Every Depilot Uniswap v4 LP manager (Stable for stablecoin pairs, Volatile for any other pair) the wallet currently owns, on every chain the Envelop " +
        "oracle indexes, with the app link for each — the way in when you know the owner and not the " +
        "managers. Other Envelop wNFTs the wallet holds are left out. An empty list means it owns none; when " +
        "the oracle cannot answer this is an error, not an empty list.",
      inputSchema: { owner: zOwner },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ owner }) => json(await listOwnedManagers(owner as Address)),
  );

  server.registerTool(
    "list_operators",
    {
      title: "Operators of a manager",
      description:
        "Addresses currently authorised to rebalance a manager's positions. They can never withdraw — " +
        "that is enforced by the contract. On the scan path the answer may be `partial`, which means a " +
        "revoked operator could still be listed; from the index it never is.",
      inputSchema: { chainId: zChainId, manager: zManager },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager }) => {
      const a = await reads.operators({ chainId, manager: manager as Address });
      return json(operatorsToJson(a));
    },
  );

  server.registerTool(
    "rank_pools",
    {
      title: "Rank a manager's pools by what they are paying",
      description:
        "Fee APR of Uniswap v4 pools over the last 24 hours, for each pool this manager is configured with, best first — " +
        "the Uniswap gateway's figure, or the subgraph's last complete day for a pool the gateway does " +
        "not list (`aprSource`). " +
        "Only the manager's own pools are candidates: a move can target a pool only if the owner fixed " +
        "it into the set when the manager was created. Pools that could not be scored are listed " +
        "separately with the reason — a pool missing from the ranking is not a bad pool. `gatewayStale` / " +
        "`gatewayDataAt` say when the gateway's figures are older than they should be.",
      inputSchema: { chainId: zChainId, manager: zManager },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager }) => json(await rankPools(chainId, manager as Address, { lens })),
  );

  server.registerTool(
    "top_pools",
    {
      title: "Top Uniswap v4 pools of a chain by fee APR — no manager needed",
      description:
        "The best-paying hookless Uniswap v4 pools of a chain right now, by fee APR over the last 24 hours — no manager " +
        "needed. `kind` stable = stablecoin/stablecoin pools; volatile = every other pair. `pair` (two symbols or token " +
        "addresses, either order) narrows to one pair. Each pool comes with its poolId, PoolKey, symbols, TVL (liquidity " +
        "in USD), APR and `source`; pools under `minTvlUsd` or without an APR are not ranked. `dataAt` is when the data " +
        "was read and `stale: true` marks a cached copy served because a refresh failed. An empty list comes with " +
        "`reason`. APR is past fees annualised, not a forecast or a position's return. To earn it: list_strategies, then " +
        "quote_create_manager or prepare_create_manager.",
      inputSchema: {
        chainId: z
          .union([z.literal(1), z.literal(130), z.literal(8453), z.literal(42161)])
          .describe("1 Ethereum, 130 Unichain, 8453 Base, 42161 Arbitrum One"),
        kind: z.enum(["stable", "volatile"]).describe("stable = stablecoin/stablecoin pools; volatile = all other pairs"),
        pair: z
          .tuple([z.string().min(1).max(64), z.string().min(1).max(64)])
          .optional()
          .describe("Two token symbols or addresses, in any order, e.g. [\"USDC\", \"USDT\"]"),
        limit: z.number().int().min(1).max(TOP_POOLS_MAX_LIMIT).optional().describe("How many pools, default 10, at most 50"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, kind, pair, limit }) => json(await topPools({ chainId, kind, pair, limit })),
  );

  server.registerTool(
    "suggest_move",
    {
      title: "Suggest moving a position to a better-paying pool",
      description:
        "Compares the position's current pool against the rest of the manager's set and, when the gap " +
        "is worth it, returns the numbers for a move: destination pool, ticks, and how much liquidity. " +
        "A pool sharing no currency with the position is suggested only when the manager (v2.2) can " +
        "bridge to it through another of its own pools; the answer then names that bridge. " +
        "It returns NUMBERS, never calldata — pass them to the local depilot-operator server's " +
        "propose_move, which re-derives each one against chain state and puts it through the policy and " +
        "the price-oracle guard before anything is signed. The full ranking and the caveats come back " +
        "with every answer so the suggestion can be disagreed with.",
      inputSchema: {
        chainId: zChainId,
        manager: zManager,
        salt: zSalt,
        minGainPct: z
          .number()
          .min(0)
          .optional()
          .describe("Minimum APR advantage, in percentage points, before moving is suggested. Default 1."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager, salt, minGainPct }) =>
      json(await suggestMove(chainId, manager as Address, salt as Hex, { lens, minGainPct })),
  );

  server.registerTool(
    "get_prices",
    {
      title: "USD prices and gas cost",
      description:
        "What things are worth on a chain: token USD prices (the Uniswap gateway's map; the native token, " +
        "address zero, priced as the chain's WETH), the gas price, and the typical USD cost of each operator " +
        "operation at it (recenter, move, allocate, reinvest, claim). For weighing whether an operation " +
        "pays before simulating it — a simulation's own gas estimate is better once there is one. " +
        "`tokens` narrows the map and lists the ones it cannot price; `derived` names known stablecoins the " +
        "gateway left unpriced, priced from a stablecoin they are pooled with; `stale` marks a copy served " +
        "while a refresh fails; `gatewayStale: true` means the gateway's last answer (`gatewayDataAt`) is over 3 hours " +
        "old, so the prices are that old answer's, not current.",
      inputSchema: {
        chainId: zChainId,
        tokens: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).max(50).optional().describe("Token addresses to price; all known when omitted"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, tokens }) => json(await prices(chainId, tokens)),
  );

  server.registerTool(
    "get_manager_ledger",
    {
      title: "Impermanent loss by segment, and the manager against holding",
      description:
        "The right baseline for impermanent loss. For each position: its segments — the stretches between " +
        "changes of its range — each with what went in (`in0/in1`), its current basis (`basis0/basis1`), and every " +
        "exit (`out0/out1` against the share of the basis it took, at the pool price `sqrtPriceX96` of that moment). " +
        "IL of the open segment = the position's amounts now against its `basis` at today's prices; IL of an exit = " +
        "(out0 − basis0)·P + (out1 − basis1) in token1 at that exit's price. Do NOT measure a position against its " +
        "opening deposit after a recenter, move or reinvest: what left the range went back to the manager's idle " +
        "balance, and that comparison shows a loss that did not happen. For the whole manager: `flows` = deposited " +
        "and withdrawn per currency (zero address = native); compare everything the manager holds now (positions, " +
        "uncollected fees, idle) with the net deposits at today's prices. For the result in dollars against what " +
        "was put in: each `flowList` entry carries `priceUsd` (per whole token at its block — Chainlink, a stablecoin's " +
        "$1, or through a pool; `priceSource`) and `valueUsd`; `flowsUsd` = deposited and withdrawn in USD at the time " +
        "of each, present only when every flow is priced, else `unpriced` lists the currencies without a price " +
        "(`noPrice`: of those, the ones no source has — the rest are still being priced). " +
        "Result = holdings now − (flowsUsd.deposited − flowsUsd.withdrawn); of it, the market = net deposits at " +
        "today's prices − the same, and the rest is the manager against holding. `status` complete = checked against the " +
        "contract; incomplete = some positions do not add up and their segments are withheld; scanning = the " +
        "ledger has not reached this manager yet. Amounts are base-unit strings.",
      inputSchema: { chainId: zChainId, manager: zManager },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ chainId, manager }) => {
      try {
        return json(ledgerToJson(await ledger.answer(chainId, manager as Address)));
      } catch (e) {
        // The SDK turns a throw into tool-error text: never let an RPC URL (and its key) through (task_291).
        throw new Error(redactUrls(e instanceof Error ? e.message : String(e)));
      }
    },
  );

  registerAgentTools(server, agent);
  registerRelayerTools(server, relayerApi);
  registerExecutorTools(server, relayerApi);

  return server;
}

function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

// ─────────────────────────── HTTP ───────────────────────────

async function handleMcp(req: IncomingMessage, res: ServerResponse, directory = false) {
  // Stateless: a fresh server and transport per request, no session id. Several replicas behind one
  // name is then just load balancing rather than a sticky-session problem, and this service has no
  // per-client state worth keeping anyway — every read is a pure function of its arguments.
  //
  // A POST is read here rather than by the transport, so the usage counter can see the JSON-RPC method
  // (task_171); the transport takes the parsed body as its documented third argument. Bounded at 1 MB —
  // no legitimate request to this server is a fraction of that.
  // Stateless means there is never anything to push on a standalone stream, so GET (and DELETE, which
  // ends a session we never hand out) is a 405 — the answer the spec gives such a server. The SDK's
  // default for GET was a keep-alive stream that never ends, and cursor.com's "Add MCP server" check
  // waited on it until its own gateway gave up with "HTTP 502" (task_180). A browser opening the URL
  // gets the page that explains it instead of a JSON-RPC error.
  if (req.method === "GET" || req.method === "DELETE") {
    if (req.method === "GET" && /text\/html/.test(req.headers.accept ?? "")) {
      res.writeHead(302, { location: "/agents" });
      return void res.end();
    }
    res.setHeader("allow", "POST");
    const message = "Method not allowed: this server is stateless, use POST";
    return send(res, 405, { jsonrpc: "2.0", id: null, error: { code: -32000, message } });
  }
  let body: unknown;
  if (req.method === "POST") {
    const raw = await readBody(req, 1 << 20);
    if (raw === undefined) {
      // Answer first, then drop the socket: destroying the request before replying left the client with
      // a bare reset instead of a 413 it could read.
      res.setHeader("connection", "close");
      res.on("finish", () => req.destroy());
      return send(res, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "request too large" } });
    }
    try {
      body = JSON.parse(raw);
    } catch {
      return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    usage.record(body);
    logInitialize(req, body);
  }
  // Plain JSON replies rather than a one-event SSE stream: every client must accept both, and the
  // stricter validators handle JSON first time.
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => void transport.close());
  const server = buildMcpServer(directory);
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

/**
 * One line per `initialize`: which client. The usage counter says how many; this says who, so "users cannot
 * connect" can be read off the log instead of the CDN's analytics (task_180). No IP address (task_285): the
 * privacy page promises none, and the client name, protocol and user agent are what the diagnosis needs.
 */
function logInitialize(req: IncomingMessage, body: unknown) {
  for (const m of Array.isArray(body) ? body : [body]) {
    if ((m as { method?: unknown } | null)?.method !== "initialize") continue;
    const p = (m as { params?: { clientInfo?: { name?: unknown; version?: unknown }; protocolVersion?: unknown } })
      .params;
    const clip = (v: unknown) => String(v ?? "-").replace(/[^\x20-\x7e]/g, "?").slice(0, 80);
    console.log(
      `mcp initialize client=${clip(p?.clientInfo?.name)}@${clip(p?.clientInfo?.version)} ` +
        `proto=${clip(p?.protocolVersion)} ua=${clip(req.headers["user-agent"])}`,
    );
  }
}

/** The request body as text, or undefined once it passes `limit` bytes. */
function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        req.pause();
        resolve(undefined);
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleRest(req: IncomingMessage, url: URL, res: ServerResponse) {
  // Strategies and prepare_* (task_249) — the same functions as the MCP tools.
  const a = await handleAgentRest(req, url, agent, async () => {
    const raw = await readBody(req, 64 * 1024);
    if (raw === undefined) throw new AgentInputError("request too large", 413);
    try {
      return JSON.parse(raw || "{}");
    } catch {
      throw new AgentInputError("body: not JSON");
    }
  });
  if (a) {
    if (a.headers) for (const [k, v] of Object.entries(a.headers)) res.setHeader(k, v);
    return send(res, a.status, a.body);
  }
  // The cloud executor (task_273): a proxy to the relayer's /executor/*.
  const ex = await handleExecutorRest(req, url, relayerApi, async () => {
    const raw = await readBody(req, 64 * 1024);
    if (raw === undefined) throw new AgentInputError("request too large", 413);
    try {
      return JSON.parse(raw || "{}");
    } catch {
      throw new AgentInputError("body: not JSON");
    }
  });
  if (ex) {
    if (ex.headers) for (const [k, v] of Object.entries(ex.headers)) res.setHeader(k, v);
    return send(res, ex.status, ex.body);
  }
  // Creating a manager through the relayer, and its public snapshot (task_249, stage 2).
  const rel = await handleRelayerRest(req, url, relayerApi, async () => {
    const raw = await readBody(req, 64 * 1024);
    if (raw === undefined) throw new AgentInputError("request too large", 413);
    try {
      return JSON.parse(raw || "{}");
    } catch {
      throw new AgentInputError("body: not JSON");
    }
  });
  if (rel) {
    if (rel.headers) for (const [k, v] of Object.entries(rel.headers)) res.setHeader(k, v);
    return send(res, rel.status, rel.body);
  }

  // The managers a wallet owns (task_217). One segment after /managers, so it never collides with the
  // per-manager routes below, which all start with a chain id.
  const owned = url.pathname.match(/^\/v2\/managers\/(0x[0-9a-fA-F]{40})$/);
  if (owned) return send(res, 200, await listOwnedManagers(owned[1] as Address));

  const history = url.pathname.match(/^\/v2\/managers\/(\d+)\/(0x[0-9a-fA-F]{40})\/history$/);
  if (history) {
    const [, chainId, manager] = history;
    const salt = url.searchParams.get("salt") ?? undefined;
    const a = await reads.positionHistory({
      chainId: Number(chainId),
      manager: manager as Address,
      salt: salt as Hex | undefined,
    });
    return send(res, 200, historyToJson(a));
  }

  const ledgerRoute = url.pathname.match(/^\/v2\/managers\/(\d+)\/(0x[0-9a-fA-F]{40})\/ledger$/);
  if (ledgerRoute) {
    try {
      return send(res, 200, ledgerToJson(await ledger.answer(Number(ledgerRoute[1]), ledgerRoute[2] as Address)));
    } catch (e) {
      if (e instanceof LedgerRpcUnavailable) return send(res, 503, { error: e.message });
      if (e instanceof LedgerUnavailable) return send(res, 404, { error: e.message });
      throw e;
    }
  }

  const pools = url.pathname.match(/^\/v2\/managers\/(\d+)\/(0x[0-9a-fA-F]{40})\/pools$/);
  if (pools) {
    const [, chainId, manager] = pools;
    return send(res, 200, await rankPools(Number(chainId), manager as Address, { lens }));
  }

  const operators = url.pathname.match(/^\/v2\/managers\/(\d+)\/(0x[0-9a-fA-F]{40})\/operators$/);
  if (operators) {
    const [, chainId, manager] = operators;
    const a = await reads.operators({ chainId: Number(chainId), manager: manager as Address });
    return send(res, 200, operatorsToJson(a));
  }

  const priceRoute = url.pathname.match(/^\/v2\/prices\/(\d+)$/);
  if (priceRoute) {
    const tokens = (url.searchParams.get("tokens") ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter((t) => /^0x[0-9a-fA-F]{40}$/.test(t))
      .slice(0, 50);
    return send(res, 200, await prices(Number(priceRoute[1]), tokens.length ? tokens : undefined));
  }

  // Aggregate call counts per UTC day (task_171) — what the duty weekly reads for "Агенты".
  if (url.pathname === "/v2/ledger/status") return send(res, 200, { chains: ledger.status() });

  if (url.pathname === "/v2/usage") {
    const days = Math.min(35, Math.max(1, Number(url.searchParams.get("days") ?? 14) || 14));
    return send(res, 200, { days: usage.recent(days) });
  }

  return send(res, 404, { error: "not found" });
}

/**
 * Liveness, plus whether the index can be reached — as two separate facts.
 *
 * `ok` is the only thing the container probe reads, and it is always true while the process answers:
 * the service is designed to serve from the oracle when the index is gone, so an unreachable database
 * is a degraded answer, not a dead process, and a probe that restarted the container for it would turn
 * a fallback into an outage.
 *
 * `index_reachable` is there because until task_089 this route said `index: true` whenever a DSN was
 * configured, and a database that refused every single connection for a day was visible nowhere: health
 * green, answers correct, and the only trace a `degraded` field inside the payload that nothing watched.
 * One bounded round trip per call is what it costs to make that failure visible from outside.
 */
async function handleHealth(res: ServerResponse) {
  const probe = index ? await index.reachable() : undefined;
  return send(res, 200, {
    ok: true,
    index_configured: Boolean(index),
    index_reachable: probe ? probe.ok : null,
    ...(probe && !probe.ok ? { index_error: probe.error } : {}),
    ...(index && probe?.ok ? { chains: await indexLag(index) } : {}),
  });
}

/**
 * How far behind each indexed chain is, from outside the process.
 *
 * A sink that stops does not look broken from anywhere: the process may still be up (or restarting),
 * the database answers, `/healthz` says ok, and reads keep succeeding from an hour-old view. That is
 * how a stalled Unichain sink went an hour unnoticed on 2026-09-10 — the person who sent a transaction
 * found it, not the monitoring.
 *
 * `stale` is the same judgement the read path makes, so a watchdog and an answer can never disagree
 * about whether the index counts. A chain whose head cannot be read reports `stale: null` — unknown,
 * which is not the same as healthy and must not be alerted on as if it were a stall.
 */
async function indexLag(db: NonNullable<typeof index>) {
  const out: Record<string, unknown>[] = [];
  for (const [id, schema] of Object.entries(config.schemas)) {
    const chainId = Number(id);
    const cursor = await indexedToBlock(db, schema).catch(() => undefined);
    let head: number | undefined;
    try {
      head = headBlock(await clients.get(chainId)?.getBlockNumber());
    } catch {
      head = undefined;
    }
    const budget = maxLagBlocks(chainId, config.maxIndexLagSeconds);
    out.push({
      chain_id: chainId,
      schema,
      indexed_to_block: cursor ?? null,
      ...lagVerdict(cursor, head, budget),
    });
  }
  return out;
}

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(text);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  const handler =
    url.pathname === "/healthz"
      ? handleHealth(res)
      : url.pathname === "/mcp"
        ? handleMcp(req, res)
        : url.pathname === "/mcp/directory"
          ? handleMcp(req, res, true)
          : handleRest(req, url, res);
  handler.catch((err: unknown) => {
    if (res.headersSent) return;
    if (err instanceof NoSourceAnswered) {
      // Every source declined, and the trail says which and why. When each one answered "not here"
      // that is a 404 — the manager does not exist as far as anyone can tell (task_114). When any
      // source could not be asked it is a 503, not a 500: nothing is broken, the answer is unavailable.
      if (err.notFound) return send(res, 404, { error: "no source knows this manager", degraded: err.degraded });
      return send(res, 503, { error: "no source could answer", degraded: err.degraded });
    }
    // An unmapped RPC failure carries the provider URL, key included (task_291).
    send(res, 500, { error: redactUrls(err instanceof Error ? err.message : String(err)) });
  });
});

const indexedChains = Object.entries(config.schemas)
  .map(([id, schema]) => `${id}:${schema}`)
  .join(",");

server.listen(config.port, () => {
  // Never log the DSN, only whether there is one.
  console.log(
    `lp-insight ${VERSION} listening on :${config.port} — index ${index ? "configured" : "absent"}, ` +
      // Which chains the index is asked for, by name. Without this line the only way to tell a
      // deployment that reads one schema from one that reads four is to query it and infer from the
      // answer — and a wrong map is exactly the failure that looks like a healthy service.
      `chains ${indexedChains || "none"}, ` +
      `oracle ${config.oracle.enabled ? config.oracle.baseUrl : "disabled"}, ` +
      `chain scan ${config.chainScan ? "enabled" : "disabled"}, ` +
      `skill resources ${skillDir ? "served" : "UNAVAILABLE — skill directory not found"}`,
  );
  // Say at start-up whether the index actually answers, so a database that refuses every connection is
  // the first line of the container log rather than a field inside every response.
  void index?.reachable(5_000).then((r) => {
    console.log(r.ok ? "index reachable" : `index configured but unreachable: ${r.error}`);
  });
});

export { isAddress };
