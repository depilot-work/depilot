import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { readChain, type MonitorClient } from "./collect.js";
import { counted, firstDelayMs, formatCounter, gate, newCounter, nextDelayMs, pacedFetch } from "./pace.js";

const tick = () => new Promise((r) => setTimeout(r, 1));

// task_176: the cycle used to be a one-second burst of ~75 calls on a key shared with the site's own
// RPC probe. These pin down the two properties that take the burst apart: a bound on calls in flight,
// and a spacing between call starts.
describe("gate", () => {
  it("never holds more than `concurrency` in flight", async () => {
    const run = gate({ concurrency: 3, rps: 0 });
    let inFlight = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        run(async () => {
          peak = Math.max(peak, ++inFlight);
          await tick();
          inFlight--;
        }),
      ),
    );
    expect(peak).toBe(3);
  });

  it("spaces starts by 1000/rps, including callers that arrive in the same instant", async () => {
    const slept: number[] = [];
    const run = gate({ concurrency: 100, rps: 10 }, async (ms) => {
      slept.push(ms);
    });
    await Promise.all(Array.from({ length: 5 }, () => run(async () => undefined)));
    // The first goes now; each later one has reserved a slot 100 ms after the one before.
    expect(slept).toHaveLength(4);
    slept.forEach((ms, i) => expect(ms).toBeGreaterThanOrEqual((i + 1) * 100 - 5));
  });

  it("releases the slot when the call throws", async () => {
    const run = gate({ concurrency: 1, rps: 0 });
    await expect(run(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(run(async () => 7)).resolves.toBe(7);
  });
});

describe("counters", () => {
  it("pacedFetch counts every HTTP request and every 429 among them", async () => {
    const c = newCounter();
    const statuses = [429, 200, 429, 200];
    const slept: number[] = [];
    const f = pacedFetch(gate({ concurrency: 2, rps: 0 }), c, (async () => new Response("{}", { status: statuses.shift() })) as typeof fetch, {
      sleep: async (ms) => void slept.push(ms),
    });
    expect((await f("https://rpc.example")).status).toBe(200);
    expect((await f("https://rpc.example")).status).toBe(200);
    expect(c).toMatchObject({ http: 4, throttled: 2 });
    expect(slept).toEqual([1000, 1000]);
  });

  // The 429 a provider really sends carries a JSON-RPC body (public Base: code -32011; QuickNode: -32007),
  // and viem's own retry reads the code, not the status — it gave up on the first refusal.
  it("pacedFetch retries a JSON-bodied 429 with backoff, honours Retry-After, then gives up", async () => {
    const c = newCounter();
    const slept: number[] = [];
    const limited = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message: "request limit reached" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "3" },
      })) as typeof fetch;
    const f = pacedFetch(gate({ concurrency: 1, rps: 0 }), c, limited, { retries: 2, baseDelayMs: 1000, sleep: async (ms) => void slept.push(ms) });
    expect((await f("https://rpc.example")).status).toBe(429);
    expect(c).toMatchObject({ http: 3, throttled: 3 });
    expect(slept).toEqual([3000, 3000]);

    const slept2: number[] = [];
    const plain = (async () => new Response("", { status: 429 })) as typeof fetch;
    await pacedFetch(gate({ concurrency: 1, rps: 0 }), newCounter(), plain, { retries: 3, sleep: async (ms) => void slept2.push(ms) })("https://x");
    expect(slept2).toEqual([1000, 2000, 4000]);
  });

  it("counted counts logical calls and the ones that failed after retries", async () => {
    const c = newCounter();
    const client = counted(
      {
        getBlockNumber: async () => 1n,
        getBlock: async () => ({ timestamp: 1n }),
        getLogs: async () => [],
        readContract: async () => Promise.reject(new Error("HTTP 429")),
      },
      c,
    );
    await client.getBlockNumber();
    await client.getBlock();
    await client.getLogs({});
    await expect(client.readContract({})).rejects.toThrow();
    expect(c).toMatchObject({ calls: 4, failed: 1 });
    expect(formatCounter(42161, { calls: 75, http: 78, throttled: 3, failed: 0 })).toBe("42161 75 calls · 78 http · 3×429 · 0 failed");
  });
});

describe("schedule jitter", () => {
  it("delays the first cycle by a random share of the start window", () => {
    expect(firstDelayMs(60, () => 0)).toBe(0);
    expect(firstDelayMs(60, () => 0.5)).toBe(30_000);
    expect(firstDelayMs(60, () => 0.999)).toBeLessThan(60_000);
    expect(firstDelayMs(-5, () => 0.5)).toBe(0);
  });

  it("spreads intervals ±jitter around INTERVAL instead of repeating it exactly", () => {
    expect(nextDelayMs(300, 1000, 0.1, () => 0)).toBe(270_000 - 1000);
    expect(nextDelayMs(300, 1000, 0.1, () => 1)).toBe(330_000 - 1000);
    expect(nextDelayMs(300, 1000, 0.1, () => 0.5)).toBe(300_000 - 1000);
    const seen = new Set(Array.from({ length: 20 }, () => nextDelayMs(300, 0, 0.1)));
    expect(seen.size).toBeGreaterThan(1);
    // Floor kept from before: a cycle that overran never re-runs back to back.
    expect(nextDelayMs(300, 400_000, 0.1, () => 0.5)).toBe(10_000);
    // A silly jitter is clamped rather than producing negative intervals.
    expect(nextDelayMs(300, 0, 5, () => 0)).toBe(150_000);
  });
});

describe("readChain under the gate", () => {
  it("keeps concurrent readContract calls at the limit with 21 managers and 7 aggregators", async () => {
    const LIMIT = 4;
    const run = gate({ concurrency: LIMIT, rps: 0 });
    let inFlight = 0;
    let peak = 0;
    let calls = 0;
    const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
    const managers = Array.from({ length: 21 }, (_, i) => addr(0x1000 + i));
    const aggregators = Array.from({ length: 7 }, (_, i) => addr(0x2000 + i));
    const feeds = aggregators.map((aggregator, i) => ({ currency: addr(0x3000 + i), aggregator, heartbeat: 86400n, feedDecimals: 8, tokenDecimals: 18 }));

    const answer = (fn: string): unknown => {
      if (fn === "managerConfig") return { oracleType: 0n, managed: [], extra: [] };
      if (fn === "positions") return [];
      if (fn === "oracleStatus")
        return {
          oracle: addr(0x4000),
          maxDeviationBps: 100,
          maxSpotDeviationBps: 100,
          maxMidOffsetBps: 100,
          sequencerUptimeFeed: "0x0000000000000000000000000000000000000000",
          sequencerGracePeriod: 0,
          feeds,
        };
      return [1n, 100_000_000n, 0n, 1n, 1n]; // latestRoundData
    };
    // What the monitor's transport does: every request through the gate.
    const client: MonitorClient = {
      getBlockNumber: async () => 1n,
      getBlock: () => run(async () => ({ timestamp: 1n })),
      getLogs: async () => [],
      readContract: (args) =>
        run(async () => {
          calls++;
          peak = Math.max(peak, ++inFlight);
          await tick();
          inFlight--;
          return answer((args as { functionName: string }).functionName);
        }),
    };

    const r = await readChain(client, 42161, "Arbitrum", managers);
    expect(r.snaps).toHaveLength(21);
    expect(calls).toBe(21 * 3 + 7);
    expect(peak).toBeLessThanOrEqual(LIMIT);
  });
});
