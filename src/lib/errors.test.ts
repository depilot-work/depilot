import { describe, it, expect } from "vitest";
import { friendlyError } from "./errors";

describe("friendlyError — maps raw reverts to calm copy", () => {
  it.each([
    ["User rejected the request.", /rejected the request in your wallet/i],
    ["insufficient funds for gas", /insufficient balance/i],
    ["execution reverted: MinLiquidityNotMet()", /slippage/i],
    ["SwapSlippage()", /pre-swap hit its price limit/i],
    ["NotDeposited()", /deposit first/i],
    ["CurrencyNotSettled()", /didn't balance out/i],
    ["SingletonAlreadyMinted()", /already set up/i],
    ["TooManyPools()", /pool selection is invalid/i],
    ["Unauthorized()", /not authorized/i],
    ["nonce too low", /pending transaction/i],
    ["chain mismatch detected", /wrong network/i],
    ["fetch failed", /network hiccup/i],
  ])("%s", (raw, expected) => {
    expect(friendlyError(new Error(raw))).toMatch(expected);
  });

  it("prefers viem shortMessage when present", () => {
    expect(friendlyError({ shortMessage: "User rejected the request.", message: "long blob" })).toMatch(
      /rejected the request/i,
    );
  });

  it("digs the decoded custom-error name out of the viem cause tree (NotAuthorized)", () => {
    // Shape mirrors viem: top-level ContractFunctionExecutionError with a generic message, the decoded
    // error name only on a nested ContractFunctionRevertedError cause.
    const err = {
      shortMessage: 'The contract function "allocate" reverted.',
      message: 'The contract function "allocate" reverted.',
      cause: { name: "ContractFunctionRevertedError", data: { errorName: "NotAuthorized" }, reason: undefined },
    };
    expect(friendlyError(err)).toMatch(/not authorized/i);
  });

  it("maps RangeMismatch / SaltCollision from a nested cause", () => {
    expect(friendlyError({ shortMessage: "reverted", cause: { data: { errorName: "RangeMismatch" } } })).toMatch(/doesn't match the existing position/i);
    expect(friendlyError({ shortMessage: "reverted", cause: { data: { errorName: "SaltCollision" } } })).toMatch(/already exists/i);
  });

  it("finds the error name in metaMessages", () => {
    expect(friendlyError({ shortMessage: "reverted", metaMessages: ['Error: MinLiquidityNotMet()'] })).toMatch(/slippage/i);
  });

  it("never leaks an unknown raw string", () => {
    const out = friendlyError(new Error("0xdeadbeef custom revert blah"));
    expect(out).toBe("Something went wrong. Please try again.");
  });

  it("empty / nullish → empty string", () => {
    expect(friendlyError(undefined)).toBe("");
    expect(friendlyError(null)).toBe("");
  });

  it("accepts a plain string", () => {
    expect(friendlyError("user denied transaction")).toMatch(/rejected/i);
  });
});
