import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Address, Hex } from "viem";

// The whole value of this hook is one decision — did the index answer for THIS position, or must the
// browser go and scan 183 RPC calls' worth of logs? Everything below tests that decision, because
// getting it wrong is either a blank card over a year of history or the request burst this feature
// exists to remove.

const fetchManagerHistoryFromApi = vi.fn();
const fetchPositionHistory = vi.fn();

vi.mock("@/lib/data/positionHistoryApi", async (orig) => ({
  ...(await orig<typeof import("@/lib/data/positionHistoryApi")>()),
  fetchManagerHistoryFromApi: (...a: unknown[]) => fetchManagerHistoryFromApi(...a),
}));
vi.mock("@/lib/data/positionHistory", () => ({
  fetchPositionHistory: (...a: unknown[]) => fetchPositionHistory(...a),
}));
vi.mock("wagmi", () => ({ usePublicClient: () => ({}) }));
vi.mock("@/lib/contracts", () => ({ factoryFromBlock: () => 0n }));

const { usePositionHistory } = await import("./usePositionHistory");

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const SALT = "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f" as Hex;
const CHAIN = 42161;

const indexed = { events: [{ kind: "open" as const, time: 1 }], lifetimeFees0: 41n, lifetimeFees1: 21904n, truncated: false };
const scanned = { events: [], lifetimeFees0: 7n, lifetimeFees1: 8n, truncated: true };

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const setup = (salt: Hex = SALT) =>
  renderHook(() => usePositionHistory(MANAGER, CHAIN, salt, 0n), { wrapper });

beforeEach(() => {
  fetchManagerHistoryFromApi.mockReset();
  fetchPositionHistory.mockReset();
  fetchPositionHistory.mockResolvedValue(scanned);
});
afterEach(() => vi.clearAllMocks());

describe("usePositionHistory", () => {
  it("does nothing until load() is called", () => {
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", positions: {} });
    const { result } = setup();
    expect(fetchManagerHistoryFromApi).not.toHaveBeenCalled();
    expect(fetchPositionHistory).not.toHaveBeenCalled();
    expect(result.current.loaded).toBe(false);
  });

  it("serves the indexed history and never scans", async () => {
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", positions: { [SALT]: indexed } });
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.data).toEqual(indexed);
    expect(result.current.source).toBe("oracle");
    expect(result.current.data?.truncated).toBe(false);
    expect(fetchPositionHistory).not.toHaveBeenCalled();
  });

  it("treats an indexed position with an empty timeline as a real answer", async () => {
    // The middle state of the three-valued contract. A position that exists has at least its open
    // marker, so an empty timeline under a PRESENT salt means nothing has happened yet — running the
    // scan here would fire the burst for every freshly-opened position.
    const empty = { events: [], lifetimeFees0: 0n, lifetimeFees1: 0n, truncated: false };
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", positions: { [SALT]: empty } });
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.data).toEqual(empty);
    expect(fetchPositionHistory).not.toHaveBeenCalled();
  });

  it("falls back to the scan when the index cannot answer", async () => {
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "unsupported", positions: {}, reason: "envelop oracle 404" });
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.data).toEqual(scanned));
    expect(result.current.source).toBe("browser");
    expect(fetchPositionHistory).toHaveBeenCalledTimes(1);
  });

  it("falls back when the manager is indexed but this salt is missing", async () => {
    // The grabber has not caught up with a position opened seconds ago. An empty answer for a
    // position that demonstrably exists is not "no activity" — it is "not yet indexed".
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", positions: { "0xother": indexed } });
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(fetchPositionHistory).toHaveBeenCalledTimes(1));
    expect(result.current.source).toBe("browser");
  });

  it("matches the salt case-insensitively", async () => {
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", positions: { [SALT]: indexed } });
    const { result } = setup(SALT.toUpperCase() as Hex);
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.source).toBe("oracle"));
    expect(fetchPositionHistory).not.toHaveBeenCalled();
  });

  it("makes ONE oracle request for every position of a manager", async () => {
    // Three cards on a page share the query key, so a screenful costs one request, and one card's
    // click serves the rest.
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", positions: { [SALT]: indexed } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const shared = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => [
        usePositionHistory(MANAGER, CHAIN, SALT, 0n),
        usePositionHistory(MANAGER, CHAIN, SALT, 0n),
        usePositionHistory(MANAGER, CHAIN, SALT, 0n),
      ],
      { wrapper: shared },
    );

    await act(async () => { await result.current[0].load(); });
    await waitFor(() => expect(result.current[1].loaded).toBe(true));
    // The other two cards render without their own click.
    expect(result.current[2].data).toEqual(indexed);
    expect(fetchManagerHistoryFromApi).toHaveBeenCalledTimes(1);
  });

  it("does not surface an unanswerable index as an error", async () => {
    // The card would show it in red, over a position that is about to render fine from the scan.
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "unsupported", positions: {} });
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.error).toBeUndefined();
  });

  it("reports a scan failure, since that one has no fallback left", async () => {
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "unsupported", positions: {} });
    fetchPositionHistory.mockRejectedValue(new Error("rpc 429"));
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.error?.message).toBe("rpc 429"));
  });

  it("flags a stale indexed answer", async () => {
    fetchManagerHistoryFromApi.mockResolvedValue({ source: "oracle", stale: true, positions: { [SALT]: indexed } });
    const { result } = setup();
    await act(async () => { await result.current.load(); });

    await waitFor(() => expect(result.current.stale).toBe(true));
  });
});
