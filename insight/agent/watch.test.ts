import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import { parsePaymentRequired } from "@x402/core/schemas";
import { privateKeyToAccount } from "viem/accounts";
import { verifyTypedData, type Address } from "viem";
import { BIND_TYPES, WATCH_TYPES, watchDomain } from "@/lib/watch";
import { parseBindMessage, parseWatchMessage } from "../watch/auth.js";
import { handleAgentRest, registerAgentTools, type AgentDeps } from "./tools.js";
import { MCP_PAYMENT_META_KEY, MCP_PAYMENT_RESPONSE_META_KEY, watchPrepare } from "./watch.js";

/**
 * task_249: the Watcher through MCP. A fake lp-monitor on a real socket stands in for watch/api.ts; the
 * MCP side is a real McpServer + Client pair, so `_meta` travels the way a client sends it.
 */

const OWNER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const owner = privateKeyToAccount(OWNER_KEY);
const MANAGER = "0x3d536d021f75a96F46f2f07A5Ef6F59014D6dBDe" as Address;
const SALT = `0x${"ab".repeat(32)}` as const;
const STRATEGY = "think-tank/static-range-no-recenter--eth-usdc-3000-base";

const PAYMENT_REQUIRED = {
  x402Version: 2 as const,
  error: "payment required",
  resource: { url: `8453:${MANAGER.toLowerCase()}@30d`, description: "Envelop Watcher: one period of one watch", mimeType: "application/json" },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453" as const,
      amount: "2000000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: "0x9999999999999999999999999999999999999999",
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2", paymentFlow: "upfront" },
    },
  ],
};
const PAYMENT_PAYLOAD = {
  x402Version: 2,
  resource: PAYMENT_REQUIRED.resource,
  accepted: PAYMENT_REQUIRED.accepts[0],
  payload: { signature: "0xdead", authorization: { from: owner.address, to: PAYMENT_REQUIRED.accepts[0].payTo, value: "2000000", validAfter: "0", validBefore: "9999999999", nonce: `0x${"01".repeat(32)}` } },
};
const SETTLED = { success: true, transaction: `0x${"cd".repeat(32)}`, network: "eip155:8453" as const, payer: owner.address };

type Seen = { method: string; url: string; headers: IncomingMessage["headers"]; body: unknown };
const seen: Seen[] = [];
let monitor: Server;
let base: string;

beforeAll(
  () =>
    new Promise<void>((resolve) => {
      monitor = createServer(async (req, res) => {
        let raw = "";
        for await (const c of req) raw += c;
        const body = raw ? JSON.parse(raw) : undefined;
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        const reply = (status: number, b: unknown, h: Record<string, string> = {}) => {
          res.writeHead(status, { "content-type": "application/json", ...h });
          res.end(JSON.stringify(b));
        };
        if (req.url === "/v2/watch/terms") return reply(200, { priceUsdc: 2, periodDays: 30 });
        if (req.url?.startsWith("/v2/watch/strategy")) return reply(200, { ok: true, id: new URL(req.url, "http://x").searchParams.get("id") });
        if (req.url === `/v2/watch/8453/${MANAGER}`) return reply(200, { watches: [], bindings: [] });
        if (req.method === "POST" && req.url === "/v2/watch") {
          if (!req.headers["payment-signature"]) return reply(402, PAYMENT_REQUIRED, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(PAYMENT_REQUIRED) });
          return reply(201, { watch: { id: "w" }, telegram: null }, { "PAYMENT-RESPONSE": encodePaymentResponseHeader(SETTLED) });
        }
        if (req.method === "POST" && req.url === "/v2/watch/cancel") return reply(403, { error: "The signature is not the manager owner's" });
        if (req.method === "POST" && req.url === "/v2/watch/bind") return reply(200, { bindings: [] });
        reply(404, { error: "not found" });
      }).listen(0, "127.0.0.1", () => {
        base = `http://127.0.0.1:${(monitor.address() as AddressInfo).port}`;
        resolve();
      });
    }),
);
afterAll(() => new Promise<void>((r) => monitor.close(() => r())));
beforeEach(() => {
  seen.length = 0;
});

function deps(): AgentDeps {
  const reader = { readContract: async () => owner.address, call: async () => ({}) };
  return {
    prepare: { clientFor: () => reader },
    strategies: { publicBase: "https://unisafe.envelop.is" },
    watch: { baseUrl: base, publicUrl: "https://unisafe.envelop.is" },
  };
}

