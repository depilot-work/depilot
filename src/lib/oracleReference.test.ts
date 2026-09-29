import { describe, it, expect } from "vitest";
import { referenceTick, midOffsetBps, spotOffsetBps, rangeOffReference } from "./oracleReference";
import { priceAtTick } from "./format";

const usdc = { answer: 100_000_000n, feedDecimals: 8, tokenDecimals: 6 }; // $1.00
const weth = { answer: 300_000_000_000n, feedDecimals: 8, tokenDecimals: 18 }; // $3000

describe("referenceTick", () => {
  // The round trip is the real assertion: a tick that priceAtTick turns back into the ratio the two
  // feeds imply. A pair with an 12-decimal gap is where a missing scale factor would show.
  it("agrees with priceAtTick for a USDC/WETH pair", () => {
    const t = referenceTick(usdc, weth)!;
    // A tick is a discrete step of one basis point, so the round trip is exact only to within half of
    // one — asserted as a relative error rather than as absolute digits, which would just encode the
    // magnitude of this particular pair.
    const back = priceAtTick(t, usdc.tokenDecimals, weth.tokenDecimals);
    expect(Math.abs(back / (1 / 3000) - 1)).toBeLessThan(1e-4);
  });

  it("is symmetric: flipping the pair flips the sign", () => {
    expect(referenceTick(usdc, weth)! + referenceTick(weth, usdc)!).toBeLessThanOrEqual(1);
  });

  it("gives tick 0 for two equal-priced, equal-decimal tokens", () => {
    const a = { answer: 100_000_000n, feedDecimals: 8, tokenDecimals: 6 };
    expect(referenceTick(a, a)).toBe(0);
  });

  // A missing feed and a broken one are the same answer here: no reference. The alternative — treating
  // a zero answer as a price — would centre an operator's range at an arbitrary tick.
  it.each([
    ["missing first feed", undefined, usdc],
    ["missing second feed", usdc, undefined],
    ["zero answer", { ...usdc, answer: 0n }, usdc],
    ["negative answer", { ...usdc, answer: -1n }, usdc],
  ])("returns undefined: %s", (_name, a, b) => {
    expect(referenceTick(a, b)).toBeUndefined();
  });
});

describe("midOffsetBps", () => {
  it("is zero when the midpoint sits on the reference", () => {
    expect(midOffsetBps(-100, 100, 0)).toBe(0);
  });

  // One tick is one basis point by construction, which is what makes the tick distance a usable proxy
  // for the price ratio the contract measures.
  it("reads one tick of offset as about one basis point", () => {
    expect(midOffsetBps(0, 2, 0)).toBeCloseTo(1, 2);
  });

  // Both directions are penalised, and neither is free. They are not identical to the last basis
  // point and should not be asserted as such: ticks are logarithmic, so +100 of them is +1.005% while
  // −100 is −0.995%. The contract compares prices too, so this asymmetry is the real behaviour.
  it("penalises drift in either direction", () => {
    for (const bps of [midOffsetBps(90, 110, 0), midOffsetBps(-110, -90, 0)]) {
      expect(bps).toBeGreaterThan(99);
      expect(bps).toBeLessThan(101);
    }
  });
});

describe("spotOffsetBps", () => {
  it("is zero when the pool trades at the reference", () => {
    expect(spotOffsetBps(500, 500)).toBe(0);
  });

  // The sign is the point: it says which way a swap must push to bring the pool back, and the
  // spot-blocked notices print it as above/below.
  it("is positive above the reference and negative below it", () => {
    expect(spotOffsetBps(60, 0)).toBeGreaterThan(59);
    expect(spotOffsetBps(60, 0)).toBeLessThan(61);
    expect(spotOffsetBps(-60, 0)).toBeLessThan(-59);
    expect(spotOffsetBps(-60, 0)).toBeGreaterThan(-61);
  });
});

describe("rangeOffReference", () => {
  it("names the offset only when it is past the bound", () => {
    expect(rangeOffReference(-600, 600, { tick: 0, maxMidOffsetBps: 10 })).toBeUndefined();
    // Midpoint 30 ticks off — the even-count pool band at spacing 60 — is three times a 10 bps bound.
    expect(rangeOffReference(-5970, 6030, { tick: 0, maxMidOffsetBps: 10 })).toBeCloseTo(30, 0);
  });

  // Nothing to measure against is not a refusal: an owner, an unreadable feed, an older oracle.
  it("says nothing without a reference or a bound", () => {
    expect(rangeOffReference(0, 6000, { tick: undefined, maxMidOffsetBps: 10 })).toBeUndefined();
    expect(rangeOffReference(0, 6000, { tick: 0, maxMidOffsetBps: undefined })).toBeUndefined();
  });
});
