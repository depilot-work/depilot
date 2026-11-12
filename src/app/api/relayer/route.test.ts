import { describe, expect, it, vi } from "vitest";

const next = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock("@/lib/server/relayerSnapshot", () => ({ fetchRelayerSnapshot: async () => next.snapshot }));

const { GET } = await import("./route");

describe("/api/relayer (task_250)", () => {
  it("serves the parsed snapshot with an edge-cacheable header", async () => {
    next.snapshot = { address: "0x1111111111111111111111111111111111111111", updatedAt: 1, chains: [] };
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=120");
    expect(await res.json()).toEqual(next.snapshot);
  });

  it("answers 503 with a short cache when there is no snapshot", async () => {
    next.snapshot = null;
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toContain("max-age=30");
  });
});