async function connect() {
  const server = new McpServer({ name: "t", version: "0" });
  registerAgentTools(server, deps());
  const client = new Client({ name: "c", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const textOf = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0].text);

describe("watch_prepare", () => {
  it("hands out typed data the owner's wallet signs and the Watcher verifies", async () => {
    const now = Math.floor(Date.now() / 1000);
    const p = await watchPrepare(
      { kind: "Watch", chainId: 8453, manager: MANAGER, strategy: STRATEGY, positions: [SALT] },
      { publicUrl: "https://unisafe.envelop.is", clientFor: () => ({ readContract: async () => owner.address }), now },
    );
    expect(p.signer).toBe(owner.address.toLowerCase());
    expect(p.expiresAt).toBe(now + 600);
    expect(p.next.tool).toBe("watch_subscribe");
    expect(p.rest.url).toBe("https://unisafe.envelop.is/v2/watch");
    expect(p.typedData.message).toMatchObject({ mode: "owner", issuedAt: now });
    // eth_signTypedData_v4 shape (EIP712Domain included) through a JSON round trip, as a wallet gets it.
    const td = JSON.parse(JSON.stringify(p.typedData));
    const signature = await owner.signTypedData(td);
    // The Watcher's own parse and check (watch/auth.ts verifyOwner uses exactly these).
    const msg = parseWatchMessage(td.message);
    expect(await verifyTypedData({ address: owner.address, domain: watchDomain(8453), types: WATCH_TYPES, primaryType: "Watch", message: msg, signature })).toBe(true);
  });

  it("builds Bind and Unwatch, and refuses what the Watcher would", async () => {
    const d = { publicUrl: "https://u", now: 1_800_000_000 };
    const b = await watchPrepare({ kind: "Bind", chainId: 42161, manager: MANAGER, strategy: STRATEGY, positions: [] }, d);
    expect(b.next.tool).toBe("watch_bind");
    const sig = await owner.signTypedData(JSON.parse(JSON.stringify(b.typedData)));
    expect(
      await verifyTypedData({ address: owner.address, domain: watchDomain(42161), types: BIND_TYPES, primaryType: "Bind", message: parseBindMessage(b.typedData.message), signature: sig }),
    ).toBe(true);
    const u = await watchPrepare({ kind: "Unwatch", chainId: 42161, manager: MANAGER, strategy: STRATEGY }, d);
    expect(u.typedData.message).toEqual({ manager: MANAGER, strategy: STRATEGY, issuedAt: 1_800_000_000 });
    await expect(watchPrepare({ kind: "Watch", chainId: 1, manager: MANAGER, strategy: STRATEGY, positions: [] }, d)).rejects.toThrow(/1–32/);
    await expect(watchPrepare({ kind: "Unwatch", chainId: 1, manager: MANAGER, strategy: STRATEGY, positions: [SALT] }, d)).rejects.toThrow(/takes none/);
    await expect(
      watchPrepare({ kind: "Watch", chainId: 1, manager: MANAGER, strategy: STRATEGY, positions: [SALT] }, { ...d, clientFor: () => ({ readContract: async () => Promise.reject(new Error("x")) }) }),
    ).rejects.toThrow(/not a manager/);
  });
});

describe("Watcher proxy over MCP", () => {
  it("proxies the reads", async () => {
    const c = await connect();
    expect(textOf(await c.callTool({ name: "watch_terms", arguments: {} }))).toEqual({ priceUsdc: 2, periodDays: 30 });
    expect(textOf(await c.callTool({ name: "watch_strategy", arguments: { id: "static-range-no-recenter--eth-usdc-3000-base" } }))).toEqual({ ok: true, id: STRATEGY });
    expect(textOf(await c.callTool({ name: "watch_status", arguments: { chainId: 8453, manager: MANAGER } }))).toEqual({ watches: [], bindings: [] });
  });

  it("answers an unpaid Watch with the x402 PaymentRequired, a payUrl and a payBody", async () => {
    const c = await connect();
    const args = { chainId: 8453, message: { manager: MANAGER, strategy: STRATEGY, positions: [SALT], mode: "owner", issuedAt: 1 }, signature: "0xabcd" };
    const r = await c.callTool({ name: "watch_subscribe", arguments: args });
    expect(r.isError).toBe(true);
    const sc = r.structuredContent as Record<string, unknown>;
    // What an @x402/mcp client reads: structuredContent first, content[0].text as JSON second.
    expect(parsePaymentRequired(sc).success).toBe(true);
    expect(parsePaymentRequired(textOf(r)).success).toBe(true);
    expect(sc.accepts).toEqual(PAYMENT_REQUIRED.accepts);
    expect(sc.payUrl).toBe("https://unisafe.envelop.is/v2/watch");
    expect(sc.payBody).toEqual(args);
    expect(seen[0].headers["payment-signature"]).toBeUndefined();
    expect(seen[0].body).toEqual(args);
  });

  it("passes _meta[x402/payment] on as PAYMENT-SIGNATURE and returns the settlement in _meta", async () => {
    const c = await connect();
    const r = await c.callTool({
      name: "watch_subscribe",
      arguments: { chainId: 8453, message: { manager: MANAGER }, signature: "0xabcd", extend: true },
      _meta: { [MCP_PAYMENT_META_KEY]: PAYMENT_PAYLOAD },
    });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toEqual({ watch: { id: "w" }, telegram: null });
    expect(decodePaymentSignatureHeader(seen[0].headers["payment-signature"] as string)).toEqual(PAYMENT_PAYLOAD);
    expect((seen[0].body as { extend?: boolean }).extend).toBe(true);
    expect((r._meta as Record<string, unknown>)[MCP_PAYMENT_RESPONSE_META_KEY]).toEqual(SETTLED);
  });

  it("refuses a malformed payment before calling the Watcher", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "watch_subscribe", arguments: { chainId: 8453, message: {}, signature: "0x01" }, _meta: { [MCP_PAYMENT_META_KEY]: { nope: 1 } } });
    expect(r.isError).toBe(true);
    expect(textOf(r).error).toMatch(/not an x402 PaymentPayload/);
    expect(seen).toHaveLength(0);
  });

  it("returns the Watcher's 4xx as an error, and never sends a payment with cancel or bind", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "watch_cancel", arguments: { chainId: 8453, message: {}, signature: "0x01" }, _meta: { [MCP_PAYMENT_META_KEY]: PAYMENT_PAYLOAD } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toEqual({ status: 403, error: "The signature is not the manager owner's" });
    expect(seen[0].url).toBe("/v2/watch/cancel");
    expect(seen[0].headers["payment-signature"]).toBeUndefined();
    const b = await c.callTool({ name: "watch_bind", arguments: { chainId: 8453, message: {}, signature: "0x01" } });
    expect(b.isError).toBeFalsy();
  });

  it("says the Watcher is unreachable rather than throwing", async () => {
    const server = new McpServer({ name: "t", version: "0" });
    registerAgentTools(server, { ...deps(), watch: { baseUrl: "http://127.0.0.1:1", publicUrl: "https://u" } });
    const client = new Client({ name: "c", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = await client.callTool({ name: "watch_terms", arguments: {} });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatchObject({ status: 503 });
  });

  it("lists every agent tool with a description", async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "get_strategy",
        "list_strategies",
        "prepare_create_manager",
        "prepare_deposit",
        "prepare_set_operator",
        "prepare_withdraw",
        "watch_bind",
        "watch_cancel",
        "watch_prepare",
        "watch_status",
        "watch_strategy",
        "watch_subscribe",
        "watch_terms",
      ].sort(),
    );
    for (const t of tools) expect(t.description!.length, t.name).toBeGreaterThan(80);
  });
});

