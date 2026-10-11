import { describe, expect, it } from "vitest";
import { graphHistorySource, type Queryer } from "./graphHistory.js";
import { graphOperatorsSource } from "./operators.js";
import { SourceUnavailable } from "./types.js";

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as const;
const SALT = "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f" as const;
const POOL = "0x70bf44c3a9b6b047bf60e5a05968225dbf3d6a5b9e8a95a73727e48921e889c1" as const;

/** Answers by matching the shape of the query rather than by executing SQL — the assembly above it is
 *  what these tests are about, and a real database would only make them slower and flakier. */
function fakeDb(tables: {
  cursor?: number | null;
  managerRows?: number;
  deltas?: object[];
  events?: object[];
}): Queryer {
  return {
    async query<R extends object>(text: string): Promise<{ rows: R[] }> {
      if (text.includes("cursors")) {
        return { rows: [{ block_num: tables.cursor ?? null }] as unknown as R[] };
      }
      if (text.includes("manager_deployed")) {
        return { rows: [{ n: String(tables.managerRows ?? 1) }] as unknown as R[] };
      }
      if (text.includes("position_delta")) return { rows: (tables.deltas ?? []) as R[] };
      return { rows: (tables.events ?? []) as R[] };
    },
  };
}

const schemaFor = (chainId: number) => (chainId === 42161 ? "arb" : undefined);

describe("graph history source", () => {
  it("declines a chain it does not cover, and says so deterministically", async () => {
    const s = graphHistorySource({ enabled: true, schemaFor, db: fakeDb({}) });
    await expect(s.fetch({ chainId: 999, manager: MANAGER })).rejects.toMatchObject({
      name: "SourceUnavailable",
      deterministic: true,
    });
  });

  it("declines while it has no cursor at all, and calls that transient", async () => {
    const s = graphHistorySource({ enabled: true, schemaFor, db: fakeDb({ cursor: null }) });
    await expect(s.fetch({ chainId: 42161, manager: MANAGER })).rejects.toMatchObject({
      name: "SourceUnavailable",
      deterministic: false,
    });
  });

  // The subtle one. For a manager the index has never seen, an empty history is far more likely to mean
  // "ingestion has not reached its deployment" than "this manager has done nothing ever". Answering
  // "no history" there would be a confident lie, so the source declines and the proven service answers.
  it("declines for a manager it has never seen rather than inventing an empty history", async () => {
    const s = graphHistorySource({ enabled: true, schemaFor, db: fakeDb({ cursor: 487_600_000, managerRows: 0 }) });
    await expect(s.fetch({ chainId: 42161, manager: MANAGER })).rejects.toBeInstanceOf(SourceUnavailable);
  });

  // task_114: "never seen" is transient for a contract ingestion may not have reached, and permanent
  // for an address that is not a contract at all — the difference between a 503 and a 404.
  it("calls the miss transient for a contract and permanent for an address with no code", async () => {
    const db = fakeDb({ cursor: 487_600_000, managerRows: 0 });
    const contract = graphHistorySource({ enabled: true, schemaFor, db, hasCode: async () => true });
    const nothing = graphHistorySource({ enabled: true, schemaFor, db, hasCode: async () => false });
    const unknown = graphHistorySource({ enabled: true, schemaFor, db, hasCode: async () => { throw new Error("rpc down"); } });
    await expect(contract.fetch({ chainId: 42161, manager: MANAGER })).rejects.toMatchObject({ deterministic: false });
    await expect(nothing.fetch({ chainId: 42161, manager: MANAGER })).rejects.toMatchObject({ deterministic: true, message: expect.stringContaining("not a manager") });
    await expect(unknown.fetch({ chainId: 42161, manager: MANAGER })).rejects.toMatchObject({ deterministic: false });
  });

  // ...but for a manager it does know, no rows is a real answer and must not fall through.
  it("answers with an empty list for a known manager that has no positions", async () => {
    const s = graphHistorySource({ enabled: true, schemaFor, db: fakeDb({ cursor: 487_600_000, managerRows: 1 }) });
    const res = await s.fetch({ chainId: 42161, manager: MANAGER });
    expect(res.data).toEqual([]);
    expect(res.indexedToBlock).toBe(487_600_000);
  });

  it("assembles a position, sums its fees and orders its events", async () => {
    const s = graphHistorySource({
      enabled: true,
      schemaFor,
      db: fakeDb({
        cursor: 487_600_000,
        deltas: [
          {
            salt: SALT,
            pool_id: POOL,
            block_number: "486482005",
            block_timestamp: "1784711609",
            log_index: 11,
            liquidity_delta: "717932",
          },
        ],
        // Deliberately out of order, and with the recenter sharing a block AND a timestamp with the
        // fees it realised — the case that has no answer if events are ordered by time.
        events: [
          { salt: SALT, kind: "recenter", block_number: "486600000", log_index: 5, block_timestamp: "1784806472", fees0: null, fees1: null, tick_lower: 58800, tick_upper: 70800 },
          { salt: SALT, kind: "fees", block_number: "486520000", log_index: 3, block_timestamp: "1784726900", fees0: "1000", fees1: "2000", tick_lower: null, tick_upper: null },
          { salt: SALT, kind: "fees", block_number: "486600000", log_index: 4, block_timestamp: "1784806472", fees0: "500", fees1: "7", tick_lower: null, tick_upper: null },
        ],
      }),
    });

    const { data, indexedToBlock } = await s.fetch({ chainId: 42161, manager: MANAGER });
    expect(indexedToBlock).toBe(487_600_000);
    expect(data).toHaveLength(1);

    const p = data[0];
    expect(p.poolId).toBe(POOL);
    expect(p.openedAt).toBe(1784711609);
    // Summed as decimal strings: going through Number would round above 2^53, and these are base units.
    expect(p.lifetimeFees0).toBe("1500");
    expect(p.lifetimeFees1).toBe("2007");
    // A recenter realises the fees it then reports, so within one block the fees log comes first. Only
    // (block_number, log_index) can say that; the timestamps are identical.
    expect(p.events.map((e) => e.kind)).toEqual(["open", "fees", "fees", "recenter"]);
    // Absent, not zero: v4's ModifyLiquidity carries a liquidity delta, not token amounts, and this
    // index does not read the pool price needed to split it.
    expect(p.entryAmount0).toBeUndefined();
    expect(p.entryAmount1).toBeUndefined();
  });
});

