import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGatewayPoolAprs, gatewayCandidates, type GatewayPoolStat } from "./exploreGateway";
import { GATEWAY_STALE_MS } from "./gatewayPrices";
import { discoverPools } from "./discover";
import { loadPoolView } from "./poolView";
import { staleAprHint } from "@/lib/format";
import { probeDiscovery } from "@/lib/server/health";

// task_218: ExploreStats on Arbitrum froze at 2026-10-20 09:11:37Z and kept answering 200 with the
// same volumes. task_198 taught the prices to read the snapshot's clock; the shelf and the pool page
// kept printing a twelve-day-old APR (ETH/ARB 185.14 %) as today's. A snapshot over GATEWAY_STALE_MS
// gives TVL and no APR, and says so.

vi.mock("@/lib/server/tokenPrices", () => ({ tokenPricesUsd: async () => ({}) }));
vi.mock("@/lib/server/poolStateRpc", () => ({ canReadPoolState: () => false, loadPoolStateRpc: async () => null }));

const FROZEN_END = 1_792_487_497; // 2026-10-20T09:11:37Z, unix seconds
const NOW = Date.parse("2026-11-01T07:31:00Z");
const FRESH_END = Math.floor(NOW / 1000) - 1800;

// Real hookless USDC/USDT0 V4 pool (Unichain): its poolId lets the key be recovered.
const USDC = "0x078D782b760474a361dDA0AF3839290b0EF57AD6";
const USDT0 = "0x9151434b16b9763660705744891fA906F660EcC5";
const POOL_ID = "0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9";

const snapshot = (end: number | undefined): GatewayPoolStat[] => {
  const tok = (address: string, symbol: string) => ({
    address,
    symbol,
    price: { value: 1 },
    ...(end !== undefined ? { priceHistoryHour: { end } } : {}),
  });
  return [
    {
      id: POOL_ID,
      protocolVersion: "V4",
      feeTier: 100,
      hook: { address: "" },
      totalLiquidity: { value: 600_000 },
      volume1Day: { value: 1_000_000 },
      token0: tok(USDC, "USDC"),
      token1: tok(USDT0, "USDT0"),
    },
  ];
};

const respond = (pools: GatewayPoolStat[]) => vi.fn(async () => new Response(JSON.stringify({ stats: { poolStats: pools } }), { status: 200 }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("gatewayCandidates reads the snapshot's clock", () => {
  it("withholds the APR of a frozen snapshot, keeps TVL, and says since when", async () => {
    const [c] = await gatewayCandidates(130, snapshot(FROZEN_END), { now: NOW });
    expect(c.tvlUsd).toBe(600_000);
    expect(c.aprPct).toBeUndefined();
    expect(c.aprWindowDays).toBeUndefined();
    expect(c.aprStale).toBe(true);
    expect(c.dataAt).toBe(FROZEN_END * 1000);
  });

  it("prints the APR of a fresh snapshot exactly as before", async () => {
    const [c] = await gatewayCandidates(130, snapshot(FRESH_END), { now: NOW });
    // 1e6 × 100/1e6 = 100 a day over 600k → 6.0833 %
    expect(c.aprPct).toBeCloseTo((100 / 600_000) * 365 * 100, 6);
    expect(c.aprWindowDays).toBe(1);
    expect(c.aprStale).toBeUndefined();
  });

  it("treats an answer with no clock as current (other shapes), and the threshold edge as fresh", async () => {
    expect((await gatewayCandidates(130, snapshot(undefined), { now: NOW }))[0].aprPct).toBeDefined();
    const edge = Math.floor((NOW - GATEWAY_STALE_MS) / 1000) + 60;
    expect((await gatewayCandidates(130, snapshot(edge), { now: NOW }))[0].aprStale).toBeUndefined();
  });
});

describe("fetchGatewayPoolAprs — the pool page's map", () => {
  it("withholds the APR of a frozen snapshot and keeps TVL", async () => {
    vi.stubGlobal("fetch", respond(snapshot(FROZEN_END)));
    const g = (await fetchGatewayPoolAprs(42161, NOW))[POOL_ID];
    expect(g).toMatchObject({ tvlUsd: 600_000, aprStale: true, dataAt: FROZEN_END * 1000 });
    expect(g.aprPct).toBeUndefined();
  });

  it("answers a fresh snapshot as before", async () => {
    vi.stubGlobal("fetch", respond(snapshot(FRESH_END)));
    const g = (await fetchGatewayPoolAprs(42161, NOW))[POOL_ID];
    expect(g.aprPct).toBeGreaterThan(0);
    expect(g.aprStale).toBeUndefined();
  });
});

describe("discoverPools carries the clock to the wire", () => {
  it("puts dataAt and aprStale on a frozen ExploreStats answer", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.stubGlobal("fetch", respond(snapshot(FROZEN_END)));
    const r = await discoverPools(42161, { stableOnly: false });
    expect(r.source).toBe("gateway");
    expect(r.dataAt).toBe(FROZEN_END * 1000);
    expect(r.aprStale).toBe(true);
    expect(r.pools[0].aprPct).toBeUndefined();
  });

  it("a fresh answer has a clock and no aprStale", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.stubGlobal("fetch", respond(snapshot(FRESH_END)));
    const r = await discoverPools(42161, { stableOnly: false });
    expect(r.dataAt).toBe(FRESH_END * 1000);
    expect(r.aprStale).toBeUndefined();
    expect(r.pools[0].aprPct).toBeGreaterThan(0);
  });
});

