import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// This hook exists so four list surfaces read a pool's APR through ONE cache entry instead of four
// fetches. The two things worth pinning are therefore: it asks for each pool exactly once however
// many times the id appears, and it stays silent (no requests) where the chain has no source at all
// — a list of chips is not the place to explain a missing indexer.

const fetchPoolQuery = vi.fn();
vi.mock("@/hooks/usePool", async (orig) => ({
  ...(await orig<typeof import("@/hooks/usePool")>()),
  fetchPoolQuery: (...a: unknown[]) => fetchPoolQuery(...a),
}));

const { usePoolAprs } = await import("./usePoolAprs");

const ARBITRUM = 42161; // gateway discovery, no subgraph
const SEPOLIA = 1301; // no discovery at all
const A = "0x864ABCA0A6202DBA5B8868772308DA953FF125B0F95015ADBF89AAF579E903A8";
const B = "0x70bf44c3a9a1a0d0a5b6e1c1e6f2b3a4c5d6e7f8091a2b3c4d5e6f708192a3b4c";

const apr = (pct: number, windowDays: number, source: "subgraph" | "gateway" = "gateway") => ({
  pool: null,
  apr: { pct, windowDays, source },
});

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  fetchPoolQuery.mockReset();
  fetchPoolQuery.mockImplementation((_chainId: number, poolId: string) =>
    Promise.resolve(poolId.toLowerCase() === A.toLowerCase() ? apr(4.11, 1) : apr(1.83, 14, "subgraph")),
  );
});
afterEach(() => vi.clearAllMocks());

describe("usePoolAprs", () => {
  it("returns each pool's APR and window, looked up case-insensitively", async () => {
    const { result } = renderHook(() => usePoolAprs(ARBITRUM, [A, B]), { wrapper });
    await waitFor(() => expect(result.current.get(A)).toBeDefined());

    expect(result.current.get(A)).toEqual({ pct: 4.11, windowDays: 1, source: "gateway" });
    // The caller holds the id in whatever case the lens returned it; the map must not care.
    expect(result.current.get(A.toLowerCase())).toEqual({ pct: 4.11, windowDays: 1, source: "gateway" });
    await waitFor(() => expect(result.current.get(B)).toEqual({ pct: 1.83, windowDays: 14, source: "subgraph" }));
  });

  it("fetches a repeated pool once", async () => {
    const { result } = renderHook(() => usePoolAprs(ARBITRUM, [A, A.toLowerCase(), B]), { wrapper });
    await waitFor(() => expect(result.current.get(B)).toBeDefined());

    const asked = fetchPoolQuery.mock.calls.map((c) => String(c[1]).toLowerCase());
    expect(new Set(asked)).toEqual(new Set([A.toLowerCase(), B.toLowerCase()]));
    expect(asked.length).toBe(2);
  });

  it("asks for nothing on a chain with no discovery", async () => {
    const { result } = renderHook(() => usePoolAprs(SEPOLIA, [A, B]), { wrapper });
    await waitFor(() => expect(result.current.hasSource).toBe(false));

    expect(fetchPoolQuery).not.toHaveBeenCalled();
    expect(result.current.get(A)).toBeUndefined();
  });

  it("reports an unanswered pool as unknown rather than zero", async () => {
    fetchPoolQuery.mockImplementation((_c: number, poolId: string) =>
      Promise.resolve(poolId.toLowerCase() === A.toLowerCase() ? apr(4.11, 1) : { pool: null }),
    );
    const { result } = renderHook(() => usePoolAprs(ARBITRUM, [A, B]), { wrapper });
    await waitFor(() => expect(result.current.get(A)).toBeDefined());

    expect(result.current.get(B)).toBeUndefined();
  });

  it("tells a pool still loading from one answered, and keeps a refused record's reason", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    fetchPoolQuery.mockImplementation(async (_c: number, poolId: string) => {
      if (poolId.toLowerCase() === A.toLowerCase()) return { pool: null, poolError: "rejected", reason: "impossible-balance" };
      await gate;
      return apr(1.83, 14);
    });
    const { result } = renderHook(() => usePoolAprs(ARBITRUM, [A, B]), { wrapper });
    await waitFor(() => expect(result.current.rejected(A)).toBe("impossible-balance"));
    expect(result.current.pending(A)).toBe(false);
    expect(result.current.pending(B)).toBe(true);

    release();
    await waitFor(() => expect(result.current.pending(B)).toBe(false));
    expect(result.current.rejected(B)).toBeUndefined();
  });

  it("is never pending on a chain with no source", () => {
    const { result } = renderHook(() => usePoolAprs(SEPOLIA, [A]), { wrapper });
    expect(result.current.pending(A)).toBe(false);
  });
});