describe("graph history source — moves (task_165)", () => {
  it("shows a move on both positions: out with the salt it went to, in with the salt it came from", async () => {
    const OTHER = "0x" + "bb".repeat(32);
    const s = graphHistorySource({
      enabled: true,
      schemaFor,
      db: fakeDb({
        cursor: 487_600_000,
        deltas: [
          { salt: SALT, pool_id: POOL, block_number: "486482005", block_timestamp: "1784711609", log_index: 11, liquidity_delta: "717932" },
          { salt: SALT, pool_id: POOL, block_number: "486700000", block_timestamp: "1784900000", log_index: 2, liquidity_delta: "-717932" },
          { salt: OTHER, pool_id: POOL, block_number: "486700000", block_timestamp: "1784900000", log_index: 4, liquidity_delta: "700000" },
        ],
        events: [
          { salt: SALT, kind: "move_out", block_number: "486700000", log_index: 6, block_timestamp: "1784900000", fees0: null, fees1: null, tick_lower: null, tick_upper: null, counterpart: OTHER, liquidity: "717932" },
          { salt: OTHER, kind: "move_in", block_number: "486700000", log_index: 6, block_timestamp: "1784900000", fees0: null, fees1: null, tick_lower: null, tick_upper: null, counterpart: SALT, liquidity: "717932" },
        ],
      }),
    });
    const { data } = await s.fetch({ chainId: 42161, manager: MANAGER });
    const from = data.find((p) => p.salt === SALT)!;
    const to = data.find((p) => p.salt === OTHER)!;
    expect(from.events.map((e) => e.kind)).toEqual(["open", "move"]);
    expect(from.events[1]).toMatchObject({ kind: "move", direction: "out", counterpartSalt: OTHER, liquidity: "717932", time: 1784900000 });
    expect(to.events.map((e) => e.kind)).toEqual(["open", "move"]);
    expect(to.events[1]).toMatchObject({ direction: "in", counterpartSalt: SALT });
  });

  it("asks liquidity_moved for both sides of the salt filter", async () => {
    const seen: string[] = [];
    const db: Queryer = {
      async query<R extends object>(text: string) {
        seen.push(text);
        if (text.includes("cursors")) return { rows: [{ block_num: 487_600_000 }] as unknown as R[] };
        if (text.includes("manager_deployed")) return { rows: [{ n: "1" }] as unknown as R[] };
        return { rows: [] as R[] };
      },
    };
    await graphHistorySource({ enabled: true, schemaFor, db }).fetch({ chainId: 42161, manager: MANAGER, salt: SALT as `0x${string}` });
    const q = seen.find((t) => t.includes("liquidity_moved"))!;
    expect(q).toContain("from_salt AS salt");
    expect(q).toContain("SELECT to_salt, 'move_in', from_salt");
    expect(q).toMatch(/\) m\s+WHERE manager = \$1 AND salt = \$2/);
  });
});

