import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryResult } from "@/lib/data/discover";
import type { PoolCandidate } from "@/lib/data/pools";

// The route around discoverPools: what it logs durably and what it caches.
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
const health = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/server/healthLog", () => ({ logHealthLine: (l: string) => health.lines.push(l) }));
const next = vi.hoisted(() => ({ result: undefined as unknown }));
vi.mock("@/lib/data/discover", async (orig) => ({
  ...(await orig<typeof import("@/lib/data/discover")>()),
  discoverPools: async () => next.result,
}));

const { GET } = await import("./route");

const row = (id: string, tvlUsd: number, source: "subgraph" | "gateway") =>
  ({ poolId: id, currency0: "0x01", currency1: "0x02", fee: 100, tickSpacing: 1, hooks: "0x00", tvlUsd, source }) as unknown as PoolCandidate;

beforeEach(() => {
  health.lines = [];
});

describe("/api/pools with the subgraph in reserve (task_189)", () => {
  const reserve = (pools: PoolCandidate[]): DiscoveryResult => ({
    source: "subgraph",
    pools,
    tried: ["explore", "topV4", "subgraph"],
    probes: [
      { source: "explore", outcome: "error", ms: 900, detail: "explore gateway 503" },
      { source: "topV4", outcome: "empty", ms: 300 },
      { source: "subgraph", outcome: "ok", ms: 700 },
    ],
  });
  const gateway = (pools: PoolCandidate[]): DiscoveryResult => ({
    source: "gateway",
    pools,
    tried: ["explore"],
    probes: [{ source: "explore", outcome: "ok", ms: 900 }],
  });
  const base = async () => (await GET(new Request("http://x/api/pools/8453"), { params: Promise.resolve({ chainId: "8453" }) })).json();
  const eight = Array.from({ length: 8 }, (_, i) => row(`0x8${i}`, 1e6 - i, "subgraph"));
  const two = [row("0x90", 295e3, "gateway"), row("0x91", 20e3, "gateway")];
  const reserveLines = () => health.lines.map((l) => JSON.parse(l)).filter((e) => e.evt === "discovery.reserve.served");

  it("logs, durably, when the reserve served the shelf — with how the gateway answered", async () => {
    next.result = reserve(eight);
    const body = await base();
    expect(body.source).toBe("subgraph");
    expect(reserveLines().at(-1)).toMatchObject({ chainId: 8453, key: "stable-pools,8453", kept: 8 });
    expect(reserveLines().at(-1).tried[0]).toMatchObject({ source: "explore", outcome: "error" });
  });

  it("stays quiet when the gateway answered", async () => {
    next.result = gateway(two);
    await base();
    expect(reserveLines()).toHaveLength(0);
  });

  it("serves a fresh gateway shelf even when the last one came from the richer reserve — no carry", async () => {
    next.result = reserve(eight);
    await base();
    next.result = gateway(two);
    const body = await base();
    expect(body.source).toBe("gateway");
    expect(body.pools).toHaveLength(2);
    expect(body).not.toHaveProperty("carriedFrom");
  });
});
