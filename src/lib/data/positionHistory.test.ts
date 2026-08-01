import { describe, expect, it } from "vitest";
import { parseUnits } from "viem";
import { blockAtTime, impermanentLoss, impermanentLossDetail } from "@/lib/data/positionHistory";
import type { HistoryClient } from "@/lib/data/positionHistory";

describe("impermanentLoss", () => {
  it("returns 0 when the position still holds the entry basket at unchanged prices", () => {
    const il = impermanentLoss({
      entry0: parseUnits("1000", 6),
      entry1: parseUnits("1", 18),
      now0: parseUnits("1000", 6),
      now1: parseUnits("1", 18),
      dec0: 6,
      dec1: 18,
      price0: 1,
      price1: 3000,
    });
    expect(il).toBeCloseTo(0, 6);
  });

  it("is negative when the LP value trails holding the deposited tokens", () => {
    // Entry: 1000 USDC + 1 WETH. Now (after price move) LP rebalanced to more USDC, less WETH.
    const il = impermanentLoss({
      entry0: parseUnits("1000", 6),
      entry1: parseUnits("1", 18),
      now0: parseUnits("1200", 6),
      now1: parseUnits("0.9", 18),
      dec0: 6,
      dec1: 18,
      price0: 1,
      price1: 3000, // WETH pumped, LP holds less of it than HODL
    });
    // HODL now = 1000 + 3000 = 4000; LP now = 1200 + 2700 = 3900 → −2.5%.
    expect(il).toBeCloseTo(3900 / 4000 - 1, 6);
    expect(il! < 0).toBe(true);
  });

  it("is undefined without both prices", () => {
    expect(
      impermanentLoss({ entry0: 1n, entry1: 1n, now0: 1n, now1: 1n, dec0: 6, dec1: 18, price0: 1, price1: undefined }),
    ).toBeUndefined();
  });

  it("is undefined when the entry basket has no value", () => {
    expect(
      impermanentLoss({ entry0: 0n, entry1: 0n, now0: 1n, now1: 1n, dec0: 6, dec1: 18, price0: 1, price1: 3000 }),
    ).toBeUndefined();
  });
});

describe("impermanentLossDetail — the dollar sides the ratio is made of", () => {
  // Entry 1000 USDC + 1 WETH; now 1200 USDC + 0.9 WETH at $1 / $3000.
  const args = {
    entry0: parseUnits("1000", 6),
    entry1: parseUnits("1", 18),
    now0: parseUnits("1200", 6),
    now1: parseUnits("0.9", 18),
    dec0: 6,
    dec1: 18,
    price0: 1,
    price1: 3000,
  };

  it("reports both sides and their signed difference", () => {
    const d = impermanentLossDetail(args)!;
    expect(d.hodlUsd).toBeCloseTo(4000, 6);
    expect(d.lpUsd).toBeCloseTo(3900, 6);
    expect(d.deltaUsd).toBeCloseTo(-100, 6);
    expect(d.pct).toBeCloseTo(3900 / 4000 - 1, 10);
  });

  it("keeps deltaUsd and pct consistent with each other", () => {
    const d = impermanentLossDetail(args)!;
    expect(d.deltaUsd / d.hodlUsd).toBeCloseTo(d.pct, 10);
  });

  it("is positive when divergence helped", () => {
    const d = impermanentLossDetail({ ...args, now0: parseUnits("1500", 6) })!;
    expect(d.deltaUsd).toBeGreaterThan(0);
    expect(d.pct).toBeGreaterThan(0);
  });

  // Delegation must be behaviour-preserving: the ratio path is what the card already renders.
  it("agrees with impermanentLoss on every guard and value", () => {
    const cases = [
      args,
      { ...args, price1: undefined },
      { ...args, price0: undefined },
      { ...args, entry0: 0n, entry1: 0n },
      { ...args, now0: 0n, now1: 0n },
    ];
    for (const c of cases) expect(impermanentLoss(c)).toBe(impermanentLossDetail(c)?.pct);
  });

  it("refuses on the same conditions as the ratio", () => {
    expect(impermanentLossDetail({ ...args, price1: undefined })).toBeUndefined();
    expect(impermanentLossDetail({ ...args, entry0: 0n, entry1: 0n })).toBeUndefined();
  });
});

// A chain whose blocks are exactly `spacing` seconds apart, starting at `genesis`. Counts the calls,
// because the point of the interpolation is how FEW of them there are — this used to be ~25 strictly
// sequential round-trips before the log scan could even begin.
function fakeChain(spacing: bigint, genesis = 1_600_000_000n) {
  let calls = 0;
  const client = {
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
      calls += 1;
      return { timestamp: genesis + blockNumber * spacing };
    },
  } as unknown as HistoryClient;
  return { client, calls: () => calls, tsOf: (b: bigint) => genesis + b * spacing };
}

describe("blockAtTime — smallest block whose timestamp >= target", () => {
  it("finds the exact block on a regular chain", async () => {
    const c = fakeChain(12n);
    const want = 18_000_000n;
    expect(await blockAtTime(c.client, c.tsOf(want), 24_000_000n)).toBe(want);
  });

  it("rounds UP to the next block when the target falls between two", async () => {
    const c = fakeChain(12n);
    // One second after block 500's timestamp → block 501 is the first at-or-after.
    expect(await blockAtTime(c.client, c.tsOf(500n) + 1n, 1_000n)).toBe(501n);
  });

  it("costs far fewer calls than a binary search over the same range", async () => {
    const c = fakeChain(12n);
    await blockAtTime(c.client, c.tsOf(18_000_000n), 24_000_000n);
    // log2(24e6) ~= 24.5, so a binary search needs ~25 probes. Interpolation lands in a handful.
    expect(c.calls()).toBeLessThan(10);
  });

  it("clamps to the ends rather than probing outside them", async () => {
    const c = fakeChain(12n);
    expect(await blockAtTime(c.client, 0n, 1_000n)).toBe(0n); // before genesis
    expect(await blockAtTime(c.client, c.tsOf(9_999n), 1_000n)).toBe(1_000n); // after head
  });

  it("never returns below minBlock — no position predates the factory", async () => {
    const c = fakeChain(12n);
    const factory = 5_000n;
    expect(await blockAtTime(c.client, c.tsOf(100n), 10_000n, factory)).toBe(factory);
    expect(await blockAtTime(c.client, c.tsOf(7_500n), 10_000n, factory)).toBe(7_500n);
  });

  it("still terminates when block times are wildly irregular", async () => {
    // Long stalls then bursts: interpolation guesses badly here and must fall back cleanly.
    let calls = 0;
    const stamps = (b: bigint) => (b < 900n ? 1_000n + b : 1_000n + 900n + (b - 900n) * 1_000n);
    const client = {
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
        calls += 1;
        if (calls > 200) throw new Error("did not converge");
        return { timestamp: stamps(blockNumber) };
      },
    } as unknown as HistoryClient;
    const got = await blockAtTime(client, stamps(950n), 1_000n);
    expect(got).toBe(950n);
  });

  it("handles a degenerate range where every block shares a timestamp", async () => {
    const c = fakeChain(0n); // tHi === tLo → interpolation is undefined, must use the midpoint
    expect(await blockAtTime(c.client, c.tsOf(0n), 1_000n)).toBe(0n);
  });
});
