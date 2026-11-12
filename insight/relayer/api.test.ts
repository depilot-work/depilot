import { describe, expect, it } from "vitest";
import { keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { health, paymentHeaderOf } from "./api.js";
import { fakeChain, paymentHeader, paymentPayload } from "./fixtures.js";
import { Relayer } from "./service.js";
import { emptyState } from "./store.js";

const FROM = "0x4444444444444444444444444444444444444444" as const;

describe("relayer API (task_249)", () => {
  it("takes the payment as a PAYMENT-SIGNATURE header or as a PaymentPayload body", () => {
    const h = paymentHeader(FROM, keccak256(toHex("1")));
    expect(paymentHeaderOf(h, "")).toEqual({ header: h });
    expect(paymentHeaderOf(undefined, JSON.stringify(paymentPayload(FROM, keccak256(toHex("1")))))).toEqual({ header: h });
    expect(paymentHeaderOf(undefined, JSON.stringify({ payment: paymentPayload(FROM, keccak256(toHex("1"))) }))).toEqual({ header: h });
    expect(paymentHeaderOf(undefined, "{}")).toEqual({});
    expect(paymentHeaderOf(undefined, "")).toEqual({});
    expect(paymentHeaderOf(undefined, '{"x402Version":1}').error).toMatch(/PaymentPayload/);
    expect(paymentHeaderOf(undefined, "nope").error).toMatch(/not JSON/);
  });

  it("/healthz is 503 once the status snapshot is older than three intervals", async () => {
    const chain = fakeChain();
    let now = 1_800_000_000;
    chain.feed.updatedAt = now;
    const r = new Relayer({
      account: privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"),
      clients: new Map([[42161, chain]]),
      paymentNetworks: [],
      state: emptyState(),
      save: () => undefined,
      publicBase: "https://x",
      now: () => now,
      log: () => undefined,
    });
    await r.refreshStatus();
    expect(health({ relayer: r, statusIntervalSec: 90, startedAt: now, now: () => now })).toMatchObject({ status: 200, body: { status: "ok" } });
    now += 271;
    expect(health({ relayer: r, statusIntervalSec: 90, startedAt: now, now: () => now }).status).toBe(503);
  });
});