describe("graph operators source", () => {
  it("returns only operators whose last word was allowed, and never reports itself partial", async () => {
    const s = graphOperatorsSource({
      enabled: true,
      schemaFor,
      db: fakeDb({
        cursor: 487_600_000,
        events: [
          { operator: "0xd5228c948036ebe777b95f0124548882cbef05d2", allowed: true },
          { operator: "0x000000000000000000000000000000000000dead", allowed: false },
        ],
      }),
    });
    const { data, indexedToBlock } = await s.fetch({ chainId: 42161, manager: MANAGER });
    expect(data.operators).toEqual(["0xd5228c948036ebe777b95f0124548882cbef05d2"]);
    // The log scan has to admit it may have missed a revocation. An ordered fold in SQL does not.
    expect(data.partial).toBe(false);
    expect(indexedToBlock).toBe(487_600_000);
  });
});

describe("graphHistorySource — staleness budget", () => {
  const rows = (n: number) => ({ rows: Array.from({ length: n }, () => ({ n: "1" })) as never });
  const db = (cursor: number): Queryer => ({
    query: async (text: string) => {
      if (text.includes("cursors")) return { rows: [{ block_num: String(cursor) }] } as never;
      if (text.includes("manager_deployed")) return rows(1) as never;
      return { rows: [] } as never;
    },
  });
  const q = { chainId: 130, manager: MANAGER };

  // The failure this exists for: a claim lands on chain, the sink stopped an hour earlier, and the
  // index answers "no fees" as though that were the state of the world.
  it("declines when the index is further behind than its budget", async () => {
    const src = graphHistorySource({
      enabled: true,
      schemaFor: () => "uni",
      db: db(58_287_067),
      maxLagBlocksFor: () => 600,
      headFor: async () => 58_290_363n,
    });
    await expect(src.fetch(q)).rejects.toThrow(/behind chain head/);
  });

  it("answers when it is inside the budget", async () => {
    const src = graphHistorySource({
      enabled: true,
      schemaFor: () => "uni",
      db: db(58_290_000),
      maxLagBlocksFor: () => 600,
      headFor: async () => 58_290_363n,
    });
    await expect(src.fetch(q)).resolves.toBeDefined();
  });

  // Failing to read the head makes the lag unmeasurable, not the index stale. Knocking the primary
  // source out on an RPC hiccup would be a worse failure than the one being prevented.
  it("still answers when the head cannot be read", async () => {
    const src = graphHistorySource({
      enabled: true,
      schemaFor: () => "uni",
      db: db(1),
      maxLagBlocksFor: () => 600,
      headFor: async () => {
        throw new Error("RPC down");
      },
    });
    await expect(src.fetch(q)).resolves.toBeDefined();
  });

  it("answers unchanged when no budget is configured for the chain", async () => {
    const src = graphHistorySource({
      enabled: true,
      schemaFor: () => "uni",
      db: db(1),
      maxLagBlocksFor: () => undefined,
      headFor: async () => 58_290_363n,
    });
    await expect(src.fetch(q)).resolves.toBeDefined();
  });
});
