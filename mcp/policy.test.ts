import { describe, it, expect } from "vitest";
import type { Address } from "viem";
import type { ChainConfig } from "./config.js";
import { maxSpendByToken, PolicyError, PolicyGuard, sumSpendByToken } from "./policy.js";

// The guard between the model and gas. Everything here is default-deny: the questions are whether it
// refuses what it should, and — just as important — whether it refuses with a `reason` the agent can
// act on rather than a generic throw.

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;
const WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1" as Address;

const chain = (over: Partial<ChainConfig> = {}): ChainConfig => ({
  chainId: 42161,
  execute: true,
  managers: [{ address: MANAGER, type: "volatile" }],
  policy: {
    maxOpsPerHour: 20,
    maxLegsPerCall: 8,
    defaultSlippageBps: 50,
    maxAmountPerTx: {},
    requireSimulate: true,
  },
  intentTtlBlocks: 200,
  ...over,
});

const reasonOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof PolicyError) return e.reason;
    return `not-a-policy-error: ${(e as Error).message}`;
  }
  return "no-throw";
};

describe("requireManager", () => {
  it("accepts a whitelisted manager, case-insensitively", () => {
    const g = new PolicyGuard(chain());
    expect(g.requireManager(MANAGER.toUpperCase()).type).toBe("volatile");
  });

  it("refuses anything not in the config — the whitelist IS the trust boundary", () => {
    const g = new PolicyGuard(chain());
    expect(reasonOf(() => g.requireManager("0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"))).toBe(
      "manager_not_whitelisted",
    );
  });

  it("refuses when the chain has no managers at all", () => {
    const g = new PolicyGuard(chain({ managers: [] }));
    expect(reasonOf(() => g.requireManager(MANAGER))).toBe("manager_not_whitelisted");
  });
});

describe("requireExecuteEnabled", () => {
  it("refuses on a propose-only chain", () => {
    const g = new PolicyGuard(chain({ execute: false }));
    expect(reasonOf(() => g.requireExecuteEnabled())).toBe("execute_disabled");
  });

  it("permits when the operator turned it on", () => {
    expect(() => new PolicyGuard(chain()).requireExecuteEnabled()).not.toThrow();
  });
});

describe("requireChain", () => {
  it("catches an intent carried over from another chain", () => {
    const g = new PolicyGuard(chain());
    expect(reasonOf(() => g.requireChain(1))).toBe("wrong_chain");
    expect(() => g.requireChain(42161)).not.toThrow();
  });
});

describe("requireLegCount", () => {
  it("refuses zero legs and more than the configured maximum", () => {
    const g = new PolicyGuard(chain());
    expect(reasonOf(() => g.requireLegCount(0))).toBe("no_legs");
    expect(reasonOf(() => g.requireLegCount(9))).toBe("too_many_legs");
    expect(() => g.requireLegCount(8)).not.toThrow();
  });
});

describe("requireAmountsWithinCap", () => {
  it("refuses a token over its cap", () => {
    const g = new PolicyGuard(chain({ policy: { ...chain().policy, maxAmountPerTx: { [USDC.toLowerCase()]: "1000000" } } }));
    expect(reasonOf(() => g.requireAmountsWithinCap(new Map([[USDC, 1_000_001n]])))).toBe("amount_exceeds_cap");
  });

  it("permits exactly the cap — the limit is inclusive", () => {
    const g = new PolicyGuard(chain({ policy: { ...chain().policy, maxAmountPerTx: { [USDC.toLowerCase()]: "1000000" } } }));
    expect(() => g.requireAmountsWithinCap(new Map([[USDC, 1_000_000n]]))).not.toThrow();
  });

  it("matches the cap key case-insensitively", () => {
    // Config keys are documented as lower-cased; a checksummed address from viem must still be capped.
    const g = new PolicyGuard(chain({ policy: { ...chain().policy, maxAmountPerTx: { [USDC.toLowerCase()]: "5" } } }));
    expect(reasonOf(() => g.requireAmountsWithinCap(new Map([[USDC, 6n]])))).toBe("amount_exceeds_cap");
  });

  it("lets an uncapped token through — and that is the documented meaning of an empty map", () => {
    // Not a hole to fix here: `maxAmountPerTx` is opt-in, which is why the setup tool now surfaces
    // `uncappedTokens` and the skill says an empty map means no amount limit.
    const g = new PolicyGuard(chain());
    expect(() => g.requireAmountsWithinCap(new Map([[USDC, 10n ** 30n]]))).not.toThrow();
  });
});

