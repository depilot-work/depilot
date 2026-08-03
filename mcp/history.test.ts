import { describe, it, expect, vi, afterEach } from "vitest";
import type { Address, Hex } from "viem";

// The on-chain fallback is mocked at module scope: it is `src/lib/data/positionHistory.ts`, already
// covered by its own suite, and driving it here would only re-test viem. What matters is WHETHER this
// module reaches for it and what it reports when it does.
const scan = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/data/positionHistory", () => ({
  fetchPositionHistory: (...args: unknown[]) => scan.fn(...args),
}));

import { positionHistory } from "./history.js";

// The tool that answers "how much has this position earned". Its whole risk is the three-valued
// contract: an indexed manager with no events is a REAL answer, an index that cannot answer is NOT,
// and collapsing the two makes the agent state a confident wrong number. The scan fallback needs a
// salt, so a manager-wide request that can only fall back has to error rather than return a list that
// looks complete.

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const SALT = "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f" as Hex;

const ORACLE = { baseUrl: "https://api.envelop.is", enabled: true };

const LIVE = {
  chain_id: 42161,
  manager_address: MANAGER,
  salt: SALT,
  pool_id: "0x70bf44c3a9b6b047bf60e5a05968225dbf3d6a5b9e8a95a73727e48921e889c1",
  opened_at: 1784711609,
  entry_amount0: "7274",
  entry_amount1: "4758831",
  lifetime_fees0: "41",
  lifetime_fees1: "21904",
  events: [
    { kind: "open", time: 1784711609 },
    { kind: "recenter", time: 1784726900, tick_lower: 53400, tick_upper: 75300 },
    { kind: "fees", time: 1785692365, fees0: "41", fees1: "21904" },
  ],
};

