import { describe, it, expect } from "vitest";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import { fmtAmount, stableToUsd, fmtUsd, fmtBps, fmtFeePct, fmtAprWindow, aprWindowSuffix, fmtPoolSharePct, fmtPrice, shortAddr, fmtDate, fmtAge, tickFromSqrtPriceX96, inRange } from "./format";

const Q96 = 1n << 96n;

describe("fmtUsd", () => {
  it.each([
    [5, "$5.00"],
    [999, "$999.00"],
    [1_000, "$1.00k"],
    [1_500, "$1.50k"],
    [2_500_000, "$2.50M"],
    [0, "$0.00"],
    // task_125: the magnitudes a real all-time volume reaches, and the ones only a broken index does.
    [9_280_240_000, "$9.28B"],
    [5.15e13, "$51.5T"],
    [-5.15e13, "−$51.5T"],
    [-1_500, "−$1.50k"],
    [-0.5, "−$0.50"],
  ])("%d → %s", (n, out) => expect(fmtUsd(n)).toBe(out));

  it("never prints the sign after the dollar", () => {
    expect(fmtUsd(-51535231691181.54)).not.toContain("$-");
  });
});

describe("fmtAmount — trailing-zero trim + dp clamp", () => {
  it.each([
    [1_500_000n, 6, 4, "1.5"],
    [1_000_000n, 6, 4, "1"],
    [1_234_567n, 6, 4, "1.2345"],
    [0n, 6, 4, "0"],
    [1_000_000_000_000_000_000n, 18, 4, "1"],
  ])("(%s,%d) → %s", (raw, dec, frac, out) => expect(fmtAmount(raw, dec, frac)).toBe(out));
});

describe("fmtAmount — a non-zero amount never renders as a bare 0", () => {
  it.each([
    // The bug: 0.008412684918770929 ETH in the idle chip's 2dp slot rendered "0" (task 044).
    [8_412_684_918_770_929n, 18, 2, "0.0084"],
    [8_412_684_918_770_929n, 18, 4, "0.0084"], // already visible at 4dp — no extension, same answer
    [8_412_684_918_770_929n, 18, 6, "0.008412"], // a wider request is still honoured
    // Two significant digits, wherever they start.
    [84_120_000_000_000n, 18, 2, "0.000084"],
    [1_000_000_000_000n, 18, 2, "0.000001"], // one significant digit is all there is
    [1_234n, 8, 4, "0.000012"], // 0.00001234 WBTC
    [12_345n, 8, 4, "0.0001"], // 0.00012345 WBTC — visible at 4dp, not extended
    // Truncation is preserved inside the extension: 0.00899 must not become "0.009".
    [8_999_900_000_000_000n, 18, 2, "0.0089"],
    // The dust floor: 1e-8 is the last magnitude that shows; below it "0" is the honest answer.
    [10_000_000_000n, 18, 2, "0.00000001"],
    [1_000_000_000n, 18, 2, "0"],
    [1n, 18, 4, "0"],
    // A visible integer part is never extended — otherwise 2dp would print 1234.00004 in full.
    [1_234_000_040_000_000_000_000n, 18, 2, "1234"],
    // Sub-cent stable dust is now visible too (same fix, 6-decimal token).
    [1_000n, 6, 2, "0.001"],
    // formatUnits emits "-0" for a small negative; the int guard must still match.
    [-8_412_684_918_770_929n, 18, 2, "-0.0084"],
  ])("(%s,%d,%d) → %s", (raw, dec, frac, out) => expect(fmtAmount(raw, dec, frac)).toBe(out));

  it("stays a plain decimal that Number() can parse", () => {
    expect(Number(fmtAmount(8_412_684_918_770_929n, 18, 2))).toBeCloseTo(0.0084, 6);
    expect(Number(fmtAmount(50_750_000n, 6, 2))).toBe(50.75);
  });
});

