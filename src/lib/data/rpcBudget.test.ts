import { describe, it, expect, vi, afterEach } from "vitest";
import { RpcBudget, isRateLimited } from "./rpcBudget";

// The module-level budget is disabled in tests (RPC_BUDGET_RPS=0 in vitest.setup.ts) so scan suites
// stay fast and deterministic. Everything here builds its own instance instead, and anything that
// depends on the token bucket uses fake timers — mocking Date.now is the only way to make a bucket
// deterministic.

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

afterEach(() => vi.useRealTimers());

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("RpcBudget.run", () => {
  it("never exceeds the in-flight cap", async () => {
    const budget = new RpcBudget({ rate: 1000, burst: 1000, maxInFlight: 3 });
    let live = 0;
    let peak = 0;
    const gates = Array.from({ length: 10 }, () => deferred());

    const runs = gates.map((g, i) =>
      budget.run(async () => {
        live++;
        peak = Math.max(peak, live);
        await g.promise;
        live--;
        return i;
      }),
    );

    await flush();
    expect(peak).toBe(3);
    gates.forEach((g) => g.resolve());
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(budget.stats().inFlight).toBe(0);
  });

  it("holds the cap across two concurrent maps on one budget", async () => {
    // The actual bug: the cap used to be per scan, so three concurrent scans each got their own.
    const budget = new RpcBudget({ rate: 1000, burst: 1000, maxInFlight: 4 });
    let live = 0;
    let peak = 0;
    const task = async () => {
      live++;
      peak = Math.max(peak, live);
      await flush();
      live--;
    };

    await Promise.all([
      budget.map(Array.from({ length: 12 }), () => budget.run(task), 6),
      budget.map(Array.from({ length: 12 }), () => budget.run(task), 6),
    ]);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("releases the permit when the task rejects", async () => {
    const budget = new RpcBudget({ rate: 1000, burst: 1000, maxInFlight: 1 });
    await expect(budget.run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(budget.stats().inFlight).toBe(0);
    // The next call must not hang behind a leaked permit.
    await expect(budget.run(async () => "ok")).resolves.toBe("ok");
  });

  it("paces issuance once the burst is spent", async () => {
    vi.useFakeTimers();
    const budget = new RpcBudget({ rate: 10, burst: 2, maxInFlight: 10 });
    let done = 0;
    const all = Promise.all(Array.from({ length: 5 }, () => budget.run(async () => { done++; })));

    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(2); // the burst, and no more

    await vi.advanceTimersByTimeAsync(100); // one token at 10/s
    expect(done).toBe(3);

    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(5);
    await all;
  });

  it("rate 0 disables pacing and schedules no timers", async () => {
    vi.useFakeTimers();
    const budget = new RpcBudget({ rate: 0, burst: 1, maxInFlight: 1 });
    let done = 0;
    await Promise.all(Array.from({ length: 50 }, () => budget.run(async () => { done++; })));
    expect(done).toBe(50);
    expect(vi.getTimerCount()).toBe(0);
    expect(budget.stats().inFlight).toBe(0);
  });
});

describe("RpcBudget.penalize", () => {
  it("spends the bucket and halves the rate, then recovers", async () => {
    vi.useFakeTimers();
    const budget = new RpcBudget({ rate: 10, burst: 5, maxInFlight: 10 });
    budget.penalize();
    expect(budget.stats().penalized).toBe(true);
    expect(budget.stats().tokens).toBe(0);

    let done = 0;
    const all = Promise.all(Array.from({ length: 2 }, () => budget.run(async () => { done++; })));
    // At the halved rate a token takes 200 ms, not 100.
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(0);
    await vi.advanceTimersByTimeAsync(150);
    expect(done).toBe(1);

    // Cooldown over: full rate again.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(budget.stats().penalized).toBe(false);
    await all;
    expect(done).toBe(2);
  });
});

describe("RpcBudget.map", () => {
  it("returns results in input order however they complete", async () => {
    const budget = new RpcBudget({ rate: 0 });
    const delays = [40, 5, 30, 0, 20];
    const out = await budget.map(delays, async (ms, i) => {
      await new Promise((r) => setTimeout(r, ms));
      return i;
    });
    expect(out).toEqual([0, 1, 2, 3, 4]);
  });

  it("respects localLimit", async () => {
    const budget = new RpcBudget({ rate: 0 });
    let live = 0;
    let peak = 0;
    await budget.map(Array.from({ length: 20 }), async () => {
      live++;
      peak = Math.max(peak, live);
      await flush();
      live--;
    }, 3);
    expect(peak).toBe(3);
  });

  it("takes no permit of its own, so a callback may call run", async () => {
    // This is the invariant logScan depends on: map(ranges, span => run(query)) must not deadlock.
    const budget = new RpcBudget({ rate: 1000, burst: 1000, maxInFlight: 2 });
    const out = await budget.map([1, 2, 3, 4, 5], (n) => budget.run(async () => n * 2), 4);
    expect(out).toEqual([2, 4, 6, 8, 10]);
  });

  it("handles an empty list without spawning workers", async () => {
    const budget = new RpcBudget({ rate: 0 });
    expect(await budget.map([], async () => 1)).toEqual([]);
  });
});

describe("isRateLimited", () => {
  it("recognises the shapes a provider actually pushes back with", () => {
    expect(isRateLimited({ status: 429 })).toBe(true);
    expect(isRateLimited({ status: 413 })).toBe(true);
    expect(isRateLimited({ code: 429 })).toBe(true);
    expect(isRateLimited(new Error("HTTP 429: Too Many Requests"))).toBe(true);
    expect(isRateLimited({ message: "rate limit exceeded" })).toBe(true);
  });

  it("does not treat an ordinary failure as push-back", () => {
    // Penalising on every error would halve the rate for a bad address or a decode failure.
    expect(isRateLimited(new Error("execution reverted"))).toBe(false);
    expect(isRateLimited({ status: 500 })).toBe(false);
    expect(isRateLimited(undefined)).toBe(false);
    expect(isRateLimited("429")).toBe(false); // a bare string is not an error object
  });
});
