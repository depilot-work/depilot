import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { dueSummary } from "./watchApi";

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
