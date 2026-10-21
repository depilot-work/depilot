import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BaseError, decodeFunctionData, encodeErrorResult, type Address, type Hex } from "viem";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import { REVERT_ABI } from "@/lib/revertAbi";
import { friendlyError } from "@/lib/errors";
import type { AllocLeg } from "@/lib/planner/allocate";
import type { RecenterParams } from "@/lib/planner/recenter";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";
import type { WithdrawToParams } from "@/lib/planner/withdraw";

// Audit 2026-09 R7: every write that can trip a manager guard is simulated from the connected account
// before the wallet is asked to sign. These run the real useTxStatus → usePreflight path with wagmi
// stubbed at its edges: `call` is what the simulation sends, `writeContract` is the wallet.
const writeContract = vi.fn();
const call = vi.fn();
let account: Address | undefined;

vi.mock("wagmi", () => ({
  useWriteContract: () => ({ writeContract, data: undefined, isPending: false, error: null, reset: vi.fn(), variables: undefined }),
  usePublicClient: () => ({ call, waitForTransactionReceipt: vi.fn() }),
  useAccount: () => ({ address: account }),
}));

const { useRecenter } = await import("./useRecenter");
const { useAllocate } = await import("./useAllocate");
const { useWithdraw } = await import("./useWithdraw");
const { useWithdrawIdle } = await import("./useWithdrawIdle");
const { useFeeActions } = await import("./useFeeActions");
const { useMove } = await import("./useMove");
const { useVolatileAllocate } = await import("./useVolatileAllocate");

const MANAGER = "0x1111111111111111111111111111111111111111" as Address;
const OWNER = "0x2222222222222222222222222222222222222222" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const SALT = ("0x" + "11".repeat(32)) as Hex;

const LEG: AllocLeg = {
  poolId: SALT,
  zeroForOne: true,
  swapAmountIn: 0n,
  swapPriceLimit: 0n,
  amount0Desired: 1n,
  amount1Desired: 1n,
  minLiquidity: 5n,
};
const RECENTER: RecenterParams = {
  salt: SALT,
  newTickLower: -60,
  newTickUpper: 60,
  zeroForOne: true,
  swapAmountIn: 0n,
  swapPriceLimit: 0n,
  minAmountOut: 0n,
  minLiquidity: 5n,
};
const WITHDRAW: WithdrawToParams = { recipient: OWNER, requestedCurrency: TOKEN, amount: 5n, pulls: [], swaps: [] };

// A revert as viem reports it from `call`: the raw data sits down the cause chain.
function revert(errorName: string, args: readonly unknown[]): BaseError {
  const data = encodeErrorResult({ abi: REVERT_ABI, errorName, args } as Parameters<typeof encodeErrorResult>[0]);
  return new BaseError("call failed", { cause: Object.assign(new BaseError("execution reverted"), { data }) });
}

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: new QueryClient() }, children);
}

const V_LEG: VolatileAllocLeg = {
  poolId: SALT,
  salt: SALT,
  tickLower: -60,
  tickUpper: 60,
  zeroForOne: true,
  swapAmountIn: 0n,
  swapPriceLimit: 0n,
  minAmountOut: 0n,
  amount0Desired: 1n,
  amount1Desired: 1n,
  minLiquidity: 5n,
};

const NAMES = [
  "recenter",
  "Stable allocate",
  "Stable allocateFrom",
  "Stable reinvest",
  "withdrawTo",
  "idle withdrawal",
  "Volatile allocate",
  "move",
  "bridged move",
] as const;

// Each write, with the ABI it must be simulated against and a way to fire it. Rendered inside the
// test, so each hook sees that test's account.
type Case = { name: string; fn: string; abi: typeof StableLPManagerAbi | typeof VolatileLPManagerAbi; fire: () => Promise<unknown> };
function caseFor(name: (typeof NAMES)[number]): Case {
  const recenter = renderHook(() => useRecenter(MANAGER, 42161), { wrapper }).result;
  const alloc = renderHook(() => useAllocate(MANAGER, 42161), { wrapper }).result;
  const withdraw = renderHook(() => useWithdraw(MANAGER, 42161), { wrapper }).result;
  const idle = renderHook(() => useWithdrawIdle(MANAGER, 42161), { wrapper }).result;
  const fees = renderHook(() => useFeeActions(MANAGER, 42161, "stable"), { wrapper }).result;
  const vAlloc = renderHook(() => useVolatileAllocate(MANAGER, 42161), { wrapper }).result;
  const move = renderHook(() => useMove(MANAGER, 42161), { wrapper }).result;
  const all: Case[] = [
    { name: "recenter", fn: "recenter", abi: VolatileLPManagerAbi, fire: () => recenter.current.recenter(RECENTER) },
    { name: "Stable allocate", fn: "allocate", abi: StableLPManagerAbi, fire: () => alloc.current.allocate([LEG]) },
    { name: "Stable allocateFrom", fn: "allocateFrom", abi: StableLPManagerAbi, fire: () => alloc.current.allocateFrom(TOKEN, 5n, [LEG]) },
    { name: "Stable reinvest", fn: "reinvest", abi: StableLPManagerAbi, fire: () => fees.current.reinvest(LEG) },
    { name: "withdrawTo", fn: "withdrawTo", abi: StableLPManagerAbi, fire: () => withdraw.current.withdraw(WITHDRAW) },
    {
      name: "idle withdrawal",
      fn: "executeEncodedTxBatch",
      abi: StableLPManagerAbi,
      fire: () => idle.current.withdrawIdleBatch([{ stable: TOKEN, amount: 5n }], OWNER),
    },
    { name: "Volatile allocate", fn: "allocate", abi: VolatileLPManagerAbi, fire: () => vAlloc.current.allocate([V_LEG]) },
    {
      name: "move",
      fn: "moveLiquidity",
      abi: VolatileLPManagerAbi,
      fire: () => move.current.move({ fromSalt: SALT, liquidity: 1n, add: V_LEG, idle0: 0n, idle1: 0n, swapClamped: false }),
    },
    // task_058: the four-argument overload, simulated as itself — decoded back below by its selector.
    {
      name: "bridged move",
      fn: "moveLiquidity",
      abi: VolatileLPManagerAbi,
      fire: () =>
        move.current.move({
          fromSalt: SALT,
          liquidity: 1n,
          add: V_LEG,
          bridge: { poolId: SALT, zeroForOne: true, amountIn: 5n, priceLimit: 1n, minOut: 1n },
          idle0: 0n,
          idle1: 0n,
          swapClamped: false,
        }),
    },
  ];
  return all.find((c) => c.name === name)!;
}

