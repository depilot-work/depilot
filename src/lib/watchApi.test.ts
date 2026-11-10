import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { dueSummary, payOptions, pickPayChain } from "./watchApi";

describe("dueSummary", () => {
  it("reads the USDC amount and the payable chains from accepts", () => {
    const due = {
      required: {
        accepts: [
          { network: "eip155:8453", amount: "1500000" },
          { network: "eip155:42161", amount: "1500000" },
        ],
      },
      header: null,
    };
    expect(dueSummary(due)).toEqual({ usdc: 1.5, chainIds: [8453, 42161] });
  });

  it("is null when the 402 asks for nothing", () => {
    expect(dueSummary({ required: {}, header: null })).toBeNull();
  });
});

describe("watchApi bundle (task_237)", () => {
  it("does not import @x402/* statically — it would put x402 and zod in the first load of /app", () => {
    const src = readFileSync(resolve(__dirname, "watchApi.ts"), "utf8");
    expect(src).not.toMatch(/^import [^\n]* from "@x402\//m);
  });
});

// task_241: pay where the USDC is.
describe("pickPayChain", () => {
  const A = { chainId: 42161, asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as const, amount: 2_000_000n };
  const B = { chainId: 8453, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const, amount: 2_000_000n };

  it("prefers the manager's chain when it is covered", () => {
    expect(pickPayChain([B, A], [5_000_000n, 2_000_000n], [42161, 8453])).toBe(42161);
  });

  it("goes to the network that is covered when the manager's is not", () => {
    expect(pickPayChain([B, A], [5_000_000n, 62n], [42161, 42161])).toBe(8453);
  });

  it("is null when every known balance is short", () => {
    expect(pickPayChain([B, A], [1n, 62n], [42161])).toBeNull();
    expect(pickPayChain([B, A], [undefined, 62n], [42161])).toBeNull();
  });

  it("takes the preferred one when no balance could be read", () => {
    expect(pickPayChain([B, A], [undefined, undefined], [42161])).toBe(42161);
  });

  it("reads the options from the 402", () => {
    const due = { required: { accepts: [{ network: "eip155:8453", asset: B.asset, amount: "2000000" }, { network: "bad" }] }, header: null };
    expect(payOptions(due)).toEqual([B]);
  });
});
