import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { payHeaders } from "@/lib/watchApi";
import { x402Gate, type X402Config } from "./payment.js";

/**
 * task_247: the x402 gate end to end against a fake facilitator — the real resource server, the real
 * client the app pays with, only the facilitator's HTTP is stubbed. What a payer sees for every way a
 * payment can go wrong, and that one authorization buys one period.
 */
const FAC = "https://facilitator.test";
const PAY_TO = "0x13B9cBcB46aD79878af8c9faa835Bee19B977D3D" as Address;
const payer = privateKeyToAccount(("0x" + "ab".repeat(32)) as Hex);
const RESOURCE = "42161:0x3d536d021f75a96f46f2f07a5ef6f59014d6dbde@30d";

type Fac = {
  verify: (body: { paymentPayload: { payload: { authorization: { nonce: Hex } } } }) => { status: number; body: unknown };
  settle: (body: { paymentPayload: { payload: { authorization: { nonce: Hex } } } }) => Promise<{ status: number; body: unknown }> | { status: number; body: unknown };
};

let fac: Fac;
let used: Set<string>;

const okSettle = (nonce: string) => ({ status: 200, body: { success: true, transaction: "0x" + nonce.slice(2, 66), network: "eip155:8453", payer: payer.address } });

beforeEach(() => {
  used = new Set();
  fac = {
    verify: (b) => (used.has(b.paymentPayload.payload.authorization.nonce) ? { status: 200, body: { isValid: false, invalidReason: "nonce_used" } } : { status: 200, body: { isValid: true, payer: payer.address } }),
    settle: (b) => {
      const n = b.paymentPayload.payload.authorization.nonce;
      if (used.has(n)) return { status: 400, body: { success: false, errorReason: "nonce_used", transaction: "", network: "eip155:8453" } };
      used.add(n);
      return okSettle(n);
    },
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/supported")
      return json(200, {
        kinds: [
          { x402Version: 2, scheme: "exact", network: "eip155:8453" },
          { x402Version: 2, scheme: "exact", network: "eip155:42161" },
        ],
        extensions: [],
        signers: {},
      });
    const body = JSON.parse(String(init?.body));
    if (path === "/verify") {
      const r = fac.verify(body);
      return json(r.status, r.body);
    }
    if (path === "/settle") {
      const r = await fac.settle(body);
      return json(r.status, r.body);
    }
    return json(404, {});
  });
});
afterEach(() => vi.unstubAllGlobals());

const gate = (over: Partial<X402Config> = {}) =>
  x402Gate({
    priceUsdc: 2,
    payTo: PAY_TO,
    networks: ["eip155:8453", "eip155:42161"],
    facilitatorUrl: FAC,
    authorizationUsed: async (_n, _a, _f, nonce) => used.has(nonce),
    balanceOf: async () => 10_000_000n,
    ...over,
  });

/** A 402, then the app's own client signs the payment for `chainId` — what "Pay 2 USDC on Base" sends. */
async function paid(g: ReturnType<typeof gate>, chainId = 8453): Promise<Record<string, string>> {
  const r = await g.charge({}, RESOURCE);
  if (r.ok) throw new Error("expected a 402");
  const header = r.headers!["PAYMENT-REQUIRED"];
  const h = await payHeaders({ header, required: r.body } as never, payer, chainId);
  // As node hands them to the server: header names lowercased.
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
}

