import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGatewayPoolAprs, gatewayCandidates, withholdStaleFacts, type GatewayPoolStat } from "./exploreGateway";
import { GATEWAY_STALE_MS } from "./gatewayPrices";
import { discoverPools } from "./discover";
import { loadPoolView } from "./poolView";
import { staleAprHint } from "@/lib/format";
import { probeDiscovery } from "@/lib/server/health";

// task_218: ExploreStats on Arbitrum froze at 2026-10-20 09:11:37Z and kept answering 200 with the
// same volumes; the shelf and the pool page printed a twelve-day-old APR (ETH/ARB 185.14 %) as today's.
// An answer over GATEWAY_STALE_MS gives TVL and no APR, and says so.
// task_222: data.v2 has no clock. `dataAt` is when the answer arrived; what goes stale now is an answer
// the cache keeps serving while the service does not answer, and the rule is applied on the read clock.

vi.mock("@/lib/server/tokenPrices", () => ({ tokenPricesUsd: async () => ({}) }));
vi.mock("@/lib/server/poolStateRpc", () => ({ canReadPoolState: () => false, loadPoolStateRpc: async () => null }));

const FROZEN_AT = 1_792_487_497_000; // 2026-10-20T09:11:37Z
const NOW = Date.parse("2026-11-01T07:31:00Z");
const FRESH_AT = NOW - 1_800_000;

// Real hookless USDC/USDT0 V4 pool (Unichain): (USDC, USDT0, 100, 1, hooks=0) hashes to POOL_ID.
const USDC = "0x078D782b760474a361dDA0AF3839290b0EF57AD6";
const USDT0 = "0x9151434b16b9763660705744891fA906F660EcC5";
const POOL_ID = "0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9";

const listing: GatewayPoolStat[] = [
  {
    pool: {
      poolId: POOL_ID,
      protocolVersion: "PROTOCOL_VERSION_V4",
      feeTier: 100,
      tickSpacing: 1,
      hookAddress: "0x0000000000000000000000000000000000000000",
      token0: { address: USDC, symbol: "USDC", decimals: 6 },
      token1: { address: USDT0, symbol: "USDT0", decimals: 6 },
    },
    stats: { tvl: 600_000, volume1d: 1_000_000, apr: 6.08 },
  },
];

