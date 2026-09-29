import { describe, expect, it } from "vitest";
import { BaseError, encodeErrorResult, type Hex } from "viem";
import { friendlyError } from "@/lib/errors";
import { preflightError } from "./usePreflight";

// A revert as viem reports it from `call`: the raw error data sits somewhere down the cause chain.
function revert(data: Hex): BaseError {
  const inner = Object.assign(new BaseError("execution reverted"), { data });
  return new BaseError("call failed", { cause: inner });
}

describe("preflightError (task_133)", () => {
  it("names a manager error so the flow can explain it", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "MinLiquidityNotMet", inputs: [{ type: "uint128" }, { type: "uint128" }] }],
      errorName: "MinLiquidityNotMet",
      args: [1n, 2n],
    });
    const e = preflightError(revert(data));
    expect(String(e)).toMatch(/MinLiquidityNotMet/);
    expect(friendlyError(e)).toMatch(/tolerance/);
  });

  it("names the library error the manager ABI does not carry", () => {
    expect(String(preflightError(revert("0x717fa13e" + "0".repeat(128) as Hex)))).toMatch(/TickNotMultipleOfSpacing/);
  });

  it("names the oracle's spot guard", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "SpotPriceOutOfBounds", inputs: [{ type: "uint256" }, { type: "uint256" }] }],
      errorName: "SpotPriceOutOfBounds",
      args: [1n, 2n],
    });
    expect(friendlyError(preflightError(revert(data)))).toMatch(/oracle reference/);
  });

  it("passes through what it cannot decode", () => {
    const e = new Error("network down");
    expect(preflightError(e)).toBe(e);
  });
});
