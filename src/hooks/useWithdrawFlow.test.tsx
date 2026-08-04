import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { Address } from "viem";

// The guarantee task_051 adds: a step is PLANNED when it fires, not when the form rendered, and a
// planner that refuses stops the sequence instead of signing something built from stale state.
const withdraw = vi.fn();
const withdrawIdleBatch = vi.fn();
const state = {
  idle: { isPending: false, isConfirming: false, isConfirmed: false, reverted: false, hash: undefined, error: undefined },
  pos: { isPending: false, isConfirming: false, isConfirmed: false, reverted: false, hash: undefined, error: undefined },
};

vi.mock("@/hooks/useWithdraw", () => ({ useWithdraw: () => ({ withdraw, reset: vi.fn(), ...state.pos }) }));
vi.mock("@/hooks/useWithdrawIdle", () => ({ useWithdrawIdle: () => ({ withdrawIdleBatch, reset: vi.fn(), ...state.idle }) }));
vi.mock("wagmi", () => ({ usePublicClient: () => undefined }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const { useWithdrawFlow } = await import("./useWithdrawFlow");

const MANAGER = "0x1111111111111111111111111111111111111111" as Address;
const RECIP = "0x2222222222222222222222222222222222222222" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const params = { recipient: RECIP, requestedCurrency: TOKEN, amount: 5n, pulls: [], swaps: [] };

beforeEach(() => {
  withdraw.mockClear();
  withdrawIdleBatch.mockClear();
});

describe("useWithdrawFlow — planning at fire time", () => {
  it("builds the plan when the step fires, not when the sequence is started", async () => {
    const { result } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ params });

    act(() => result.current.startSteps([{ kind: "positions", plan }], { kind: "positions" }));
    // The planner is called by the flow — the caller never handed it a finished plan.
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(withdraw).toHaveBeenCalledWith(params));
  });

  it("aborts with the planner's reason instead of signing", async () => {
    const { result } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ error: "Amount exceeds the withdrawable position value." });

    act(() => result.current.startSteps([{ kind: "positions", plan }], { kind: "positions" }));
    await waitFor(() => expect(result.current.planError).toMatch(/exceeds/i));
    expect(withdraw).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false); // and the form comes back
  });

  it("refuses an empty plan rather than sending a no-op", async () => {
    const { result } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ items: [], recipient: RECIP });

    act(() => result.current.startSteps([{ kind: "idle", plan }], { kind: "idle" }));
    await waitFor(() => expect(result.current.planError).toBeTruthy());
    expect(withdrawIdleBatch).not.toHaveBeenCalled();
  });

  it("survives a planner that throws", async () => {
    const { result } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockRejectedValue(new Error("rpc down"));

    act(() => result.current.startSteps([{ kind: "idle", plan }], { kind: "idle" }));
    await waitFor(() => expect(result.current.planError).toBe("rpc down"));
    expect(result.current.busy).toBe(false);
  });
});