describe("REST twins", () => {
  const req = (method: string) => ({ method }) as IncomingMessage;
  it("serves prepare_* and watch_prepare from the same functions, and validates the body", async () => {
    const d = deps();
    const ok = await handleAgentRest(req("POST"), new URL("http://x/v2/prepare/set_operator"), d, async () => ({
      chainId: 8453,
      manager: MANAGER,
      operator: owner.address,
      allowed: true,
      from: owner.address,
    }));
    expect(ok?.status).toBe(200);
    expect((ok?.body as { to: string }).to).toBe(MANAGER);
    const bad = await handleAgentRest(req("POST"), new URL("http://x/v2/prepare/deposit"), d, async () => ({ chainId: 8453 }));
    expect(bad?.status).toBe(400);
    const w = await handleAgentRest(req("POST"), new URL("http://x/v2/prepare/watch"), d, async () => ({
      kind: "Unwatch",
      chainId: 8453,
      manager: MANAGER,
      strategy: STRATEGY,
    }));
    expect(w?.status).toBe(200);
    expect((await handleAgentRest(req("GET"), new URL("http://x/v2/prepare/deposit"), d, async () => ({})))?.status).toBe(405);
    expect((await handleAgentRest(req("POST"), new URL("http://x/v2/prepare/nope"), d, async () => ({})))?.status).toBe(404);
    expect(await handleAgentRest(req("GET"), new URL("http://x/v2/prices/1"), d, async () => ({}))).toBeUndefined();
  });
});
