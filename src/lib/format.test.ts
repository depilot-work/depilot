import { describe, it, expect } from "vitest";
import { fmtAmount, stableToUsd, fmtUsd, fmtBps, fmtFeePct, fmtAprWindow, fmtPoolSharePct, fmtPrice, shortAddr, fmtDate, fmtAge, tickFromSqrtPriceX96, inRange } from "./format";

const Q96 = 1n << 96n;

describe("fmtUsd", () => {
  it.each([
    [5, "$5.00"],
    [999, "$999.00"],
    [1_000, "$1.00k"],
    [1_500, "$1.50k"],
    [2_500_000, "$2.50M"],
    [0, "$0.00"],
  ])("%d → %s", (n, out) => expect(fmtUsd(n)).toBe(out));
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
});

describe("inRange — [tickLower, tickUpper)", () => {
  it("in range", () => expect(inRange({ sqrtPriceX96: Q96, tickLower: -10, tickUpper: 10 })).toBe(true));
  it("below range", () => expect(inRange({ sqrtPriceX96: Q96, tickLower: 5, tickUpper: 10 })).toBe(false));
  it("upper bound is exclusive", () => expect(inRange({ sqrtPriceX96: Q96, tickLower: -10, tickUpper: 0 })).toBe(false));
  it("zero sqrtPrice → not in range", () => expect(inRange({ sqrtPriceX96: 0n, tickLower: -10, tickUpper: 10 })).toBe(false));
});
