import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";

// The hook is one mapping over wagmi's two write hooks, and the whole point of task_050 is WHICH
// receipt fields it reads — so the mock returns a receipt query shaped exactly like wagmi's.
let receipt: { isLoading: boolean; isSuccess: boolean; data?: { status: "success" | "reverted" } } = {
  isLoading: false,
  isSuccess: false,
};

vi.mock("wagmi", () => ({
  useWriteContract: () => ({
    writeContract: vi.fn(),
    data: "0xhash",
    isPending: false,
    error: undefined,
    reset: vi.fn(),
    variables: undefined,
  }),
  useWaitForTransactionReceipt: () => receipt,
}));

const { useTxStatus } = await import("./useTxStatus");

describe("useTxStatus", () => {
  it("is neither confirmed nor reverted while the receipt is pending", () => {
    receipt = { isLoading: true, isSuccess: false };
    const { result } = renderHook(() => useTxStatus(42161));
    expect(result.current.status.isConfirming).toBe(true);
    expect(result.current.status.isConfirmed).toBe(false);
    expect(result.current.status.reverted).toBe(false);
  });

  it("confirms a receipt that succeeded", () => {
    receipt = { isLoading: false, isSuccess: true, data: { status: "success" } };
    const { result } = renderHook(() => useTxStatus(42161));
    expect(result.current.status.isConfirmed).toBe(true);
    expect(result.current.status.reverted).toBe(false);
  });

  // The bug this exists for: viem resolves `waitForTransactionReceipt` for a REVERTED transaction
  // exactly as for a successful one, so `isSuccess` alone reported an AmountNotDelivered revert as a
  // completed withdrawal — "Withdrawal complete", form replaced by an empty result panel, no error.
  it("does not confirm a receipt that reverted", () => {
    receipt = { isLoading: false, isSuccess: true, data: { status: "reverted" } };
    const { result } = renderHook(() => useTxStatus(42161));
    expect(result.current.status.isConfirmed).toBe(false);
    expect(result.current.status.reverted).toBe(true);
    // And the write itself did not fail, which is why gating on `error` alone hangs a step machine.
    expect(result.current.status.error).toBeUndefined();
  });
});
