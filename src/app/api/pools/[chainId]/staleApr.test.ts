import { describe, expect, it, vi } from "vitest";
import type { DiscoveryResult } from "@/lib/data/discover";
import type { PoolCandidate } from "@/lib/data/pools";
import { GATEWAY_STALE_MS, withholdStaleApr } from "@/lib/data/gatewayPrices";

// task_221: discovery withholds APR on a snapshot older than GATEWAY_STALE_MS, but its answer is
// cached for an hour, while `stale` was decided on the request's clock. A snapshot that crossed the
// threshold inside that hour went out as `stale: true` WITH `aprPct` — the "temporarily unavailable"
// banner over a frozen APR. The route now withholds on the request's clock too.

vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
vi.mock("@/lib/server/healthLog", () => ({ logHealthLine: () => {} }));
const next = vi.hoisted(() => ({ result: undefined as unknown, fail: false }));
vi.mock("@/lib/data/discover", async (orig) => ({
  ...(await orig<typeof import("@/lib/data/discover")>()),
  discoverPools: async () => {
    if (next.fail) throw new Error("explore gateway 503");
    return next.result;
  },
}));

const { GET } = await import("./route");

const HOUR = 3_600_000;
const row = (id: string, dataAt: number | undefined) =>
  ({
    poolId: id,
    currency0: "0x01",
    currency1: "0x02",
    fee: 100,
    tickSpacing: 1,
    hooks: "0x00",
    tvlUsd: 1e6,
    aprPct: 12.5,
    aprWindowDays: 1,
    ...(dataAt !== undefined ? { dataAt } : {}),
    source: "gateway",
  }) as unknown as PoolCandidate;
const answer = (dataAt: number | undefined): DiscoveryResult => ({
  source: "gateway",
  pools: [row("0xa1", dataAt), row("0xa2", dataAt)],
  tried: ["explore"],
  probes: [{ source: "explore", outcome: "ok", ms: 100 }],
  ...(dataAt !== undefined ? { dataAt } : {}),
});

describe("withholdStaleApr (task_221)", () => {
  const now = Date.parse("2026-11-02T12:00:00Z");

  it("strips APR from every row and marks the answer when the snapshot is past the threshold", () => {
    const out = withholdStaleApr(answer(now - 3.2 * HOUR), now);
    expect(out.aprStale).toBe(true);
    expect(out.pools).toHaveLength(2);
    for (const p of out.pools) {
      expect(p).not.toHaveProperty("aprPct");
      expect(p).not.toHaveProperty("aprWindowDays");
      expect(p.aprStale).toBe(true);
      expect(p.tvlUsd).toBe(1e6);
      expect(p.dataAt).toBe(now - 3.2 * HOUR);
    }
  });

  it("leaves a fresh answer untouched", () => {
    const input = answer(now - 1 * HOUR);
    expect(withholdStaleApr(input, now)).toBe(input);
    expect(input.pools[0].aprPct).toBe(12.5);
  });

  it("leaves an answer without its own clock untouched (on-chain, subgraph)", () => {
    const input = answer(undefined);
    expect(withholdStaleApr(input, now)).toBe(input);
  });

  it("uses the same threshold as gatewayStale", () => {
    expect(withholdStaleApr(answer(now - GATEWAY_STALE_MS), now).aprStale).toBeUndefined();
    expect(withholdStaleApr(answer(now - GATEWAY_STALE_MS - 1), now).aprStale).toBe(true);
  });
});

describe("/api/pools decides APR on the request's clock (task_221)", () => {
  const get = async () =>
    (await GET(new Request("http://x/api/pools/42161?stableOnly=false"), { params: Promise.resolve({ chainId: "42161" }) })).json();

  it("a cached discovery whose snapshot went stale since: stale, aprStale, no APR", async () => {
    next.fail = false;
    // Discovery ran when the snapshot was 2.5 h old (APR kept); the request comes at 3.2 h.
    next.result = answer(Date.now() - 3.2 * HOUR);
    const body = await get();
    expect(body.stale).toBe(true);
    expect(body.aprStale).toBe(true);
    for (const p of body.pools) {
      expect(p).not.toHaveProperty("aprPct");
      expect(p.aprStale).toBe(true);
    }
  });

  it("a fresh snapshot keeps its APR and is not stale", async () => {
    next.fail = false;
    next.result = answer(Date.now() - 1 * HOUR);
    const body = await get();
    expect(body).not.toHaveProperty("stale");
    expect(body).not.toHaveProperty("aprStale");
    expect(body.pools[0].aprPct).toBe(12.5);
  });

  it("the lastGood fallback with a stale snapshot withholds APR too", async () => {
    next.fail = false;
    next.result = answer(Date.now() - 3.2 * HOUR);
    await get();
    next.fail = true;
    const body = await get();
    expect(body.stale).toBe(true);
    expect(body.aprStale).toBe(true);
    for (const p of body.pools) expect(p).not.toHaveProperty("aprPct");
  });

  it("the lastGood fallback with a fresh snapshot keeps APR (stale = upstream down)", async () => {
    next.fail = false;
    next.result = answer(Date.now() - 1 * HOUR);
    await get();
    next.fail = true;
    const body = await get();
    expect(body.stale).toBe(true);
    expect(body).not.toHaveProperty("aprStale");
    expect(body.pools[0].aprPct).toBe(12.5);
  });
});
