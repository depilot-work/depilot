import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { Address } from "viem";

// The guarantee task_051 adds: a step is PLANNED when it fires, not when the form rendered, and a
// planner that refuses stops the sequence instead of signing something built from stale state.
const withdraw = vi.fn();
const withdrawIdleBatch = vi.fn();
type HookState = {
  isPending: boolean;
  isConfirming: boolean;
  isConfirmed: boolean;
  reverted: boolean;
  hash?: `0x${string}`;
  error?: Error;
  receiptError?: Error;
};
const idle0: HookState = { isPending: false, isConfirming: false, isConfirmed: false, reverted: false };
const state: { idle: HookState; pos: HookState } = { idle: { ...idle0 }, pos: { ...idle0 } };

const posReset = vi.fn();
const idleReset = vi.fn();
vi.mock("@/hooks/useWithdraw", () => ({ useWithdraw: () => ({ withdraw, reset: posReset, ...state.pos }) }));
vi.mock("@/hooks/useWithdrawIdle", () => ({ useWithdrawIdle: () => ({ withdrawIdleBatch, reset: idleReset, ...state.idle }) }));
vi.mock("wagmi", () => ({ usePublicClient: () => undefined }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const { useWithdrawFlow } = await import("./useWithdrawFlow");

const MANAGER = "0x1111111111111111111111111111111111111111" as Address;
const RECIP = "0x2222222222222222222222222222222222222222" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const params = { recipient: RECIP, requestedCurrency: TOKEN, amount: 5n, pulls: [], swaps: [] };

beforeEach(() => {
  state.idle = { ...idle0 };
  state.pos = { ...idle0 };
  withdraw.mockClear();
  withdrawIdleBatch.mockClear();
  posReset.mockClear();
  idleReset.mockClear();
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

// The other half of R1: once the receipt observer really reports `reverted` (and `receiptError`), the
// step machine has to let go. Before, neither ever changed, `steps` stayed non-null and the form was
// "busy" until a reload — the task_050 symptom.
describe("useWithdrawFlow — a step that does not confirm", () => {
  const TX = `0x${"aa".repeat(32)}` as const;

  it("aborts on a mined revert and names the transaction", async () => {
    const { result, rerender } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ params });
    act(() => result.current.startSteps([{ kind: "positions", plan }], { kind: "positions" }));
    await waitFor(() => expect(withdraw).toHaveBeenCalled());
    expect(result.current.busy).toBe(true);

    state.pos = { ...idle0, hash: TX, reverted: true };
    rerender();
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.reverted).toBe(true);
    expect(result.current.revertedHash).toBe(TX);
    expect(result.current.landed).toEqual([]);
  });

  it("keeps the step that landed before a later step reverted", async () => {
    const IDLE_TX = `0x${"bb".repeat(32)}` as const;
    const { result, rerender } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const idlePlan = vi.fn().mockResolvedValue({ items: [{ stable: TOKEN, amount: 1n }], recipient: RECIP });
    const posPlan = vi.fn().mockResolvedValue({ params });
    act(() =>
      result.current.startSteps(
        [
          { kind: "idle", plan: idlePlan },
          { kind: "positions", plan: posPlan },
        ],
        { kind: "all" },
      ),
    );
    await waitFor(() => expect(withdrawIdleBatch).toHaveBeenCalled());
    state.idle = { ...idle0, hash: IDLE_TX, isConfirmed: true };
    rerender();
    await waitFor(() => expect(withdraw).toHaveBeenCalled());

    state.pos = { ...idle0, hash: TX, reverted: true };
    rerender();
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.landed).toEqual([IDLE_TX]);
    expect(result.current.revertedHash).toBe(TX);
  });

  it("aborts when the receipt cannot be read, without calling it a revert", async () => {
    const { result, rerender } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ params });
    act(() => result.current.startSteps([{ kind: "positions", plan }], { kind: "positions" }));
    await waitFor(() => expect(withdraw).toHaveBeenCalled());

    state.pos = { ...idle0, hash: TX, receiptError: new Error("timeout") };
    rerender();
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.reverted).toBe(false);
    expect(result.current.receiptError).toBeInstanceOf(Error);
    expect(result.current.unconfirmedHash).toBe(TX);
  });
});

// U4: each hook's error/revert describes ITS last write, and a retry need not write to the same hook.
// The old guard reset only on `reverted`/`receiptError`, so a rejected positions step kept its error
// on screen through an idle-only retry.
describe("useWithdrawFlow — a retry starts clean", () => {
  it("clears both hooks on every start, including a plain write error", async () => {
    state.pos = { ...idle0, error: new Error("User rejected the request.") };
    const { result } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ items: [{ stable: TOKEN, amount: 1n }], recipient: RECIP });

    act(() => result.current.startSteps([{ kind: "idle", plan }], { kind: "idle" }));
    expect(posReset).toHaveBeenCalledTimes(1);
    expect(idleReset).toHaveBeenCalledTimes(1);
  });

  it("clears both hooks even when neither holds a failure", () => {
    const { result } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const plan = vi.fn().mockResolvedValue({ params });

    act(() => result.current.startSteps([{ kind: "positions", plan }], { kind: "positions" }));
    expect(posReset).toHaveBeenCalledTimes(1);
    expect(idleReset).toHaveBeenCalledTimes(1);
  });
});

// task_326: funds that leave the manager make its balances and its ledger stale; every landed step
// refreshes the manager with the block it was mined in, so "Result" waits for the ledger to reach it.
const refreshManager = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useRefreshManager", () => ({ useRefreshManager: () => refreshManager }));

describe("useWithdrawFlow — refreshes the manager after funds move (task_326)", () => {
  it("passes the block of each confirmed step, idle withdrawal included", async () => {
    refreshManager.mockClear();
    const IDLE_TX = `0x${"cc".repeat(32)}` as const;
    const POS_TX = `0x${"dd".repeat(32)}` as const;
    const { result, rerender } = renderHook(() => useWithdrawFlow(MANAGER, 42161, RECIP));
    const idlePlan = vi.fn().mockResolvedValue({ items: [{ stable: TOKEN, amount: 1n }], recipient: RECIP });
    const posPlan = vi.fn().mockResolvedValue({ params });
    act(() =>
      result.current.startSteps(
        [
          { kind: "idle", plan: idlePlan },
          { kind: "positions", plan: posPlan },
        ],
        { kind: "all" },
      ),
    );
    await waitFor(() => expect(withdrawIdleBatch).toHaveBeenCalled());
    state.idle = Object.assign({ ...idle0, hash: IDLE_TX, isConfirmed: true }, { blockNumber: 77n });
    rerender();
    await waitFor(() => expect(refreshManager).toHaveBeenCalledWith(77n));
    await waitFor(() => expect(withdraw).toHaveBeenCalled());
    state.pos = Object.assign({ ...idle0, hash: POS_TX, isConfirmed: true }, { blockNumber: 78n });
    rerender();
    await waitFor(() => expect(refreshManager).toHaveBeenCalledWith(78n));
  });
});
