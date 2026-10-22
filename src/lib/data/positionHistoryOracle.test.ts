import { describe, it, expect, vi, afterEach } from "vitest";
import {
  fetchManagerHistory,
  OracleHistoryUnavailable,
  toOraclePositions,
} from "./positionHistoryOracle";

// LIVE below is a real record, trimmed, from
// GET https://api.envelop.is/v2/managers/42161/0x60723973abf3bbc2ce7eb4400b728390d55e264b/history
// — the reference Volatile manager both this task and the oracle's own acceptance criteria use.

const LIVE = {
  chain_id: 42161,
  manager_address: "0x60723973abf3bbc2ce7eb4400b728390d55e264b",
  salt: "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f",
  pool_id: "0x70bf44c3a9b6b047bf60e5a05968225dbf3d6a5b9e8a95a73727e48921e889c1",
  opened_at: 1784711609,
  entry_amount0: "7274",
  entry_amount1: "4758831",
  lifetime_fees0: "0",
  lifetime_fees1: "0",
  events: [
    { kind: "open", time: 1784711609 },
    { kind: "recenter", time: 1784726900, tick_lower: 53400, tick_upper: 75300 },
    { kind: "recenter", time: 1784806472, tick_lower: 63840, tick_upper: 66000 },
  ],
};

describe("toOraclePositions", () => {
  it("maps a real record", () => {
    expect(toOraclePositions([LIVE])).toEqual([
      {
        chainId: 42161,
        manager: "0x60723973abf3bbc2ce7eb4400b728390d55e264b",
        salt: "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f",
        poolId: "0x70bf44c3a9b6b047bf60e5a05968225dbf3d6a5b9e8a95a73727e48921e889c1",
        openedAt: 1784711609,
        entryAmount0: "7274",
        entryAmount1: "4758831",
        lifetimeFees0: "0",
        lifetimeFees1: "0",
        events: [
          { kind: "open", time: 1784711609 },
          { kind: "recenter", time: 1784726900, tickLower: 53400, tickUpper: 75300 },
          { kind: "recenter", time: 1784806472, tickLower: 63840, tickUpper: 66000 },
        ],
      },
    ]);
  });

  it("keeps amounts as strings", () => {
    // The whole reason they are strings on the wire: as a JSON number this one is rounded by
    // JSON.parse before any of our code sees it.
    const [p] = toOraclePositions([{ ...LIVE, entry_amount1: "4835449123456789012" }]);
    expect(p.entryAmount1).toBe("4835449123456789012");
  });

  it("leaves an unavailable entry amount absent rather than zero", () => {
    // null here means "the price to split the liquidity by was unavailable at that block". Turning
    // it into 0 would report a free position and an infinite impermanent loss against it.
    const [p] = toOraclePositions([{ ...LIVE, entry_amount0: null, entry_amount1: null }]);
    expect(p.entryAmount0).toBeUndefined();
    expect(p.entryAmount1).toBeUndefined();
  });

  it("defaults lifetime fees to zero, because no fee events IS zero", () => {
    const [p] = toOraclePositions([{ ...LIVE, lifetime_fees0: null, lifetime_fees1: undefined }]);
    expect(p.lifetimeFees0).toBe("0");
    expect(p.lifetimeFees1).toBe("0");
  });

  it("accepts a position with no timestamps", () => {
    // Chains without a block-time feed in the oracle (everything except 1 and 42161) answer with
    // null times and no open marker. The position is still real and its amounts still usable.
    const [p] = toOraclePositions([
      { ...LIVE, opened_at: null, events: [{ kind: "recenter", time: null, tick_lower: 1, tick_upper: 2 }] },
    ]);
    expect(p.openedAt).toBeUndefined();
    expect(p.events).toEqual([{ kind: "recenter", tickLower: 1, tickUpper: 2 }]);
  });

  it("drops an amount that is not a plain decimal string", () => {
    // Everything downstream ends in BigInt(), which throws on any of these.
    for (const bad of ["0x1f", "1e18", "-1", "1.5", "", "  12", 12]) {
      const [p] = toOraclePositions([{ ...LIVE, entry_amount0: bad }]);
      expect(p.entryAmount0, String(bad)).toBeUndefined();
    }
  });

  it("drops an event kind this build does not know", () => {
    // The chart layer switches on `kind`; an unknown one would fall through its default branch and
    // be placed on the timeline as a fee point worth nothing.
    const [p] = toOraclePositions([{ ...LIVE, events: [{ kind: "withdrawn", time: 1 }, { kind: "fees", time: 2, fees0: "1", fees1: "2" }] }]);
    expect(p.events).toEqual([{ kind: "fees", time: 2, fees0: "1", fees1: "2" }]);
  });

  it("maps a move with its direction, counterpart and liquidity, and drops one without a direction (task_165)", () => {
    const other = "0x" + "bb".repeat(32);
    const [p] = toOraclePositions([
      {
        ...LIVE,
        events: [
          { kind: "move", time: 5, direction: "out", counterpart_salt: other, liquidity: "717932" },
          { kind: "move", time: 6, counterpart_salt: other },
        ],
      },
    ]);
    expect(p.events).toEqual([{ kind: "move", time: 5, direction: "out", counterpartSalt: other, liquidity: "717932" }]);
  });

  it("drops rows it cannot map", () => {
    expect(
      toOraclePositions([
        { ...LIVE, manager_address: "not-an-address" },
        { ...LIVE, salt: "0xshort" },
        { ...LIVE, chain_id: 0 },
        { ...LIVE, chain_id: undefined },
        null,
        "nonsense",
      ]),
    ).toEqual([]);
  });

  it("survives a non-array body", () => {
    expect(toOraclePositions({ detail: "Chain 999999 carries no LP manager history" })).toEqual([]);
    expect(toOraclePositions(null)).toEqual([]);
  });
});

