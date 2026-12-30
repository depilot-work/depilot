import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parsePaymentRequired } from "@x402/core/schemas";
import { getAddress, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { handleRelayer } from "../relayer/api.js";
import { fakeChain, fakeGate, OWNER, paymentHeader, paymentPayload, pools } from "../relayer/fixtures.js";
import { Relayer } from "../relayer/service.js";
import { emptyState } from "../relayer/store.js";
import { handleRelayerRest, publicSnapshot, registerRelayerTools, type RelayerApiDeps } from "./relayer.js";
import { MCP_PAYMENT_META_KEY, MCP_PAYMENT_RESPONSE_META_KEY } from "./watch.js";

/**
 * task_249, stage 2: the insight side of the relayer — MCP tools and REST — against a REAL relayer API
 * (relayer/api.ts over a socket) whose chain and facilitator are fakes. `_meta` travels through a real
 * McpServer + Client pair.
 */

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const PAYER = getAddress("0x4444444444444444444444444444444444444444");
const chain = fakeChain();
const gate = fakeGate();
const relayer = new Relayer({
  account,
  clients: new Map([[42161, chain]]),
  gate,
  payTo: "0x9999999999999999999999999999999999999999",
  paymentNetworks: ["eip155:8453", "eip155:42161"],
  state: emptyState(),
  save: () => undefined,
  publicBase: "https://unisafe.envelop.is",
  waitMs: 2_000,
  worker: { pollMs: 1, watchMs: 500 },
  log: () => undefined,
});
let srv: Server;
let deps: RelayerApiDeps;
const createArgs = { chainId: 42161, owner: OWNER, product: "stable" as const, pools: pools(2).map((p) => ({ ...p.key, tickLower: p.tickLower, tickUpper: p.tickUpper })) };

beforeAll(async () => {
  chain.feed.updatedAt = Math.floor(Date.now() / 1000) - 10;
  srv = createServer((req, res) => void handleRelayer(req, res, { relayer, statusIntervalSec: 90, startedAt: Math.floor(Date.now() / 1000) }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  deps = { baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, publicUrl: "https://unisafe.envelop.is" };
});
afterAll(() => srv.close());

async function mcp() {
  const server = new McpServer({ name: "t", version: "0" });
  registerRelayerTools(server, deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0].text);

describe("relayer MCP tools (task_249)", () => {
  it("lists the four tools", async () => {
    const c = await mcp();
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["create_manager", "get_operation", "quote_create_manager", "relayer_status"]);
  });

  it("create_manager's quoteId carries the sample quote as its schema example (task_333)", async () => {
    const c = await mcp();
    const tool = (await c.listTools()).tools.find((t) => t.name === "create_manager")!;
    const quoteId = (tool.inputSchema.properties as Record<string, { examples?: string[]; pattern?: string }>).quoteId;
    expect(quoteId.examples).toEqual(["q_000000000000000000000000"]);
    expect(quoteId.pattern).toBe("^q_[0-9a-f]{24}$");
    const get = (await c.listTools()).tools.find((t) => t.name === "get_operation")!;
    expect((get.inputSchema.properties as Record<string, { examples?: string[] }>).quoteId.examples).toBeUndefined();
  });

  it("quote → create without payment (PaymentRequired + payUrl) → with _meta payment → done, receipt in _meta", async () => {
    const c = await mcp();
    const q = await c.callTool({ name: "quote_create_manager", arguments: createArgs });
    expect(q.isError).toBeFalsy();
    const quote = text(q);
    expect(quote).toMatchObject({ priceUsdc: 0.1, owner: getAddress(OWNER), payUrl: `https://unisafe.envelop.is/v2/agent/create/${quote.quoteId}`, relayer: { address: account.address } });
    expect(quote.relayer.capacity).toBeGreaterThan(0);

    const unpaid = await c.callTool({ name: "create_manager", arguments: { quoteId: quote.quoteId } });
    expect(unpaid.isError).toBe(true);
    const sc = unpaid.structuredContent as Record<string, unknown>;
    expect(sc).toMatchObject({ x402Version: 2, payUrl: quote.payUrl, accepts: [{ amount: "100000" }] });
    // what @x402/mcp's client reads: the PaymentRequired as JSON in content[0].text
    expect(parsePaymentRequired(text(unpaid)).success).toBe(true);

    const paid = await c.callTool({
      name: "create_manager",
      arguments: { quoteId: quote.quoteId },
      _meta: { [MCP_PAYMENT_META_KEY]: paymentPayload(PAYER, keccak256(toHex("mcp-1"))) },
    });
    expect(paid.isError).toBeFalsy();
    expect(text(paid)).toMatchObject({ status: "done", manager: chain.proxy, quoteId: quote.quoteId });
    // the fake facilitator's PAYMENT-RESPONSE is not a real one, so it is not forwarded as _meta; the op is
    expect(paid._meta?.[MCP_PAYMENT_RESPONSE_META_KEY]).toBeUndefined();

    const op = await c.callTool({ name: "get_operation", arguments: { quoteId: quote.quoteId } });
    expect(text(op)).toMatchObject({ status: "done", manager: chain.proxy });
    const again = await c.callTool({ name: "create_manager", arguments: { quoteId: quote.quoteId } });
    expect(text(again)).toMatchObject({ status: "done" });
  });

  it("a malformed _meta payment is refused without reaching the relayer", async () => {
    const c = await mcp();
    const r = await c.callTool({ name: "create_manager", arguments: { quoteId: "q_000000000000000000000000" }, _meta: { [MCP_PAYMENT_META_KEY]: { nope: 1 } } });
    expect(r.isError).toBe(true);
    expect(text(r).error).toMatch(/not an x402 PaymentPayload/);
  });

  it("relayer_status is the public snapshot", async () => {
    const c = await mcp();
    await relayer.refreshStatus();
    const r = text(await c.callTool({ name: "relayer_status", arguments: {} }));
    expect(r.address).toBe(account.address);
    expect(r.chains.find((x: { chainId: number }) => x.chainId === 42161)).toMatchObject({ status: "ok", symbol: "ETH" });
  });
});

const req = (method: string, headers: Record<string, string> = {}) => ({ method, headers }) as unknown as IncomingMessage;

describe("relayer REST (task_249)", () => {
  it("GET /v2/relayer: exactly the footer's shape, cached 120 s at the edge", async () => {
    await relayer.refreshStatus();
    const r = (await handleRelayerRest(req("GET"), new URL("http://x/v2/relayer"), deps, async () => ({})))!;
    expect(r.status).toBe(200);
    expect(r.headers).toMatchObject({ "cache-control": "public, s-maxage=120" });
    const body = r.body as { address: string; updatedAt: number; chains: Record<string, unknown>[] };
    expect(Object.keys(body).sort()).toEqual(["address", "chains", "updatedAt"]);
    for (const c of body.chains) expect(Object.keys(c).sort()).toEqual(["balance", "balanceWei", "capacity", "chainId", "costUsd", "costWei", "name", "status", "symbol"]);
    expect(body.chains.map((c) => c.chainId)).toEqual([8453, 42161, 130]);
  });

  it("GET /v2/relayer: 503 {error} when the relayer is down; reasons never published", async () => {
    const r = (await handleRelayerRest(req("GET"), new URL("http://x/v2/relayer"), { ...deps, baseUrl: "http://127.0.0.1:1" }, async () => ({})))!;
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: expect.any(String) });
    expect(publicSnapshot({ address: "0x1", updatedAt: 1, chains: [{ chainId: 8453, status: "paused", reason: "3 reverts", capacity: 2 }] })!.chains[0]).not.toHaveProperty("reason");
  });

  it("POST /v2/agent/quote, then the HTTP-402 path: 402 with PAYMENT-REQUIRED, then PAYMENT-SIGNATURE → 201", async () => {
    const q = (await handleRelayerRest(req("POST"), new URL("http://x/v2/agent/quote"), deps, async () => ({ ...createArgs, owner: "0x6666666666666666666666666666666666666666" })))!;
    expect(q.status).toBe(200);
    const { quoteId, payUrl } = q.body as { quoteId: string; payUrl: string };
    expect(payUrl).toMatch(/\/v2\/agent\/create\/q_/);
    const unpaid = (await handleRelayerRest(req("POST"), new URL(`http://x/v2/agent/create/${quoteId}`), deps, async () => ({})))!;
    expect(unpaid.status).toBe(402);
    expect(unpaid.headers?.["PAYMENT-REQUIRED"]).toBeTruthy();
    const paid = (await handleRelayerRest(req("POST", { "payment-signature": paymentHeader(PAYER, keccak256(toHex("rest-1"))) }), new URL(`http://x/v2/agent/create/${quoteId}`), deps, async () => ({})))!;
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: "done", manager: chain.proxy });
    const op = (await handleRelayerRest(req("GET"), new URL(`http://x/v2/agent/op/${quoteId}`), deps, async () => ({})))!;
    expect(op.body).toMatchObject({ status: "done" });
    // bad input
    expect((await handleRelayerRest(req("POST"), new URL("http://x/v2/agent/quote"), deps, async () => ({ chainId: 42161 })))!.status).toBe(400);
    expect((await handleRelayerRest(req("GET"), new URL("http://x/v2/agent/op/nope"), deps, async () => ({})))!.status).toBe(404);
    expect(await handleRelayerRest(req("GET"), new URL("http://x/v2/other"), deps, async () => ({}))).toBeUndefined();
  });
});
