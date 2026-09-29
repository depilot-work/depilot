import { describe, expect, it } from "vitest";
import { encodeErrorResult, type Hex } from "viem";
import { decodeRevertData, REVERT_ABI } from "./revertAbi";

const names = REVERT_ABI.flatMap((x) => (x.type === "error" ? [x.name] : []));

describe("REVERT_ABI (audit 2026-09, U1)", () => {
  it("is errors only, each signature once", () => {
    expect(REVERT_ABI.every((x) => x.type === "error")).toBe(true);
    const sigs = REVERT_ABI.map((x) => (x.type === "error" ? `${x.name}(${x.inputs.map((i) => i.type).join(",")})` : ""));
    expect(new Set(sigs).size).toBe(sigs.length);
  });

  // The ones a manager call reverts with but the manager's generated ABI does not declare.
  it.each([
    "SpotPriceOutOfBounds",
    "PositionOffReference",
    "OwnableUnauthorizedAccount",
    "TickNotMultipleOfSpacing",
    "InvalidTickRange",
    "TickOutOfRange",
    "PriceLimitAlreadyExceeded",
    "CurrencyNotSettled",
    // Stable-only and Volatile-only names both land in the union.
    "RangeMismatch",
    "SwapMinOut",
  ])("carries %s", (name) => {
    expect(names).toContain(name);
  });
});

describe("decodeRevertData", () => {
  it("names a custom error and keeps its selector", () => {
    const data = encodeErrorResult({ abi: REVERT_ABI, errorName: "PriceLimitAlreadyExceeded", args: [1n, 2n] });
    expect(decodeRevertData(data)).toEqual({ errorName: "PriceLimitAlreadyExceeded", selector: "0x7c9c6e8f" });
  });

  it("puts Error(string) in reason, not errorName", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ type: "string" }] }],
      errorName: "Error",
      args: ["STF"],
    });
    expect(decodeRevertData(data)).toEqual({ selector: "0x08c379a0", reason: "STF" });
  });

  it("puts a Panic's meaning in reason", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "Panic", inputs: [{ type: "uint256" }] }],
      errorName: "Panic",
      args: [0x11n],
    });
    const out = decodeRevertData(data);
    expect(out.errorName).toBeUndefined();
    expect(out.reason).toMatch(/Panic\(0x11\).*overflow/);
  });

  it("keeps the selector of what it cannot name", () => {
    expect(decodeRevertData("0xdeadbeef" as Hex)).toEqual({ selector: "0xdeadbeef" });
  });

  it("empty data decodes to nothing", () => {
    expect(decodeRevertData("0x")).toEqual({});
    expect(decodeRevertData(undefined)).toEqual({});
  });
});
