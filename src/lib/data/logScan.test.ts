import { describe, it, expect, vi } from "vitest";
import { scanLogRange } from "./logScan";

// The behaviour this module exists to guarantee. The three call sites used to each have their own
// copy of this loop; the one in operators.ts aborted the whole scan on the first failing span, which
// is how a single transient RPC error could blank a manager's operator list.

const ok = (...logs: unknown[]) => vi.fn(async () => logs);

describe("scanLogRange", () => {
  it("issues one query when the range fits in a chunk", async () => {
    const query = ok("a", "b");
    const out = await scanLogRange(query, { from: 0n, latest: 500n, chunk: 10_000n });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(0n, 500n);
    expect(out).toEqual({ logs: ["a", "b"], truncated: false });
  });

  it("chunks a wide range into spans that cover it exactly, without overlap", async () => {
    const spans: Array<[bigint, bigint]> = [];
    const query = vi.fn(async (lo: bigint, hi: bigint) => {
      spans.push([lo, hi]);
      return [];
    });
    await scanLogRange(query, { from: 0n, latest: 25n, chunk: 10n });
    expect(spans).toEqual([
      [0n, 9n],
      [10n, 19n],
      [20n, 25n],
    ]);
  });

  it("keeps logs in block order even though spans run concurrently", async () => {
    // Make the early spans resolve last: without ordered reassembly the output would be reversed.
    const query = vi.fn(async (lo: bigint) => {
      await new Promise((r) => setTimeout(r, Number(30n - lo)));
      return [`log@${lo}`];
    });
    const out = await scanLogRange(query, { from: 0n, latest: 25n, chunk: 10n, concurrency: 6 });
    expect(out.logs).toEqual(["log@0", "log@10", "log@20"]);
  });

  it("tries the full range first only when asked, and falls back to chunking when it is rejected", async () => {
    const query = vi.fn(async (lo: bigint, hi: bigint) => {
      if (lo === 0n && hi === 25n) throw new Error("range too wide");
      return [`log@${lo}`];
    });
    const out = await scanLogRange(query, { from: 0n, latest: 25n, chunk: 10n, tryFullRange: true });
    expect(query).toHaveBeenNthCalledWith(1, 0n, 25n); // the attempt
    expect(out.logs).toEqual(["log@0", "log@10", "log@20"]);
    expect(out.truncated).toBe(false);
  });

  it("does not attempt the full range by default", async () => {
    const query = vi.fn(async () => []);
    await scanLogRange(query, { from: 0n, latest: 25n, chunk: 10n });
    expect(query).not.toHaveBeenCalledWith(0n, 25n);
  });

  it("retries a failing span once and keeps its logs when the retry succeeds", async () => {
    let failed = false;
    const query = vi.fn(async (lo: bigint) => {
      if (lo === 10n && !failed) {
        failed = true;
        throw new Error("transient");
      }
      return [`log@${lo}`];
    });
    const out = await scanLogRange(query, { from: 0n, latest: 25n, chunk: 10n });
    expect(out.logs).toEqual(["log@0", "log@10", "log@20"]);
    expect(out.truncated).toBe(false);
  });

  // The regression that motivated this module.
  it("skips a span that fails twice and still returns the rest, flagged truncated", async () => {
    const query = vi.fn(async (lo: bigint) => {
      if (lo === 10n) throw new Error("persistent");
      return [`log@${lo}`];
    });
    const out = await scanLogRange(query, { from: 0n, latest: 25n, chunk: 10n });
    expect(out.logs).toEqual(["log@0", "log@20"]);
    expect(out.truncated).toBe(true);
  });

  it("stops at maxChunks and reports truncated", async () => {
    const query = vi.fn(async (lo: bigint) => [`log@${lo}`]);
    const out = await scanLogRange(query, { from: 0n, latest: 100n, chunk: 10n, maxChunks: 2 });
    expect(out.logs).toEqual(["log@0", "log@10"]);
    expect(out.truncated).toBe(true);
  });

  it("propagates a failure of the single small-range query (nothing to fall back to)", async () => {
    const query = vi.fn(async () => {
      throw new Error("rpc down");
    });
    await expect(scanLogRange(query, { from: 0n, latest: 5n, chunk: 10n })).rejects.toThrow("rpc down");
  });
});
