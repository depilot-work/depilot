import { describe, it, expect } from "vitest";
import {
  referenceTick,
  referenceTickExact,
  midOffsetBps,
  spotOffsetBps,
  rangeOffReference,
  pairFeeds,
  feedStale,
  oracleReferenceFromStatus,
  sqrtPriceTick,
} from "./oracleReference";
import { getSqrtRatioAtTick } from "./planner/allocate";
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

// task_145 (the audit's M5): a verdict is taken the contract's way — truncated midpoint, unrounded
// reference, floored bps. The display figure (midOffsetBps) may round either way.
describe("rangeOffReference, as the contract measures it", () => {
  it("measures against the unrounded reference", () => {
    // Midpoint 10 against a reference of 0.4: 9.6 ticks ⇒ 9 bps floored, inside a 9 bps bound; against
    // the reference rounded to 0 it is 10 ticks ⇒ 10 bps, outside.
    expect(rangeOffReference(-50, 70, { tick: 0, tickExact: 0.4, maxMidOffsetBps: 9 })).toBeUndefined();
    expect(rangeOffReference(-50, 70, { tick: 0, maxMidOffsetBps: 9 })).toBe(10);
  });

  it("truncates the midpoint toward zero, as int24 division does", () => {
    // (−61 + 0) / 2 = −30.5 → −30 on chain (29.96 bps, floored 29), not −31 (30.95 → 30).
    expect(rangeOffReference(-61, 0, { tick: 0, maxMidOffsetBps: 29 })).toBeUndefined();
    expect(rangeOffReference(-61, 0, { tick: 0, maxMidOffsetBps: 28 })).toBe(29);
  });

  it("floors the distance: a hair past the bound in float is on it for the contract", () => {
    // 10 ticks is 10.004 bps; floored it is 10, which a 10 bps bound accepts.
    expect(midOffsetBps(-50, 70, 0)).toBeGreaterThan(10);
    expect(rangeOffReference(-50, 70, { tick: 0, maxMidOffsetBps: 10 })).toBeUndefined();
  });
});

describe("referenceTickExact", () => {
  it("is the unrounded tick referenceTick rounds", () => {
    const exact = referenceTickExact(usdc, weth)!;
    expect(Number.isInteger(exact)).toBe(false);
    expect(referenceTick(usdc, weth)).toBe(Math.round(exact));
  });
});

describe("sqrtPriceTick", () => {
  it("inverts getSqrtRatioAtTick to well under a tick", () => {
    for (const t of [-887_000, -60, 0, 1, 12_345]) expect(sqrtPriceTick(getSqrtRatioAtTick(t))!).toBeCloseTo(t, 3);
  });
  it("returns undefined for a pool at price zero", () => {
    expect(sqrtPriceTick(0n)).toBeUndefined();
  });
});

describe("feedStale — the oracle's age tests, as far as a separate block read can see them", () => {
  const now = 1_000_000n;
  it.each([
    ["fresh", { answer: 1n, updatedAt: now - 3600n }, false],
    ["exactly one heartbeat old", { answer: 1n, updatedAt: now - 3600n }, false],
    ["past the heartbeat", { answer: 1n, updatedAt: now - 3601n }, true],
    ["no timestamp", { answer: 1n, updatedAt: 0n }, true],
    // Used to pin `true`, copying the contract. Our block is read apart from the round, so a round
    // written between the two reads is "in the future" of it while being the freshest there is.
    ["a round newer than the block we read", { answer: 1n, updatedAt: now + 12n }, false],
  ])("%s", (_name, round, stale) => {
    expect(feedStale(round, 3600, now)).toBe(stale);
  });
  it("does not judge without chain time", () => {
    expect(feedStale({ answer: 1n, updatedAt: 0n }, 3600, undefined)).toBe(false);
  });
});

describe("oracleReferenceFromStatus", () => {
  const C0 = "0x00000000000000000000000000000000000000c0";
  const C1 = "0x00000000000000000000000000000000000000c1";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const status = {
    oracle: "0x00000000000000000000000000000000000000aa",
    maxDeviationBps: 100,
    maxSpotDeviationBps: 50,
    maxMidOffsetBps: 10,
    feeds: [
      { currency: C0, aggregator: "0x00000000000000000000000000000000000000a0", heartbeat: 86_400, feedDecimals: 8, tokenDecimals: 6 },
      { currency: C1.toUpperCase().replace("0X", "0x"), aggregator: "0x00000000000000000000000000000000000000a1", heartbeat: 3600, feedDecimals: 8, tokenDecimals: 18 },
    ],
  };
  const now = 2_000_000n;
  const fresh = [
    { answer: usdc.answer, updatedAt: now - 10n },
    { answer: weth.answer, updatedAt: now - 10n },
  ] as const;

  it("gives the same tick as referenceTick, plus the bounds, on fresh answers", () => {
    const ref = oracleReferenceFromStatus({ status, currency0: C0, currency1: C1, rounds: fresh, now });
    expect(ref).toMatchObject({ tick: referenceTick(usdc, weth), missing: [], stale: [], maxDeviationBps: 100, maxSpotDeviationBps: 50, maxMidOffsetBps: 10 });
  });

  it("lists a stale feed but still centres on its answer", () => {
    const ref = oracleReferenceFromStatus({ status, currency0: C0, currency1: C1, rounds: [fresh[0], { ...fresh[1], updatedAt: now - 3601n }], now });
    expect(ref.stale).toEqual([C1]);
    expect(ref.tick).toBe(referenceTick(usdc, weth));
  });

  it("has no reference for a feed that could not be read", () => {
    expect(oracleReferenceFromStatus({ status, currency0: C0, currency1: C1, rounds: [fresh[0], undefined], now }).tick).toBeUndefined();
  });

  // The hook used to keep a zero aggregator as a feed and then read it; the contract calls that no feed.
  it("treats a zero aggregator as missing", () => {
    const zeroed = { ...status, feeds: [status.feeds[0], { ...status.feeds[1], aggregator: ZERO }] };
    expect(pairFeeds(zeroed, C0, C1).missing).toEqual([C1]);
    const ref = oracleReferenceFromStatus({ status: zeroed, currency0: C0, currency1: C1, rounds: fresh, now });
    expect(ref.tick).toBeUndefined();
    expect(ref.missing).toEqual([C1]);
  });

  it("reports no oracle, and both currencies missing, for an unwired manager", () => {
    const ref = oracleReferenceFromStatus({ status: { ...status, oracle: ZERO }, currency0: C0, currency1: C1, rounds: fresh, now });
    expect(ref.oracle).toBeUndefined();
    expect(ref.tick).toBeUndefined();
    expect(ref.maxSpotDeviationBps).toBeUndefined();
    expect(ref.missing).toEqual([C0, C1]);
  });

  it("carries a null maxDeviationBps (the direct-read fallback) as absent", () => {
    expect(oracleReferenceFromStatus({ status: { ...status, maxDeviationBps: null }, currency0: C0, currency1: C1, rounds: fresh, now }).maxDeviationBps).toBeUndefined();
  });
});
