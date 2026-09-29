import { describe, it, expect } from "vitest";
import { friendlyError } from "./errors";
import {
  StableLPManagerAbi,
  VolatileLPManagerAbi,
  ChainlinkPriceOracleAbi,
  LPManagerFactoryAbi,
} from "@abi/index";

describe("friendlyError — maps raw reverts to calm copy", () => {
  it.each([
    ["User rejected the request.", /rejected the request in your wallet/i],
    ["insufficient funds for gas", /insufficient balance/i],
    ["execution reverted: MinLiquidityNotMet()", /tolerance/i],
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
    expect(friendlyError({ shortMessage: "reverted", metaMessages: ['Error: MinLiquidityNotMet()'] })).toMatch(/tolerance/i);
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

describe("friendlyError — operator-swap guard and manager reverts (task_032)", () => {
  it.each([
    ["OperatorSwapGuardRequired", /no price oracle.*operator can't act at all/i],
    ["OperatorSwapUnverified", /no fresh price for this pair/i],
    ["PriceOutOfBounds", /too far from the oracle price/i],
    // The 2026-09-04 audit's guards (task_053 / task_054). SpotPriceOutOfBounds must not fall into the
    // PriceOutOfBounds bucket: it is about adding liquidity, not about a swap's execution price.
    ["SpotPriceOutOfBounds", /drifted too far from the oracle reference to add liquidity/i],
    ["PositionOffReference", /centred on the oracle reference/i],
    ["OperatorOpsPerTx", /one operator action per transaction/i],
    ["OwedExceedsDesired", /hook charged more than the amount you approved/i],
    ["UnmanagedStable", /doesn't hold that token/i],
    ["UnknownPool", /isn't configured on this manager/i],
    ["UnknownPosition", /no longer open/i],
    ["DeltaExceedsLiquidity", /more liquidity than the position holds/i],
    ["ZeroDelta", /too small to do anything on-chain/i],
    ["ZeroAmount", /too small to do anything on-chain/i],
    ["ZeroLiquidity", /too small to do anything on-chain/i],
    ["ERC721IncorrectOwner", /isn't yours, or isn't approved/i],
    ["ERC721InsufficientApproval", /isn't yours, or isn't approved/i],
    ["SingletonBurnForbidden", /can't be sent to that address/i],
    ["InsufficientBalance", /insufficient balance/i],
  ])("%s", (name, expected) => {
    expect(friendlyError(new Error(`execution reverted: ${name}()`))).toMatch(expected);
  });

  // The shape the MCP server and wagmi both see: a generic top-level message, the decoded name only
  // on the nested ContractFunctionRevertedError.
  it("digs the guard name out of a nested viem cause", () => {
    const err = {
      shortMessage: 'The contract function "allocate" reverted.',
      message: 'The contract function "allocate" reverted.',
      cause: { name: "ContractFunctionRevertedError", data: { errorName: "OperatorSwapUnverified" } },
    };
    expect(friendlyError(err)).toMatch(/no fresh price for this pair/i);
  });

  // Protocol invariants stay on the fallback on purpose — see the comment in errors.ts.
  it.each(["ReentrancyGuardReentrantCall", "NotPoolManager", "UnknownOp", "ArrayLengthMismatch", "FailedCall"])(
    "%s stays on the generic fallback",
    (name) => {
      expect(friendlyError(new Error(`execution reverted: ${name}()`))).toBe("Something went wrong. Please try again.");
    },
  );
});

// A rename on the contract side must break a test here, not silently drop the copy back to
// "Something went wrong" in production. Every name we claim to translate has to still exist in the
// synced ABIs (scripts/sync-abi.mjs) and still resolve to something other than the fallback.
describe("friendlyError — the mapped custom errors still exist on-chain", () => {
  // Names our own contracts declare — a rename in uniswap-smart-wallet must fail this list.
  const OURS = [
    "MinLiquidityNotMet",
    "PoolLiquidityBelowMin",
    "SwapSlippage",
    "SwapMinOut",
    "NotDeposited",
    "AmountNotDelivered",
    "UnexpectedStableSpend",
    "ExceedsAmount0Max",
    "ExceedsAmount1Max",
    "RangeMismatch",
    "SaltCollision",
    "PoolUninitialized",
    "HookNotAllowed",
    "SingletonAlreadyMinted",
    "NoPools",
    "TooManyPools",
    "DuplicatePool",
    "NoLegs",
    "NotAuthorized",
    "NotOwnerNFT",
    "OperatorSwapGuardRequired",
    "OperatorSwapUnverified",
    "PriceOutOfBounds",
    "UnmanagedStable",
    "UnknownPool",
    "UnknownPosition",
    "DeltaExceedsLiquidity",
    "ZeroDelta",
    "ZeroAmount",
    "ZeroLiquidity",
    "ERC721IncorrectOwner",
    "ERC721InsufficientApproval",
    "ERC721NonexistentToken",
    "ERC721InvalidReceiver",
    "SingletonBurnForbidden",
    "InsufficientBalance",
  ];

  // Reverts that reach us from outside our own contracts (Uniswap v4's PoolManager, generic auth
  // modifiers). We still translate them, but there is no ABI of ours to check them against.
  const EXTERNAL = ["CurrencyNotSettled", "Unauthorized"];

  // The ABIs are `as const`, so each entry is its own literal type: narrow by the discriminant and let
  // TS pick the error members itself. A hand-written type predicate does not typecheck against that
  // union — its type has to be assignable to the parameter's, and the literal members carry `inputs`.
  const onChain = new Set(
    [StableLPManagerAbi, VolatileLPManagerAbi, ChainlinkPriceOracleAbi, LPManagerFactoryAbi]
      .flat()
      .flatMap((item) => (item.type === "error" ? [item.name] : [])),
  );

  it.each(OURS)("%s is declared in a synced ABI", (name) => {
    expect(onChain).toContain(name);
  });

  it.each([...OURS, ...EXTERNAL])("%s resolves to real copy", (name) => {
    expect(friendlyError(new Error(`execution reverted: ${name}()`))).not.toBe("Something went wrong. Please try again.");
  });
});
