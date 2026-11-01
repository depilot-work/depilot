import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGatewayTokenPricesStrict, gatewayDataAt, gatewayStale, GATEWAY_STALE_MS } from "./gatewayPrices";
import { probePrices } from "@/lib/server/health";

// task_198: ExploreStats on Arbitrum froze at 2026-10-20T09:11:37Z — 200, every pool, same numbers.
const FROZEN_END = 1792487497; // seconds, from the finding
const NOW = 1792487497_000 + 5 * 86_400_000; // five days later

const tok = (address: string, value: number, end?: number | null) => ({
  address,
  price: { value },
  ...(end === undefined ? {} : { priceHistoryHour: end === null ? null : { end } }),
});

afterEach(() => vi.unstubAllGlobals());

describe("gatewayDataAt", () => {
  it("is the newest hourly series end in the answer, in ms; a null series is skipped", () => {
    expect(gatewayDataAt([{ token0: tok("0xa", 1, FROZEN_END - 3600), token1: tok("0xb", 2, null) }, { token0: tok("0xc", 3, FROZEN_END), token1: tok("0xd", 4) }])).toBe(
      FROZEN_END * 1000,
    );
  });
  it("falls back to the daily series, and is undefined when the answer has no clock", () => {
    expect(gatewayDataAt([{ token0: { address: "0xa", priceHistoryDay: { end: String(FROZEN_END) } }, token1: tok("0xb", 1) }])).toBe(FROZEN_END * 1000);
    expect(gatewayDataAt([{ token0: tok("0xa", 1), token1: tok("0xb", 1) }])).toBeUndefined();
  });
  it("stale past the threshold only, and never for an unknown age", () => {
    expect(gatewayStale(NOW - GATEWAY_STALE_MS - 1, NOW)).toBe(true);
    expect(gatewayStale(NOW - GATEWAY_STALE_MS + 60_000, NOW)).toBe(false);
    expect(gatewayStale(undefined, NOW)).toBe(false);
  });
});

describe("fetchGatewayTokenPricesStrict carries the data time", () => {
  it("returns dataAt from a frozen ExploreStats answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ stats: { poolStats: [{ token0: tok("0xAAA", 0.18974, FROZEN_END), token1: tok("0xBBB", 1, FROZEN_END) }] } }) }) as unknown as Response),
    );
    const out = await fetchGatewayTokenPricesStrict(42161);
    expect(out.dataAt).toBe(FROZEN_END * 1000);
    expect(gatewayStale(out.dataAt, NOW)).toBe(true);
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