const respond = (pools: GatewayPoolStat[]) => vi.fn(async () => new Response(JSON.stringify({ pools, page: {} }), { status: 200 }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("gatewayCandidates judges the answer's time", () => {
  it("withholds the APR of an answer held past the threshold, keeps TVL, and says since when", async () => {
    const [c] = await gatewayCandidates(130, listing, { now: NOW, dataAt: FROZEN_AT });
    expect(c.tvlUsd).toBe(600_000);
    expect(c.aprPct).toBeUndefined();
    expect(c.aprWindowDays).toBeUndefined();
    expect(c.aprStale).toBe(true);
    expect(c.dataAt).toBe(FROZEN_AT);
  });

  it("prints the service's APR for a fresh answer", async () => {
    const [c] = await gatewayCandidates(130, listing, { now: NOW, dataAt: FRESH_AT });
    expect(c.aprPct).toBe(6.08);
    expect(c.aprWindowDays).toBe(1);
    expect(c.aprStale).toBeUndefined();
  });

  it("treats an answer with no time as current, and the threshold edge as fresh", async () => {
    expect((await gatewayCandidates(130, listing, { now: NOW }))[0].aprPct).toBeDefined();
    expect((await gatewayCandidates(130, listing, { now: NOW, dataAt: NOW - GATEWAY_STALE_MS + 60_000 }))[0].aprStale).toBeUndefined();
  });
});

describe("fetchGatewayPoolAprs — the pool page's map", () => {
  it("a fresh map carries its time and its APRs", async () => {
    vi.stubGlobal("fetch", respond(listing));
    const g = (await fetchGatewayPoolAprs(42161, NOW))[POOL_ID];
    expect(g).toMatchObject({ tvlUsd: 600_000, aprPct: 6.08, dataAt: NOW });
    expect(g.aprStale).toBeUndefined();
  });

  it("the same map, held past the threshold, loses its APRs and keeps TVL", async () => {
    vi.stubGlobal("fetch", respond(listing));
    const map = await fetchGatewayPoolAprs(42161, FROZEN_AT);
    const g = withholdStaleFacts(map, NOW)[POOL_ID];
    expect(g).toMatchObject({ tvlUsd: 600_000, aprStale: true, dataAt: FROZEN_AT });
    expect(g.aprPct).toBeUndefined();
    // Fresh on the read clock: untouched.
    expect(withholdStaleFacts(map, FROZEN_AT + 60_000)[POOL_ID].aprPct).toBe(6.08);
  });
});

describe("discoverPools carries the clock to the wire", () => {
  it("a fresh answer is stamped with its arrival and has no aprStale", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.stubGlobal("fetch", respond(listing));
    const r = await discoverPools(42161, { stableOnly: false });
    expect(r.source).toBe("gateway");
    expect(r.dataAt).toBe(NOW);
    expect(r.aprStale).toBeUndefined();
    expect(r.pools[0].aprPct).toBe(6.08);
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
    const view = await loadPoolView(42161, POOL_ID, deps({ [POOL_ID]: { tvlUsd: 1, aprStale: true, dataAt: FROZEN_AT } }));
    expect(view.apr).toBeUndefined();
    expect(view.aprStaleSince).toBe(FROZEN_AT);
  });

  it("aprStaleSince when the cache serves a map from before the service stopped answering", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const view = await loadPoolView(42161, POOL_ID, deps({ [POOL_ID]: { tvlUsd: 1, aprPct: 5, dataAt: FROZEN_AT } }));
    expect(view.apr).toBeUndefined();
    expect(view.aprStaleSince).toBe(FROZEN_AT);
  });

  it("does not print an old per-pool record's APR either", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const old = { poolId: POOL_ID, currency0: USDC, currency1: USDT0, hooks: "0x0000000000000000000000000000000000000000", aprPct: 9, days: [], dataAt: FROZEN_AT };
    const view = await loadPoolView(42161, POOL_ID, { ...deps({ [POOL_ID]: { tvlUsd: 1, aprPct: 5, dataAt: FROZEN_AT } }), loadGatewayPool: async () => old as never });
    expect(view.apr).toBeUndefined();
    const fresh = await loadPoolView(42161, POOL_ID, { ...deps({}), loadGatewayPool: async () => ({ ...old, dataAt: NOW - 60_000 }) as never });
    expect(fresh.apr?.pct).toBe(9);
  });

  it("nothing when the map has an APR", async () => {
    const view = await loadPoolView(42161, POOL_ID, deps({ [POOL_ID]: { tvlUsd: 1, aprPct: 5 } }));
    expect(view.apr?.pct).toBe(5);
    expect(view.aprStaleSince).toBeUndefined();
  });
});

describe("staleAprHint", () => {
  it("names the snapshot's time, or none when unknown", () => {
    expect(staleAprHint(FROZEN_AT)).toBe("Uniswap data has not updated since 2026-10-20 09:11 UTC — APR hidden until it does");
    expect(staleAprHint(undefined)).toBe("Uniswap data has not updated — APR hidden until it does");
  });
});

describe("probeDiscovery says how old the gateway's data is", () => {
  const body = (extra: object) => vi.fn(async () => new Response(JSON.stringify({ pools: [{}], source: "gateway", updatedAt: NOW - 15 * 60_000, ...extra }), { status: 200 }));

  it("stays green (critical: the shelf is there) and names the frozen snapshot", async () => {
    const out = await probeDiscovery(42161, { fetchImpl: body({ dataAt: FROZEN_AT, stale: true }) as unknown as typeof fetch, now: () => NOW });
    expect(out.ok).toBe(true);
    expect(out.critical).toBe(true);
    expect(out.detail).toContain("gateway data 286.3 h old (2026-10-20T09:11:37.000Z), APR withheld");
  });

  it("a fresh snapshot reads its age without the warning", async () => {
    const out = await probeDiscovery(42161, { fetchImpl: body({ dataAt: NOW - 1_800_000 }) as unknown as typeof fetch, now: () => NOW });
    expect(out.detail).toMatch(/gateway data 0\.5 h old$/);
  });
});