describe("loadPoolView names why the APR is a dash", () => {
  const deps = (aprs: Record<string, object>) => ({
    loadPool: async () => null,
    loadGatewayAprs: async () => aprs,
    loadGatewayPool: async () => null,
    reserveOn: () => false,
  });

  it("aprStaleSince when the map withheld it", async () => {
    const view = await loadPoolView(42161, POOL_ID, deps({ [POOL_ID]: { tvlUsd: 1, aprStale: true, dataAt: FROZEN_END * 1000 } }));
    expect(view.apr).toBeUndefined();
    expect(view.aprStaleSince).toBe(FROZEN_END * 1000);
  });

  it("nothing when the map has an APR", async () => {
    const view = await loadPoolView(42161, POOL_ID, deps({ [POOL_ID]: { tvlUsd: 1, aprPct: 5 } }));
    expect(view.apr?.pct).toBe(5);
    expect(view.aprStaleSince).toBeUndefined();
  });
});

describe("staleAprHint", () => {
  it("names the snapshot's time, or none when unknown", () => {
    expect(staleAprHint(FROZEN_END * 1000)).toBe("Uniswap data has not updated since 2026-10-20 09:11 UTC — APR hidden until it does");
    expect(staleAprHint(undefined)).toBe("Uniswap data has not updated — APR hidden until it does");
  });
});

describe("probeDiscovery says how old the gateway's data is", () => {
  const body = (extra: object) => vi.fn(async () => new Response(JSON.stringify({ pools: [{}], source: "gateway", updatedAt: NOW - 15 * 60_000, ...extra }), { status: 200 }));

  it("stays green (critical: the shelf is there) and names the frozen snapshot", async () => {
    const out = await probeDiscovery(42161, { fetchImpl: body({ dataAt: FROZEN_END * 1000, stale: true }) as unknown as typeof fetch, now: () => NOW });
    expect(out.ok).toBe(true);
    expect(out.critical).toBe(true);
    expect(out.detail).toContain("gateway data 286.3 h old (2026-10-20T09:11:37.000Z), APR withheld");
  });

  it("a fresh snapshot reads its age without the warning", async () => {
    const out = await probeDiscovery(42161, { fetchImpl: body({ dataAt: NOW - 1_800_000 }) as unknown as typeof fetch, now: () => NOW });
    expect(out.detail).toMatch(/gateway data 0\.5 h old$/);
  });
});
