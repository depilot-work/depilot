import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Address } from "viem";

// A move executed by the agent, or by another wallet, or from a phone never passes through this tab —
// so nothing invalidates its queries. What is left to notice the change is the polling interval, which
// TanStack does not tick while the tab is hidden, and refetch-on-focus, which providers.tsx turns off
// globally for good reasons of its own. With both asleep the manager page kept rendering the state
// from before the transaction until someone pressed reload. These tests pin the one flag that fixes it
// and, just as importantly, pin where it must stay off.

const useReadContract = vi.fn((_args: unknown) => ({ data: undefined }));
vi.mock("wagmi", () => ({ useReadContract: (args: unknown) => useReadContract(args) }));
vi.mock("@/lib/contracts", () => ({
  deploymentAddresses: () => ({ lens: "0x000000000000000000000000000000000000beef" as Address }),
}));

const { usePortfolio } = await import("./usePortfolio");

const MANAGER = "0x7c77e35faed086b948e68cd2ab534991995c3b3b" as Address;
const CHAIN = 130;

const queryOpts = () =>
  (useReadContract.mock.calls.at(-1)![0] as { query: Record<string, unknown> }).query;

describe("usePortfolio", () => {
  beforeEach(() => useReadContract.mockClear());

  it("refetches on window focus wherever it polls — the manager's own page", () => {
    renderHook(() => usePortfolio(MANAGER, CHAIN, { poll: true }));
    expect(queryOpts().refetchOnWindowFocus).toBe(true);
    expect(queryOpts().refetchInterval).toBe(30_000);
  });

  // The manager LIST renders one of these per card, and the allocate/withdraw forms read it to size
  // legs. Refetching either on focus is the same stampede — and under a form, numbers that move while
  // someone types against them are worse than slightly stale.
  it("does neither where it does not poll", () => {
    renderHook(() => usePortfolio(MANAGER, CHAIN));
    expect(queryOpts().refetchOnWindowFocus).toBe(false);
    expect(queryOpts().refetchInterval).toBe(false);
  });

  it("stays disabled until it has both a lens and a manager", () => {
    renderHook(() => usePortfolio(undefined, CHAIN, { poll: true }));
    expect(queryOpts().enabled).toBe(false);
  });
});