describe("fmtAge — compact time-since", () => {
  const now = 1_000_000_000;
  it("formats sub-minute, minutes, hours, and days", () => {
    expect(fmtAge(now - 30, now)).toBe("just now");
    expect(fmtAge(now - 42 * 60, now)).toBe("42m");
    expect(fmtAge(now - (5 * 3600 + 12 * 60), now)).toBe("5h 12m");
    expect(fmtAge(now - (3 * 86400 + 4 * 3600), now)).toBe("3d 4h");
  });
  it("clamps a future timestamp to 'just now'", () => {
    expect(fmtAge(now + 500, now)).toBe("just now");
  });
});

describe("stableToUsd ($1 par)", () => {
  it.each([
    [1_000_000n, 6, 1],
    [1_500_000n, 6, 1.5],
    [0n, 6, 0],
    [1_000_000_000_000_000_000n, 18, 1],
  ])("(%s,%d) → %d", (raw, dec, out) => expect(stableToUsd(raw, dec)).toBe(out));
});

describe("fmtPrice — token1-per-token0 readout", () => {
  it.each([
    // A stable pair needs all four decimals: 2dp would render every bound as "1.00".
    [0.9985, "0.9985"],
    [1, "1.0000"],
    [999.9, "999.9000"],
    // Past a thousand, fractions of a cent are noise.
    [1000, "1,000"],
    [1_234_567, "1,234,567"],
    [0, "0.0000"],
  ])("%d → %s", (v, out) => expect(fmtPrice(v)).toBe(out));

  it("shows an em dash rather than NaN for an unusable price", () => {
    expect(fmtPrice(NaN)).toBe("—");
    expect(fmtPrice(Infinity)).toBe("—");
  });
});

describe("fmtBps", () => {
  it.each([
    [100, "1%"],
    [50, "0.50%"],
    [1_000, "10%"],
    [25, "0.25%"],
  ])("%d → %s", (bps, out) => expect(fmtBps(bps)).toBe(out));
});

describe("fmtFeePct — V4 fee tier → aligned percent", () => {
  it.each([
    [100, "0.0100%"],
    [500, "0.0500%"],
    [5, "0.0005%"],
    [18, "0.0018%"],
    [3000, "0.3000%"],
  ])("%d → %s", (fee, out) => expect(fmtFeePct(fee)).toBe(out));
});

describe("fmtAprWindow — APR with the window it averages", () => {
  it("suffixes a multi-day window", () => expect(fmtAprWindow(1.8349, 7)).toBe("1.83% APR · 7d"));
  it("spells a one-day window 24h", () => expect(fmtAprWindow(12.5, 1)).toBe("12.50% APR · 24h"));
  it("reports the real window, not the one requested", () => expect(fmtAprWindow(4, 3)).toBe("4.00% APR · 3d"));
  it("omits the suffix when the window is unknown", () => expect(fmtAprWindow(4)).toBe("4.00% APR"));
  // A zero-day window is meaningless rather than "instantaneous" — drop it instead of printing "0d".
  it("omits the suffix on a zero window", () => expect(fmtAprWindow(4, 0)).toBe("4.00% APR"));
  it("shows a dash when there is no APR at all", () => expect(fmtAprWindow(undefined, 7)).toBe("— APR"));
  it("renders a zero APR as a number, not a dash", () => expect(fmtAprWindow(0, 1)).toBe("0.00% APR · 24h"));
});

// The tail on its own, for surfaces whose label already says "APR" — without it the pool page reads
// "Fee APR: 4.11% APR · 24h".
describe("aprWindowSuffix", () => {
  it("spells a one-day window 24h, matching fmtAprWindow", () => expect(aprWindowSuffix(1)).toBe(" · 24h"));
  it("spells a multi-day window in days", () => expect(aprWindowSuffix(14)).toBe(" · 14d"));
  it("is empty when there is no window", () => expect(aprWindowSuffix()).toBe(""));
  it("is empty on a zero window", () => expect(aprWindowSuffix(0)).toBe(""));
  it("agrees with fmtAprWindow on every window it renders", () =>
    [1, 3, 7, 14].forEach((d) => expect(fmtAprWindow(4, d)).toBe(`4.00% APR${aprWindowSuffix(d)}`)));
});