beforeEach(() => {
  writeContract.mockClear();
  call.mockReset();
  account = OWNER;
});

describe("pre-simulation before every guarded write", () => {
  it.each(NAMES)("%s: simulates the same call, from the account, then writes", async (name) => {
    const c = caseFor(name);
    call.mockResolvedValue({ data: "0x" });
    await act(() => c.fire());
    expect(call).toHaveBeenCalledTimes(1);
    const sent = call.mock.calls[0][0] as { account: Address; to: Address; data: Hex };
    expect(sent.account).toBe(OWNER);
    expect(sent.to).toBe(MANAGER);
    // What was simulated is exactly what the wallet is then asked to sign.
    const decoded = decodeFunctionData({ abi: c.abi, data: sent.data });
    expect(decoded.functionName).toBe(c.fn);
    if (name === "bridged move") expect(decoded.args).toHaveLength(4);
    if (name === "move") expect(decoded.args).toHaveLength(3);
    expect(writeContract).toHaveBeenCalledWith(expect.objectContaining({ address: MANAGER, functionName: c.fn, args: decoded.args }));
  });

  it.each(NAMES)("%s: a failed simulation never reaches the wallet", async (name) => {
    const c = caseFor(name);
    call.mockRejectedValue(revert("MinLiquidityNotMet", [1n, 2n]));
    await act(() => c.fire());
    expect(call).toHaveBeenCalledTimes(1);
    expect(writeContract).not.toHaveBeenCalled();
  });

  // Fail-open, on purpose: without an account there is nothing to simulate FROM (an operator check
  // would revert for the zero address), and the wallet will ask for one before anything is signed.
  it.each(NAMES)("%s: with no account, writes without simulating", async (name) => {
    account = undefined;
    const c = caseFor(name);
    await act(() => c.fire());
    expect(call).not.toHaveBeenCalled();
    expect(writeContract).toHaveBeenCalledTimes(1);
  });
});

describe("the status a failed simulation leaves", () => {
  it("names the revert in `error`, and `reset` clears it", async () => {
    call.mockRejectedValue(revert("SpotPriceOutOfBounds", [1n, 2n]));
    const { result } = renderHook(() => useRecenter(MANAGER, 42161), { wrapper });
    await act(() => result.current.recenter(RECENTER));
    expect(String(result.current.error)).toMatch(/SpotPriceOutOfBounds/);
    expect(friendlyError(result.current.error)).toMatch(/oracle reference/);
    expect(result.current.isPending).toBe(false);
    act(() => result.current.reset());
    expect(result.current.error).toBeNull();
  });

  it("is pending — and simulating — while the call is in flight", async () => {
    let finish!: () => void;
    call.mockReturnValue(new Promise((r) => (finish = () => r({ data: "0x" }))));
    const { result } = renderHook(() => useWithdraw(MANAGER, 42161), { wrapper });
    let sent!: Promise<void>;
    act(() => {
      sent = result.current.withdraw(WITHDRAW);
    });
    await waitFor(() => expect(result.current.isSimulating).toBe(true));
    // The buttons disable on `isPending`: a second click during the simulation must not start another.
    expect(result.current.isPending).toBe(true);
    expect(writeContract).not.toHaveBeenCalled();
    await act(async () => {
      finish();
      await sent;
    });
    expect(result.current.isSimulating).toBe(false);
    expect(writeContract).toHaveBeenCalledTimes(1);
  });

  it("clears the last simulation's error when a new one starts", async () => {
    call.mockRejectedValueOnce(revert("MinLiquidityNotMet", [1n, 2n])).mockResolvedValueOnce({ data: "0x" });
    const { result } = renderHook(() => useAllocate(MANAGER, 42161), { wrapper });
    await act(() => result.current.allocate([LEG]));
    expect(result.current.error).toBeTruthy();
    await act(() => result.current.allocate([LEG]));
    expect(result.current.error).toBeNull();
    expect(writeContract).toHaveBeenCalledTimes(1);
  });
});
