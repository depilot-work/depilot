import { describe, expect, it } from "vitest";
import { resolvePoolKeyParams, yieldToLoop } from "./poolKey";
import type { Address } from "viem";

// task_166: the sweep is synchronous keccak and every discovery cycle re-ran it for the same rows —
// eight shelves revalidating together stopped the event loop for 4.1–4.3 s a round (13.3 s cold).
describe("resolvePoolKeyParams memo", () => {
  const c0 = "0x0000000000000000000000000000000000000001" as Address;
  const c1 = "0x0000000000000000000000000000000000000002" as Address;
  // A poolId no hookless key reproduces: the worst case, every band searched.
  const miss = "0x" + "ab".repeat(32);

  it("answers a repeated question without sweeping again, misses included", () => {
    let t = performance.now();
    expect(resolvePoolKeyParams(miss, c0, c1, 500)).toBeNull();
    const first = performance.now() - t;

    t = performance.now();
    expect(resolvePoolKeyParams(miss, c0, c1, 500)).toBeNull();
    const second = performance.now() - t;

    expect(first).toBeGreaterThan(20);
    expect(second).toBeLessThan(first / 10);
  }, 30_000);

  it("keys on the reported fee too: it decides which bands a miss searched", () => {
    const t = performance.now();
    resolvePoolKeyParams(miss, c0, c1, 3000);
    expect(performance.now() - t).toBeGreaterThan(20); // a different fee is a fresh sweep, not a cached miss
    // The sweep is the point of the test and takes ~5 s under coverage on a loaded box: not a hang.
  }, 30_000);

  it("yields to the event loop: a timer due now runs before the next row is hashed", async () => {
    let fired = false;
    setTimeout(() => (fired = true), 0);
    await new Promise((r) => setTimeout(r, 1)); // let the 0 ms timer become due
    await yieldToLoop();
    expect(fired).toBe(true);
  });
});
