import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { Address } from "viem";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";

// task_162: the Volatile allocate never sent `allocate` to GA4 — the page returned early past the
// Stable hook that tracks it.
const allocate = vi.fn();
const tx = { isConfirmed: false, hash: undefined as `0x${string}` | undefined };
vi.mock("@/hooks/useVolatileAllocate", () => ({
  useVolatileAllocate: () => ({ allocate, reset: vi.fn(), isPending: false, isConfirming: false, ...tx }),
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

const { useVolatileAllocateFlow } = await import("./useVolatileAllocateFlow");

const MANAGER = "0x1111111111111111111111111111111111111111" as Address;
const leg = {} as VolatileAllocLeg;

beforeEach(() => {
  tx.isConfirmed = false;
  tx.hash = undefined;
  allocate.mockClear();
  track.mockClear();
});

describe("useVolatileAllocateFlow", () => {
  it("sends `allocate` with mode volatile and the figures of the batch it sent, then hands off", () => {
    const done = vi.fn();
    const { result, rerender } = renderHook(() => useVolatileAllocateFlow(MANAGER, 42161, done));

    act(() => void result.current.allocate([leg, leg], 123.5));
    expect(allocate).toHaveBeenCalledWith([leg, leg]);
    expect(track).not.toHaveBeenCalled();

    tx.isConfirmed = true;
    tx.hash = "0xabc";
    rerender();
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("allocate", { chain_id: 42161, positions: 2, usd_total: 123.5, mode: "volatile" });
    expect(done).toHaveBeenCalledTimes(1);

    // A re-render while still confirmed does not send it twice.
    rerender();
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("does not send an event for a confirmation it did not send", () => {
    const done = vi.fn();
    const { rerender } = renderHook(() => useVolatileAllocateFlow(MANAGER, 42161, done));
    tx.isConfirmed = true;
    tx.hash = "0xabc";
    rerender();
    expect(track).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledTimes(1);
  });
});