describe("fmtPoolSharePct", () => {
  it("renders a normal share to two decimals", () => expect(fmtPoolSharePct(12.345)).toBe("12.35%"));
  it("keeps a tiny share visible instead of rounding it to 0.00%", () =>
    expect(fmtPoolSharePct(0.0004)).toBe("<0.01%"));
  it("shows an exact zero as zero", () => expect(fmtPoolSharePct(0)).toBe("0%"));
  it("shows an em dash when there is no share to state", () => expect(fmtPoolSharePct(undefined)).toBe("—"));
});

describe("shortAddr", () => {
  const a = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
  it("default 6/4", () => expect(shortAddr(a)).toBe("0xA0b8…eB48"));
  it("custom lead/tail", () => expect(shortAddr(a, 4, 6)).toBe("0xA0…06eB48"));
});

describe("fmtDate (unix seconds → YYYY-MM-DD)", () => {
  it.each([
    [0, "1970-01-01"],
    [1_700_000_000, "2023-11-14"],
  ])("%d → %s", (ts, out) => expect(fmtDate(ts)).toBe(out));
});

describe("tickFromSqrtPriceX96", () => {
  it("1:1 price (2^96) → tick 0", () => expect(tickFromSqrtPriceX96(Q96)).toBe(0));
  it("zero sqrtPrice → 0 (guard)", () => expect(tickFromSqrtPriceX96(0n)).toBe(0));
  it("higher sqrtPrice → higher tick", () => {
    expect(tickFromSqrtPriceX96(Q96 * 2n)).toBeGreaterThan(0);
    expect(tickFromSqrtPriceX96(Q96 / 2n)).toBeLessThan(0);
  });
  // The audit's M9: the float log landed a tick low on about half the exact boundaries — and a
  // boundary is where "in range" flips. The pool's own `slot0.tick` is the floor, exactly.
  it("matches slot0.tick exactly on and around tick boundaries", () => {
    const ticks = [-887272, -276324, -200001, -1, 0, 1, 60, 12345, 276324, 887271];
    for (let t = -300; t <= 300; t++) ticks.push(t * 997);
    for (const t of ticks) {
      const at = getSqrtRatioAtTick(t);
      expect(tickFromSqrtPriceX96(at)).toBe(t);
      if (t > -887272) expect(tickFromSqrtPriceX96(at - 1n)).toBe(t - 1);
      if (t < 887272) expect(tickFromSqrtPriceX96(getSqrtRatioAtTick(t + 1) - 1n)).toBe(t);
    }
  });
  it("inRange flips exactly at the lower boundary", () => {
    const at = getSqrtRatioAtTick(-60);
    expect(inRange({ sqrtPriceX96: at, tickLower: -60, tickUpper: 60 })).toBe(true);
    expect(inRange({ sqrtPriceX96: at - 1n, tickLower: -60, tickUpper: 60 })).toBe(false);
  });
});

describe("inRange — [tickLower, tickUpper)", () => {
  it("in range", () => expect(inRange({ sqrtPriceX96: Q96, tickLower: -10, tickUpper: 10 })).toBe(true));
  it("below range", () => expect(inRange({ sqrtPriceX96: Q96, tickLower: 5, tickUpper: 10 })).toBe(false));
  it("upper bound is exclusive", () => expect(inRange({ sqrtPriceX96: Q96, tickLower: -10, tickUpper: 0 })).toBe(false));
  it("zero sqrtPrice → not in range", () => expect(inRange({ sqrtPriceX96: 0n, tickLower: -10, tickUpper: 10 })).toBe(false));
});
