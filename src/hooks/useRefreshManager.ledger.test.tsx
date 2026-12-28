import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Address } from "viem";
import { ledgerAwaitKey, useRefreshManager } from "./useRefreshManager";
import { LEDGER_CATCHUP_MS, useManagerLedger } from "./useManagerLedger";

// task_326: after a deposit the balances were fresh and the ledger was not — the deposit read as profit.

const MANAGER = "0xAbCdEf1111111111111111111111111111111111" as Address;
const OTHER = "0x2222222222222222222222222222222222222222" as Address;
const CHAIN = 42161;
const LEDGER = ["managerLedger", CHAIN, MANAGER.toLowerCase()];
const OTHER_LEDGER = ["managerLedger", CHAIN, OTHER.toLowerCase()];

const body = (cursor?: string) => ({ status: "complete", positions: [], flows: {}, flowList: [], unpriced: [], noPrice: [], ...(cursor ? { cursor } : {}) });

function client() {
  return new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false } } });
}
const wrap = (qc: QueryClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useRefreshManager — the ledger (task_326)", () => {
  it("marks this manager's ledger stale and leaves other managers' alone", () => {
    const qc = client();
    qc.setQueryData(LEDGER, "cached");
    qc.setQueryData(OTHER_LEDGER, "cached");
    renderHook(() => useRefreshManager(MANAGER, CHAIN), { wrapper: wrap(qc) }).result.current(100n);
    expect(qc.getQueryState(LEDGER)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(OTHER_LEDGER)?.isInvalidated).toBe(false);
  });

  it("remembers the highest confirmed block, for the tab", () => {
    const qc = client();
    const refresh = renderHook(() => useRefreshManager(MANAGER, CHAIN), { wrapper: wrap(qc) }).result.current;
    refresh(200n);
    refresh(150n);
    expect(qc.getQueryData(ledgerAwaitKey(CHAIN, MANAGER))).toBe(200n);
    expect(qc.getQueryCache().find({ queryKey: ledgerAwaitKey(CHAIN, MANAGER) })?.gcTime).toBe(Infinity);
  });

  it("without a block it waits for nothing", () => {
    const qc = client();
    renderHook(() => useRefreshManager(MANAGER, CHAIN), { wrapper: wrap(qc) }).result.current();
    expect(qc.getQueryData(ledgerAwaitKey(CHAIN, MANAGER))).toBeUndefined();
  });
});

describe("useManagerLedger — waiting for the cursor (task_326)", () => {
  function setup(cursors: (string | undefined)[]) {
    const calls: RequestInit[] = [];
    let i = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        calls.push(init);
        const c = cursors[Math.min(i++, cursors.length - 1)];
        return new Response(JSON.stringify(body(c)), { status: 200 });
      }),
    );
    const qc = client();
    const wrapper = wrap(qc);
    const ledger = renderHook(() => useManagerLedger(CHAIN, MANAGER), { wrapper });
    const refresh = renderHook(() => useRefreshManager(MANAGER, CHAIN), { wrapper }).result.current;
    return { qc, ledger, refresh, calls };
  }

  it("is behind while the cursor is below the transaction's block, polls past the HTTP cache, and stops once caught up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { ledger, refresh, calls } = setup(["90", "95", "120"]);
    await waitFor(() => expect(ledger.result.current.data?.cursor).toBe(90n));
    expect(ledger.result.current.behind).toBe(false);
    expect(calls[0].cache).toBeUndefined();

    act(() => refresh(100n));
    await waitFor(() => expect(ledger.result.current.data?.cursor).toBe(95n));
    expect(ledger.result.current.behind).toBe(true);
    expect(calls[1].cache).toBe("no-store");

    // The poll, not a standing one: it brings the cursor past the block, then nothing more.
    await act(() => vi.advanceTimersByTimeAsync(LEDGER_CATCHUP_MS));
    await waitFor(() => expect(ledger.result.current.data?.cursor).toBe(120n));
    expect(ledger.result.current.behind).toBe(false);
    expect(calls[2].cache).toBe("no-store");
    const n = calls.length;
    await act(() => vi.advanceTimersByTimeAsync(LEDGER_CATCHUP_MS * 3));
    expect(calls.length).toBe(n);
  });

  it("an answer without a cursor is taken as before", async () => {
    const { ledger, refresh } = setup([undefined]);
    await waitFor(() => expect(ledger.result.current.data?.status).toBe("complete"));
    act(() => refresh(100n));
    await waitFor(() => expect(ledger.result.current.isFetching).toBe(false));
    expect(ledger.result.current.data?.cursor).toBeUndefined();
    expect(ledger.result.current.behind).toBe(false);
  });
});