describe("requireRateLimit", () => {
  it("refuses once the hour's budget is spent", () => {
    const g = new PolicyGuard(chain({ policy: { ...chain().policy, maxOpsPerHour: 2 } }));
    const t = 1_000_000_000_000;
    g.recordOp(t);
    g.recordOp(t + 1);
    expect(reasonOf(() => g.requireRateLimit(t + 2))).toBe("rate_limited");
  });

  it("is a rolling window, not a bucket that never drains", () => {
    const g = new PolicyGuard(chain({ policy: { ...chain().policy, maxOpsPerHour: 1 } }));
    const t = 1_000_000_000_000;
    g.recordOp(t);
    expect(reasonOf(() => g.requireRateLimit(t + 1))).toBe("rate_limited");
    // One hour and a millisecond later the old op has aged out.
    expect(() => g.requireRateLimit(t + 3_600_001)).not.toThrow();
  });

  it("counts ops recorded before a send, which is what makes a failed broadcast safe", () => {
    // write.ts records the op BEFORE writeContract precisely so a transaction that reached the node
    // but failed on the response still consumes budget. Pin that the guard counts it.
    const g = new PolicyGuard(chain({ policy: { ...chain().policy, maxOpsPerHour: 1 } }));
    const t = 1_000_000_000_000;
    g.recordOp(t); // recorded, then the send throws
    expect(reasonOf(() => g.requireRateLimit(t + 5))).toBe("rate_limited");
  });
});

describe("sumSpendByToken", () => {
  const leg = (over: Partial<Parameters<typeof sumSpendByToken>[0][number]> = {}) => ({
    currency0: USDC,
    currency1: WETH,
    amount0: 100n,
    amount1: 200n,
    zeroForOne: true,
    swapAmountIn: 0n,
    ...over,
  });

  it("adds the pre-swap input to the side actually being sold", () => {
    const spend = sumSpendByToken([leg({ zeroForOne: true, swapAmountIn: 50n })]);
    expect(spend.get(USDC.toLowerCase())).toBe(150n);
    expect(spend.get(WETH.toLowerCase())).toBe(200n);
  });

  it("charges the other side when the swap direction flips", () => {
    const spend = sumSpendByToken([leg({ zeroForOne: false, swapAmountIn: 50n })]);
    expect(spend.get(USDC.toLowerCase())).toBe(100n);
    expect(spend.get(WETH.toLowerCase())).toBe(250n);
  });

  it("totals a token across legs, so the cap sees the whole transaction", () => {
    // The cap is per transaction, not per leg: two legs spending under the cap each could exceed it
    // together, and that is exactly the case a per-leg check would miss.
    const spend = sumSpendByToken([leg(), leg()]);
    expect(spend.get(USDC.toLowerCase())).toBe(200n);
  });

  it("keys everything lower-cased, matching the config", () => {
    const spend = sumSpendByToken([leg()]);
    expect([...spend.keys()].every((k) => k === k.toLowerCase())).toBe(true);
  });
});

describe("maxSpendByToken", () => {
  // A move is seen twice — freed in the source pool's currencies, added in the destination's. Summing
  // would count the carried token twice; picking one side would drop the other's tokens from the cap.
  it("keeps every token either measure names, at the larger figure", () => {
    const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address;
    const source = new Map([[USDC.toLowerCase(), 100n], [WETH.toLowerCase(), 5n]]);
    const dest = new Map([[WETH.toLowerCase(), 7n], [DAI, 40n]]);
    const out = maxSpendByToken(source, dest);
    expect(out.get(USDC.toLowerCase())).toBe(100n);
    expect(out.get(WETH.toLowerCase())).toBe(7n);
    expect(out.get(DAI.toLowerCase())).toBe(40n);
    expect(out.size).toBe(3);
  });
});
