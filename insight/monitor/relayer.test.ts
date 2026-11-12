import { describe, expect, it } from "vitest";
import { POSITION_KINDS, step, type Open } from "./alerts.js";
import { readRelayer, relayerConditions, relayerObserved, RELAYER_DOWN_KEY } from "./relayer.js";

const snap = (capacity: number, status = capacity < 1 ? "empty" : capacity < 5 ? "low" : "ok") => ({
  address: "0xRelayer",
  updatedAt: 1,
  chains: [{ chainId: 8453, name: "Base", balance: "0.001", capacity, status }],
});

describe("relayer in the monitor (task_249)", () => {
  it("is an ops kind — WatchDog, not the positions chat", () => {
    expect(POSITION_KINDS.has("relayer")).toBe(false);
  });

  it("fires below 5 creations with the address to top up, clears at 7, holds in between", () => {
    const now = 1_000;
    let open: Open = {};
    const run = (capacity: number, t: number) => {
      const s = step(open, relayerConditions(snap(capacity), { downDwellSec: 900 }), relayerObserved(true), t, 6 * 3600, 900);
      open = s.next;
      return s;
    };
    expect(run(6, now).fired).toHaveLength(0); // in the band, never opens
    const fired = run(4, now + 60).fired;
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ key: "relayer:8453:low", kind: "relayer", text: expect.stringMatching(/Base.*4 созданий.*0xRelayer/) });
    expect(run(6, now + 120).resolved).toHaveLength(0); // hysteresis: still open
    run(8, now + 180);
    expect(run(8, now + 180 + 901).resolved).toHaveLength(1);
  });

  it("paused and unavailable chains, and a relayer that does not answer", () => {
    const c = relayerConditions({ address: "0x", updatedAt: 1, chains: [{ chainId: 42161, name: "Arbitrum", balance: "1", capacity: 100, status: "paused" }, { chainId: 130, name: "Unichain", balance: "0", capacity: 0, status: "unavailable" }] }, { downDwellSec: 900 });
    expect(c.map((x) => x.key).sort()).toEqual(["relayer:130:unavailable", "relayer:42161:paused"]);
    const down = relayerConditions({ error: "fetch failed" }, { downDwellSec: 900 });
    expect(down).toEqual([expect.objectContaining({ key: RELAYER_DOWN_KEY, dwellSec: 900 })]);
  });

  it("a silent relayer does not resolve its chains' alerts", () => {
    expect(relayerObserved(false)("relayer:8453:low")).toBe(false);
    expect(relayerObserved(false)(RELAYER_DOWN_KEY)).toBe(true);
    expect(relayerObserved(true)("relayer:8453:low")).toBe(true);
  });

  it("readRelayer: the snapshot or a URL-free error", async () => {
    const ok = await readRelayer("http://r", (async () => new Response(JSON.stringify(snap(9)), { status: 200 })) as typeof fetch);
    expect(ok).toMatchObject({ chains: [{ capacity: 9 }] });
    const bad = await readRelayer("http://r", (async () => {
      throw new Error("connect ECONNREFUSED http://lp_relayer_prod:8790/status");
    }) as typeof fetch);
    expect(bad).toEqual({ error: expect.not.stringMatching(/lp_relayer_prod/) });
    expect(await readRelayer("http://r", (async () => new Response("x", { status: 503 })) as typeof fetch)).toEqual({ error: "HTTP 503" });
  });
});
