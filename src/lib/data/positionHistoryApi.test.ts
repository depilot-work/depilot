import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchManagerHistoryFromApi, saltKey, toPositionHistory } from "./positionHistoryApi";
import type { OraclePosition } from "./positionHistoryOracle";

const SALT = "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f" as const;
const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as const;

const POSITION: OraclePosition = {
  chainId: 42161,
  manager: MANAGER,
  salt: SALT,
  poolId: "0x70bf44c3a9b6b047bf60e5a05968225dbf3d6a5b9e8a95a73727e48921e889c1",
  openedAt: 1784711609,
  entryAmount0: "7274",
  entryAmount1: "4758831",
  lifetimeFees0: "41",
  lifetimeFees1: "21904",
  events: [
    { kind: "open", time: 1784711609 },
    { kind: "recenter", time: 1784726900, tickLower: 53400, tickUpper: 75300 },
    { kind: "fees", time: 1785692365, fees0: "41", fees1: "21904" },
  ],
};

describe("toPositionHistory", () => {
  it("turns the wire strings back into bigints", () => {
    const h = toPositionHistory(POSITION);
    expect(h.lifetimeFees0).toBe(41n);
    expect(h.lifetimeFees1).toBe(21904n);
    expect(h.entry).toEqual({ amount0: 7274n, amount1: 4758831n });
    expect(h.events[2]).toEqual({ kind: "fees", time: 1785692365, fees0: 41n, fees1: 21904n });
  });

  it("keeps a uint256 that a JSON number would have rounded", () => {
    const h = toPositionHistory({ ...POSITION, entryAmount1: "4835449123456789012" });
    expect(h.entry?.amount1).toBe(4835449123456789012n);
  });

  it("never reports truncated on the indexed path", () => {
    // The "some earlier history may be omitted" caveat belongs to the scan. An index has the whole
    // history, which is the point of moving off-chain.
    expect(toPositionHistory(POSITION).truncated).toBe(false);
  });

  it("drops the entry basket unless BOTH sides are known", () => {
    // One known leg is not a basket: the IL comparison would price the missing side as free.
    expect(toPositionHistory({ ...POSITION, entryAmount0: undefined }).entry).toBeUndefined();
    expect(toPositionHistory({ ...POSITION, entryAmount1: undefined }).entry).toBeUndefined();
  });

  it("carries a timeless event through without inventing a time", () => {
    // Chains with no block-time feed in the oracle. feeEvents.ts already counts a missing time into
    // `omitted`, so this degrades the way the scan path already does when getBlock fails.
    const h = toPositionHistory({ ...POSITION, openedAt: undefined, events: [{ kind: "recenter", tickLower: 1, tickUpper: 2 }] });
    expect(h.events).toEqual([{ kind: "recenter", tickLower: 1, tickUpper: 2 }]);
  });

  it("synthesises no block numbers", () => {
    // Nothing renders them, and a fake 0n would sort a real timeline wrongly if anything ever did.
    for (const e of toPositionHistory(POSITION).events) expect(e.block).toBeUndefined();
  });
});

describe("fetchManagerHistoryFromApi", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(status: number, body: unknown) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | RequestInfo) => {
        calls.push(String(input));
        return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
      }),
    );
    return calls;
  }

  it("calls our own proxy, not the oracle", async () => {
    const calls = stub(200, { source: "oracle", positions: [POSITION] });
    await fetchManagerHistoryFromApi(42161, MANAGER);
    expect(calls[0]).toBe(`/api/managers/42161/${MANAGER}/history`);
  });

  it("indexes positions by lowercased salt", async () => {
    stub(200, { source: "oracle", positions: [{ ...POSITION, salt: SALT.toUpperCase() }] });
    const h = await fetchManagerHistoryFromApi(42161, MANAGER);
    expect(Object.keys(h.positions)).toEqual([saltKey(SALT)]);
  });

  it("keeps an empty oracle answer distinguishable from a failure", async () => {
    // This is the middle state of the three-valued contract: the manager is known and the index has
    // nothing. The caller must render "no activity yet" rather than start the scan.
    stub(200, { source: "oracle", positions: [] });
    const h = await fetchManagerHistoryFromApi(42161, MANAGER);
    expect(h.source).toBe("oracle");
    expect(h.positions).toEqual({});
  });

  it("passes the stale flag through", async () => {
    stub(200, { source: "oracle", positions: [POSITION], stale: true });
    expect((await fetchManagerHistoryFromApi(42161, MANAGER)).stale).toBe(true);
  });

  it("reports unsupported when the route says so", async () => {
    stub(200, { source: "unsupported", reason: "envelop oracle 404", positions: [] });
    const h = await fetchManagerHistoryFromApi(42161, MANAGER);
    expect(h.source).toBe("unsupported");
    expect(h.reason).toBe("envelop oracle 404");
  });

  it("never throws on a transport failure", async () => {
    // A red error on the card would be wrong: the caller is about to render fine from the scan.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    expect((await fetchManagerHistoryFromApi(42161, MANAGER)).source).toBe("unsupported");
  });

  it("treats a non-200 and a malformed body as unsupported", async () => {
    stub(500, { boom: true });
    expect((await fetchManagerHistoryFromApi(42161, MANAGER)).source).toBe("unsupported");
    stub(200, "not an object");
    expect((await fetchManagerHistoryFromApi(42161, MANAGER)).source).toBe("unsupported");
    stub(200, { source: "oracle" });
    expect((await fetchManagerHistoryFromApi(42161, MANAGER)).positions).toEqual({});
  });
});

describe("fetchManagerHistoryFromApi — provenance", () => {
  // Before the cascade the client accepted `source: "oracle"` and nothing else, so an answer served
  // from the Substreams index would have been discarded as "cannot answer" and every card on screen
  // would have fallen back to a 183-call browser scan.
  it("accepts an answer from the index and carries how current it is", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        source: "graph",
        indexedToBlock: 58127233,
        degraded: [],
        positions: [{ chainId: 130, manager: MANAGER, salt: SALT, lifetimeFees0: "0", lifetimeFees1: "0", events: [] }],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const h = await fetchManagerHistoryFromApi(130, MANAGER);
    expect(h.source).toBe("graph");
    expect(h.indexedToBlock).toBe(58127233);
    expect(Object.keys(h.positions)).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("keeps the degradation trail so the app can say why the index did not answer", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        source: "oracle",
        degraded: [{ source: "graph", reason: "chain 42161 is not covered by the index" }],
        positions: [],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const h = await fetchManagerHistoryFromApi(42161, MANAGER);
    expect(h.source).toBe("oracle");
    expect(h.degraded?.[0].reason).toContain("not covered");
    vi.unstubAllGlobals();
  });

  it("still treats an unknown source as unsupported, so the caller scans", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ source: "vibes", positions: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    expect((await fetchManagerHistoryFromApi(1, MANAGER)).source).toBe("unsupported");
    vi.unstubAllGlobals();
  });
});
