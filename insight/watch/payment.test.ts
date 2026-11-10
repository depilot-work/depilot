import { describe, expect, it } from "vitest";
import { shortOfFunds } from "./payment.js";

// task_241: a wallet short of USDC is told so before settle, not answered with a 502.
describe("shortOfFunds", () => {
  it("is null when the balance covers the price", () => {
    expect(shortOfFunds(2_000_000n, 2_000_000n, "eip155:42161")).toBeNull();
  });

  it("names the network, the balance and the price when it does not", () => {
    expect(shortOfFunds(62n, 2_000_000n, "eip155:42161")).toBe(
      "not enough USDC on Arbitrum: the wallet holds 0, the price is 2 — top it up or pay on another network",
    );
    expect(shortOfFunds(1_500_000n, 2_000_000n, "eip155:8453")).toMatch(/on Base: the wallet holds 1\.5, the price is 2 /);
  });
});
