import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGatewayTokenPricesStrict, gatewayStale, GATEWAY_STALE_MS } from "./gatewayPrices";
import { probePrices } from "@/lib/server/health";

// task_198: ExploreStats on Arbitrum froze at 2026-10-20T09:11:37Z — 200, every pool, same numbers.
// task_222: data.v2 carries no clock, so `dataAt` is when the answer arrived; the cache keeps serving
// that answer while the service is down, and the same threshold then marks it stale.
const FROZEN_END = 1792487497; // seconds, from the finding
const NOW = 1792487497_000 + 5 * 86_400_000; // five days later

afterEach(() => vi.unstubAllGlobals());

describe("gatewayStale", () => {
  it("stale past the threshold only, and never for an unknown age", () => {
    expect(gatewayStale(NOW - GATEWAY_STALE_MS - 1, NOW)).toBe(true);
    expect(gatewayStale(NOW - GATEWAY_STALE_MS + 60_000, NOW)).toBe(false);
    expect(gatewayStale(undefined, NOW)).toBe(false);
  });
});

describe("fetchGatewayTokenPricesStrict carries the answer time", () => {
  it("stamps dataAt when the answer arrives; the same map is stale five days on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).endsWith("/ListPools")
          ? new Response(JSON.stringify({ pools: [{ pool: { poolId: "0x" + "ab".repeat(32), protocolVersion: "PROTOCOL_VERSION_V4", token0: { address: "0xAAA" }, token1: { address: "0xBBB" } } }] }))
          : new Response(JSON.stringify({ tokens: [{ address: "0xAAA", price: { spotUsd: 0.18974 } }] })),
      ),
    );
    const before = Date.now();
    const out = await fetchGatewayTokenPricesStrict(42161);
    expect(out.dataAt).toBeGreaterThanOrEqual(before);
    expect(gatewayStale(out.dataAt, out.dataAt! + 5 * 86_400_000)).toBe(true);
  });
});

describe("probePrices reads the gateway's age", () => {
  const respond = (body: unknown) => vi.fn(async () => ({ ok: true, status: 200, json: async () => body }) as unknown as Response);

  it("fails, with the age in detail, on five-day-old gateway data", async () => {
    const fetchImpl = respond({ prices: { "0xa": 1, "0xb": 2 }, source: "gateway", dataAt: FROZEN_END * 1000 });
    const out = await probePrices(42161, { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => NOW });
    expect(out.ok).toBe(false);
    expect(out.critical).toBe(false);
    expect(out.detail).toMatch(/gateway data 120\.0 h old \(2026-10-20T09:11:37\.000Z\)/);
  });
  it("passes and still shows the age on fresh data", async () => {
    const fetchImpl = respond({ prices: { "0xa": 1 }, source: "gateway", dataAt: NOW - 30 * 60_000 });
    const out = await probePrices(42161, { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => NOW });
    expect(out.ok).toBe(true);
    expect(out.detail).toMatch(/1 tokens priced; gateway data 0\.5 h old/);
  });
});