function stubFetch(status: number, body: unknown) {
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

afterEach(() => {
  vi.unstubAllGlobals();
  scan.fn.mockReset();
});

describe("the index path", () => {
  it("maps a real oracle record and reports its source", async () => {
    stubFetch(200, [LIVE]);
    const r = await positionHistory(null as never, 42161, MANAGER, undefined, { oracle: ORACLE });
    expect(r.source).toBe("oracle");
    expect(r.positions).toHaveLength(1);
    const p = r.positions[0];
    expect(p.lifetimeFees0).toBe("41");
    expect(p.entryAmount0).toBe("7274");
    expect(p.openedAt).toBe(1784711609);
    expect(p.events.map((e) => e.kind)).toEqual(["open", "recenter", "fees"]);
  });

  it("keeps amounts as decimal strings, never numbers", async () => {
    // uint256. As JSON numbers these round above 2^53, and an agent quoting a rounded balance is worse
    // than one saying it does not know.
    stubFetch(200, [{ ...LIVE, entry_amount1: "4835449123456789012" }]);
    const r = await positionHistory(null as never, 42161, MANAGER, undefined, { oracle: ORACLE });
    expect(r.positions[0].entryAmount1).toBe("4835449123456789012");
  });

  it("passes a salt through to narrow to one position", async () => {
    const calls = stubFetch(200, [LIVE]);
    await positionHistory(null as never, 42161, MANAGER, SALT, { oracle: ORACLE });
    expect(calls[0]).toContain(`salt=${SALT}`);
  });

  it("honours the configured base URL", async () => {
    const calls = stubFetch(200, []);
    await positionHistory(null as never, 42161, MANAGER, SALT, {
      oracle: { baseUrl: "https://stage.api.envelop.is", enabled: true },
    });
    expect(calls[0]).toContain("https://stage.api.envelop.is/v2/managers/42161/");
  });

  it("restores ENVELOP_API_URL afterwards, including when it was unset", async () => {
    // The wrapper reads the base URL from the environment because it is shared with the web app; this
    // tool must not leave the process env mutated behind it.
    delete process.env.ENVELOP_API_URL;
    stubFetch(200, []);
    await positionHistory(null as never, 42161, MANAGER, SALT, { oracle: ORACLE });
    expect(process.env.ENVELOP_API_URL).toBeUndefined();

    process.env.ENVELOP_API_URL = "https://preset.example.com";
    stubFetch(200, []);
    await positionHistory(null as never, 42161, MANAGER, SALT, { oracle: ORACLE });
    expect(process.env.ENVELOP_API_URL).toBe("https://preset.example.com");
    delete process.env.ENVELOP_API_URL;
  });

  it("an indexed manager with nothing to report is a REAL answer, not a fallback", async () => {
    // The middle state. Falling back here would run the expensive scan for every freshly-opened
    // position; reporting it as an error would be a lie.
    stubFetch(200, []);
    const r = await positionHistory(null as never, 42161, MANAGER, undefined, { oracle: ORACLE });
    expect(r.source).toBe("oracle");
    expect(r.positions).toEqual([]);
    expect(r.fallbackReason).toBeUndefined();
  });
});

describe("when the index cannot answer", () => {
  const scanned = {
    events: [
      { kind: "open" as const, time: 100 },
      { kind: "fees" as const, time: 200, fees0: 7n, fees1: 8n },
    ],
    entry: { amount0: 1n, amount1: 2n },
    lifetimeFees0: 7n,
    lifetimeFees1: 8n,
    truncated: false,
  };

  it("falls back to the on-chain scan when a salt is available", async () => {
    stubFetch(500, {});
    scan.fn.mockResolvedValueOnce(scanned);
    const r = await positionHistory(null as never, 42161, MANAGER, SALT, { oracle: ORACLE });
    expect(scan.fn).toHaveBeenCalledTimes(1);
    expect(r.source).toBe("chain");
    expect(r.fallbackReason).toContain("500");
    expect(r.positions[0].lifetimeFees0).toBe("7");
    // bigints from the scan become decimal strings, matching the index path's shape exactly.
    expect(r.positions[0].entryAmount0).toBe("1");
    expect(r.positions[0].events.map((e) => e.kind)).toEqual(["open", "fees"]);
  });

  it("propagates truncated from the scan — a floor is not a total", async () => {
    stubFetch(503, {});
    scan.fn.mockResolvedValueOnce({ ...scanned, truncated: true });
    const r = await positionHistory(null as never, 42161, MANAGER, SALT, { oracle: ORACLE });
    expect(r.positions[0].truncated).toBe(true);
  });

  it("never reaches the scan while the index is answering", async () => {
    stubFetch(200, [LIVE]);
    await positionHistory(null as never, 42161, MANAGER, SALT, { oracle: ORACLE });
    expect(scan.fn).not.toHaveBeenCalled();
  });

  it("ERRORS on a manager-wide request rather than answering with less than asked", async () => {
    // The scan is per position. Silently narrowing to nothing would look exactly like "this manager has
    // no history", which is the one answer that must never be faked.
    stubFetch(404, { detail: "unknown manager" });
    await expect(
      positionHistory(null as never, 42161, MANAGER, undefined, { oracle: ORACLE }),
    ).rejects.toThrow(/call again with a salt/);
  });

  it("says WHY it fell back, distinguishing 'not indexed' from 'could not reach'", async () => {
    stubFetch(404, {});
    const deterministic = await positionHistory(null as never, 42161, MANAGER, undefined, { oracle: ORACLE }).catch(
      (e: Error) => e.message,
    );
    expect(deterministic).toContain("does not cover this manager");

    stubFetch(503, {});
    const transient = await positionHistory(null as never, 42161, MANAGER, undefined, { oracle: ORACLE }).catch(
      (e: Error) => e.message,
    );
    expect(transient).toContain("could not be reached");
  });

  it("skips the index entirely when it is disabled, and still refuses to fake an answer", async () => {
    const calls = stubFetch(200, [LIVE]);
    await expect(
      positionHistory(null as never, 42161, MANAGER, undefined, {
        oracle: { baseUrl: "https://api.envelop.is", enabled: false },
      }),
    ).rejects.toThrow(/oracle disabled/);
    expect(calls).toHaveLength(0);
  });
});
