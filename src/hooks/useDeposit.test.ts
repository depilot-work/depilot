import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Address } from "viem";

// M1: the deposit hook holds two write hooks and prefers the ERC-20 one for `hash` and `error`. A
// stale ERC-20 hash or rejection used to cover a native deposit made after it — so each deposit now
// clears the other side before sending.
const erc20 = { writeContract: vi.fn(), reset: vi.fn(), data: undefined, error: undefined, isPending: false };
const send = { sendTransaction: vi.fn(), reset: vi.fn(), data: undefined, error: undefined, isPending: false };
vi.mock("wagmi", () => ({ useWriteContract: () => erc20, useSendTransaction: () => send }));
vi.mock("@/hooks/useTxStatus", () => ({
  useReceipt: () => ({ isConfirming: false, isConfirmed: false, reverted: false, receiptError: undefined }),
}));

const { useDeposit } = await import("./useDeposit");
const MANAGER = "0x1111111111111111111111111111111111111111" as Address;
const USDC = "0x2222222222222222222222222222222222222222" as Address;
const NATIVE = "0x0000000000000000000000000000000000000000" as Address;

beforeEach(() => vi.clearAllMocks());

describe("useDeposit", () => {
  it("clears the ERC-20 side before a native deposit", () => {
    const { result } = renderHook(() => useDeposit(MANAGER, 42161));
    result.current.deposit(NATIVE, 5n);
    expect(erc20.reset).toHaveBeenCalledTimes(1);
    expect(send.reset).not.toHaveBeenCalled();
    expect(send.sendTransaction).toHaveBeenCalledWith({ to: MANAGER, value: 5n, chainId: 42161 });
  });

  it("clears the native side before an ERC-20 deposit", () => {
    const { result } = renderHook(() => useDeposit(MANAGER, 42161));
    result.current.deposit(USDC, 7n);
    expect(send.reset).toHaveBeenCalledTimes(1);
    expect(erc20.reset).not.toHaveBeenCalled();
    expect(erc20.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: USDC, functionName: "transfer", args: [MANAGER, 7n] }),
    );
  });
});
