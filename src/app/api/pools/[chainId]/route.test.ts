import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryResult } from "@/lib/data/discover";
import type { PoolCandidate } from "@/lib/data/pools";

// task_157: one gateway timeout used to cache a 2-row Ethereum shelf for the hour and overwrite the
// cushion with it. The route now carries the last good snapshot's backfilled rows over.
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
const sub = [row("0x01", 100e6, "subgraph"), row("0x02", 2_783, "subgraph")];
const backfill = Array.from({ length: 7 }, (_, i) => row(`0x1${i}`, 50e6 - i, "gateway"));
const result = (pools: PoolCandidate[], extra: Partial<DiscoveryResult> = {}): DiscoveryResult => ({
  source: "subgraph",
  pools,
  tried: ["subgraph"],
  probes: [{ source: "subgraph", outcome: "ok", ms: 10 }],
  ...extra,
});
const call = async () => (await GET(new Request("http://x/api/pools/1"), { params: Promise.resolve({ chainId: "1" }) })).json();

beforeEach(() => {
  health.lines = [];
});

describe("/api/pools when the gateway backfill fails", () => {
  it("serves last cycle's backfilled rows instead of a shelf without them, and logs it durably", async () => {
    next.result = result([...sub, ...backfill]);
    expect((await call()).pools).toHaveLength(9);

    next.result = result(sub, { backfillFailed: "TimeoutError" });
    const body = await call();
    expect(body.pools).toHaveLength(9);
    expect(body.backfillFailed).toBeUndefined(); // off the wire, like probes
    const line = health.lines.map((l) => JSON.parse(l)).find((e) => e.evt === "discovery.tvl.backfill.failed");
    expect(line).toMatchObject({ key: "stable-pools,1", reason: "TimeoutError", carried: 7, kept: 9 });

    // The cushion was not made poorer: a second failed cycle still has the seven to carry.
    next.result = result(sub, { backfillFailed: "TimeoutError" });
    expect((await call()).pools).toHaveLength(9);
  });
});

describe("/api/pools when the gateway stands in for the subgraph (task_158)", () => {
  it("logs why, with the subgraph's outcome, even though the shelf is not empty", async () => {
    next.result = {
      source: "gateway",
      pools: [row("0x20", 209e3, "gateway")],
      tried: ["subgraph", "explore"],
      probes: [
        { source: "subgraph", outcome: "error", ms: 5002, detail: "TimeoutError" },
        { source: "explore", outcome: "ok", ms: 900 },
      ],
    } satisfies DiscoveryResult;
    const body = await (await GET(new Request("http://x/api/pools/8453"), { params: Promise.resolve({ chainId: "8453" }) })).json();
    expect(body.pools).toHaveLength(1);
    const line = health.lines.map((l) => JSON.parse(l)).find((e) => e.evt === "discovery.subgraph.fallback");
    expect(line).toMatchObject({ chainId: 8453, key: "stable-pools,8453", kept: 1 });
    expect(line.tried[0]).toMatchObject({ source: "subgraph", outcome: "error", detail: "TimeoutError" });
  });

  it("stays quiet when the subgraph answered", async () => {
    next.result = result([...sub, ...backfill]);
    await call();
    expect(health.lines.some((l) => JSON.parse(l).evt === "discovery.subgraph.fallback")).toBe(false);
  });
});