describe("x402 gate (task_247)", () => {
  it("asks for 2 USDC on every configured network, and the first is the one terms names", async () => {
    const g = gate();
    expect(g.terms).toMatchObject({ scheme: "x402", network: "eip155:8453", payTo: PAY_TO });
    const r = await g.charge({}, RESOURCE);
    expect(r).toMatchObject({ ok: false, status: 402 });
    const pr = decodePaymentRequiredHeader((r as { headers: Record<string, string> }).headers["PAYMENT-REQUIRED"]);
    expect(pr.accepts.map((a) => [a.network, a.amount, a.payTo])).toEqual([
      ["eip155:8453", "2000000", PAY_TO],
      ["eip155:42161", "2000000", PAY_TO],
    ]);
    expect(pr.resource?.url).toBe(RESOURCE);
  });

  it("settles a valid payment once, on the network the payer chose", async () => {
    const g = gate();
    const h = await paid(g, 42161);
    const r = await g.charge(h, RESOURCE);
    expect(r).toMatchObject({ ok: true, amount: "2000000" });
    expect(used.size).toBe(1);
  });

  it("answers a garbage or mismatched payment with a 402 that says why", async () => {
    const g = gate();
    expect(await g.charge({ "payment-signature": "not-base64!" }, RESOURCE)).toMatchObject({ status: 402, body: { error: expect.stringMatching(/not a payment payload/) } });
    const cheap = x402Gate({ priceUsdc: 1, payTo: PAY_TO, networks: ["eip155:8453"], facilitatorUrl: FAC });
    const h = await paid(cheap, 8453);
    expect(await g.charge(h, RESOURCE)).toMatchObject({ status: 402, body: { error: "the payment does not match this price" } });
    expect(used.size).toBe(0);
  });

  it("names a shortfall before settle (task_241)", async () => {
    const g = gate({ balanceOf: async () => 62n });
    const r = await g.charge(await paid(g), RESOURCE);
    expect(r).toMatchObject({ status: 402, body: { error: expect.stringMatching(/not enough USDC on Base/) } });
    expect(used.size).toBe(0);
  });

  it("hands a replayed authorization back under the same key, which the Watcher refuses as spent", async () => {
    const g = gate();
    const h = await paid(g);
    const first = await g.charge(h, RESOURCE);
    expect(first).toMatchObject({ ok: true });
    // The second settle fails (nonce spent) and the token says "used": a lost answer and a replay look
    // the same here. The key is what tells them apart — service.ts keeps the keys that bought a period.
    const again = await g.charge(h, "8453:0x0000000000000000000000000000000000000001@30d");
    expect(again).toMatchObject({ ok: true, nonce: (first as { nonce: string }).nonce });
    expect((first as { nonce: string }).nonce).toMatch(/^eip155:8453:0x[0-9a-f]{40}:0x[0-9a-f]{64}$/);
  });

  it("never settles a forged authorization, even one whose from/nonce is spent on chain", async () => {
    const g = gate();
    const h = await paid(g);
    const env = JSON.parse(Buffer.from(h["payment-signature"], "base64").toString());
    used.add(env.payload.authorization.nonce); // somebody's real payment, public on chain
    let settled = 0;
    fac.settle = () => (settled++, { status: 400, body: { success: false, errorReason: "nonce_used", transaction: "", network: "eip155:8453" } });
    const forged = (over: Record<string, unknown>, sig = env.payload.signature) =>
      Buffer.from(JSON.stringify({ ...env, payload: { signature: sig, authorization: { ...env.payload.authorization, ...over } } })).toString("base64");
    const r1 = await g.charge({ "payment-signature": forged({}, "0x" + "11".repeat(65)) }, RESOURCE);
    expect(r1).toMatchObject({ ok: false, status: 402, body: { error: expect.stringMatching(/not signed by its payer/) } });
    const r2 = await g.charge({ "payment-signature": forged({ to: "0x0000000000000000000000000000000000000bad" }) }, RESOURCE);
    expect(r2).toMatchObject({ status: 402, body: { error: expect.stringMatching(/pays someone else/) } });
    const r3 = await g.charge({ "payment-signature": forged({ value: "1" }) }, RESOURCE);
    expect(r3).toMatchObject({ status: 402, body: { error: expect.stringMatching(/not for this price/) } });
    const r4 = await g.charge({ "payment-signature": forged({ validBefore: "1" }) }, RESOURCE);
    expect(r4).toMatchObject({ status: 402, body: { error: expect.stringMatching(/expired/) } });
    expect(settled).toBe(0);
  });

  it("buys one period with one authorization even when it is sent twice at once", async () => {
    const g = gate();
    const h = await paid(g);
    // Both verify before either settles (the nonce is still unspent); the second settle then fails as a
    // replay, and the authorization *is* spent on chain — by the first request.
    let release!: () => void;
    const gateOpen = new Promise<void>((r) => (release = r));
    let calls = 0;
    const real = fac.settle;
    fac.settle = async (b) => {
      calls++;
      if (calls === 1) await gateOpen;
      return real(b);
    };
    const first = g.charge(h, RESOURCE);
    const second = g.charge(h, "42161:0x0000000000000000000000000000000000000002@30d");
    await new Promise((r) => setTimeout(r, 20));
    release();
    const rs = await Promise.all([first, second]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toMatchObject({ status: 409 });
  });

  it("is 503, not a 402 to pay, when the facilitator is down", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 500 }));
    const r = await gate().charge({}, RESOURCE);
    expect(r).toMatchObject({ ok: false, status: 503 });
  });

  it("treats a settle that errored as paid only when the authorization is spent on chain", async () => {
    const g = gate();
    const h = await paid(g);
    fac.settle = () => ({ status: 502, body: { message: "upstream timeout" } });
    expect(await g.charge(h, RESOURCE)).toMatchObject({ ok: false, status: 502 });
    const h2 = await paid(g);
    fac.settle = (b) => {
      used.add(b.paymentPayload.payload.authorization.nonce); // landed, but the answer was lost
      return { status: 502, body: { message: "upstream timeout" } };
    };
    expect(await g.charge(h2, RESOURCE)).toMatchObject({ ok: true });
  });
});