describe("fetchManagerHistory", () => {
  afterEach(() => vi.unstubAllGlobals());

  const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as const;

  function stubFetch(...responses: Array<{ status: number; body?: unknown }>) {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      calls.push(String(input));
      const r = responses[Math.min(calls.length - 1, responses.length - 1)];
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: async () => r.body,
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  it("requests the manager-level endpoint and maps the rows", async () => {
    const calls = stubFetch({ status: 200, body: [LIVE] });
    const positions = await fetchManagerHistory(42161, MANAGER);
    expect(positions).toHaveLength(1);
    expect(calls[0]).toContain("/v2/managers/42161/" + MANAGER + "/history");
    expect(calls[0]).toContain("page=1");
    expect(calls[0]).not.toContain("salt=");
  });

  it("passes ?salt= through", async () => {
    const calls = stubFetch({ status: 200, body: [LIVE] });
    await fetchManagerHistory(42161, MANAGER, LIVE.salt as `0x${string}`);
    expect(calls[0]).toContain("salt=" + LIVE.salt);
  });

  it("returns an empty list for a known manager with nothing indexed", async () => {
    // The three-state contract's middle case: this must NOT throw, or the caller falls back to the
    // scan for every freshly-opened position.
    stubFetch({ status: 200, body: [] });
    await expect(fetchManagerHistory(42161, MANAGER)).resolves.toEqual([]);
  });

  it("marks 400 and 404 deterministic", async () => {
    for (const status of [400, 404]) {
      stubFetch({ status, body: { detail: "nope" } });
      const err = await fetchManagerHistory(42161, MANAGER).catch((e) => e);
      expect(err).toBeInstanceOf(OracleHistoryUnavailable);
      expect(err.deterministic, String(status)).toBe(true);
    }
  });

  it("marks a server failure transient", async () => {
    stubFetch({ status: 500, body: { detail: "boom" } });
    const err = await fetchManagerHistory(42161, MANAGER).catch((e) => e);
    expect(err).toBeInstanceOf(OracleHistoryUnavailable);
    expect(err.deterministic).toBe(false);
  });

  it("marks a network failure transient", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("fetch failed"); }));
    const err = await fetchManagerHistory(42161, MANAGER).catch((e) => e);
    expect(err).toBeInstanceOf(OracleHistoryUnavailable);
    expect(err.deterministic).toBe(false);
  });

  it("stops paging on a short page", async () => {
    const calls = stubFetch({ status: 200, body: [LIVE] });
    await fetchManagerHistory(42161, MANAGER);
    expect(calls).toHaveLength(1);
  });
});

describe("toOraclePositions — lives (task_188)", () => {
  const LIFE = {
    opened_block: 100,
    opened_at: 1784711609,
    closed_block: 200,
    closed_at: 1784800000,
    pool_id: LIVE.pool_id,
    entry_amount0: "10",
    entry_amount1: "20",
    lifetime_fees0: "3",
    lifetime_fees1: "0",
  };

  it("maps each opening; an open one has no closedAt and closed=false", () => {
    const [p] = toOraclePositions([
      { ...LIVE, lives: [LIFE, { ...LIFE, closed_block: null, closed_at: null, entry_amount0: null }] },
    ]);
    expect(p.lives).toEqual([
      {
        openedAt: 1784711609,
        closedAt: 1784800000,
        closed: true,
        poolId: LIVE.pool_id,
        entryAmount0: "10",
        entryAmount1: "20",
        lifetimeFees0: "3",
        lifetimeFees1: "0",
      },
      // One unknown leg: no entry at all, never half a basket.
      { openedAt: 1784711609, closed: false, poolId: LIVE.pool_id, lifetimeFees0: "3", lifetimeFees1: "0" },
    ]);
  });

  it("null from the API (cannot cut) and an old API without the field are both 'absent'", () => {
    expect(toOraclePositions([{ ...LIVE, lives: null }])[0].lives).toBeUndefined();
    expect(toOraclePositions([LIVE])[0].lives).toBeUndefined();
  });

  it("one malformed opening drops the whole list: a list with a hole would cut fees wrongly", () => {
    const [p] = toOraclePositions([{ ...LIVE, lives: [LIFE, { ...LIFE, lifetime_fees0: 1.5 }] }]);
    expect(p.lives).toBeUndefined();
  });
});
