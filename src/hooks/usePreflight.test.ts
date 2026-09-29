import { describe, expect, it } from "vitest";
import { BaseError, encodeErrorResult, type Hex } from "viem";
import { friendlyError } from "@/lib/errors";
import { REVERT_ABI } from "@/lib/revertAbi";
import { preflightError } from "./usePreflight";

const FALLBACK = "Something went wrong. Please try again.";

// Placeholder args of the right arity for an error in REVERT_ABI.
function args(name: string): bigint[] {
  const item = REVERT_ABI.find((x) => x.type === "error" && x.name === name);
  return item && item.type === "error" ? item.inputs.map(() => 1n) : [];
}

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

  it.each(["InvalidTickRange", "TickOutOfRange", "PriceLimitAlreadyExceeded", "PositionOffReference"])(
    "names %s, which the manager ABI does not declare",
    (name) => {
      const data = encodeErrorResult({ abi: REVERT_ABI, errorName: name, args: args(name) });
      const e = preflightError(revert(data));
      expect(String(e)).toContain(name);
      expect(friendlyError(e)).not.toBe(FALLBACK);
    },
  );

  // Audit 2026-09, U1: the decoded error used to replace the original outright, taking the args and
  // the rest of the viem error with it.
  it("keeps the original error as cause", () => {
    const original = revert(encodeErrorResult({ abi: REVERT_ABI, errorName: "MinLiquidityNotMet", args: [1n, 2n] }));
    expect((preflightError(original) as Error).cause).toBe(original);
  });

  it("carries Error(string) and Panic, which used to fall back to the raw error", () => {
    const err = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ type: "string" }] }],
      errorName: "Error",
      args: ["transfer amount exceeds balance"],
    });
    const e = preflightError(revert(err));
    expect(String(e)).toMatch(/transfer amount exceeds balance/);
    expect(friendlyError(e)).toMatch(/insufficient balance/i);

    const panic = encodeErrorResult({
      abi: [{ type: "error", name: "Panic", inputs: [{ type: "uint256" }] }],
      errorName: "Panic",
      args: [0x11n],
    });
    expect(String(preflightError(revert(panic)))).toMatch(/Panic\(0x11\)/);
  });

  it("passes through what it cannot decode", () => {
    const e = new Error("network down");
    expect(preflightError(e)).toBe(e);
  });
});
