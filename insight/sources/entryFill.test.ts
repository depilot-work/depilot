import { describe, expect, it, vi } from "vitest";
import type { OraclePosition } from "@/lib/data/positionHistoryOracle";
import { withEntryFrom } from "./entryFill.js";
import type { Source } from "./types.js";
import type { HistoryQuery } from "./graphHistory.js";

// task_165: the index has no entry basket by construction, so on 1 and 130 get_position_history came
// back without entryAmount0/1 for every position while the oracle one step down had both.
const q: HistoryQuery = { chainId: 130, manager: "0x7c77e35faed086b948e68cd2ab534991995c3b3b" };
const pos = (salt: string, extra: Partial<OraclePosition> = {}): OraclePosition => ({
  chainId: 130,
  manager: q.manager,
  salt: salt as `0x${string}`,
  lifetimeFees0: "0",
  lifetimeFees1: "0",
  events: [],
  ...extra,
});
const graph = (data: OraclePosition[]): Source<HistoryQuery, OraclePosition[]> => ({
  name: "graph",
  enabled: true,
  fetch: async () => ({ data, indexedToBlock: 60958779 }),
});

describe("withEntryFrom", () => {
  it("fills the index's missing entry basket from the oracle, salt by salt, and keeps the index's provenance", async () => {
    const lookup = vi.fn(async () => [
      pos("0xAB98", { entryAmount0: "1099418954019199", entryAmount1: "2754798" }),
      pos("0x2ee6", { entryAmount0: "895385069269020", entryAmount1: "2214881" }),
    ]);
    const s = withEntryFrom(graph([pos("0xab98"), pos("0x2ee6"), pos("0xa90b")]), lookup);
    const r = await s.fetch(q);
    expect(s.name).toBe("graph");
    expect(r.indexedToBlock).toBe(60958779);
    expect(r.data.map((p) => [p.entryAmount0, p.entryAmount1])).toEqual([
      ["1099418954019199", "2754798"],
      ["895385069269020", "2214881"],
      [undefined, undefined], // the oracle does not know it: absent, never zero
    ]);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("does not ask when nothing is missing, and never copies half a basket", async () => {
    const none = vi.fn(async () => []);
    await withEntryFrom(graph([pos("0x01", { entryAmount0: "1", entryAmount1: "2" })]), none).fetch(q);
    expect(none).not.toHaveBeenCalled();

    const half = await withEntryFrom(graph([pos("0x01")]), async () => [pos("0x01", { entryAmount0: "5" })]).fetch(q);
    expect(half.data[0].entryAmount0).toBeUndefined();
  });

  it("answers without the amounts when the oracle fails or is slow", async () => {
    const failed = await withEntryFrom(graph([pos("0x01")]), async () => {
      throw new Error("envelop oracle 502");
    }).fetch(q);
    expect(failed.data).toHaveLength(1);

    const started = Date.now();
    const slow = await withEntryFrom(graph([pos("0x01")]), () => new Promise(() => {}), 50).fetch(q);
    expect(slow.data[0].entryAmount0).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("carries the oracle's openings of a reopened salt along with the entry (task_188)", async () => {
    const lives = [
      { closed: true, lifetimeFees0: "5", lifetimeFees1: "0" },
      { closed: false, entryAmount0: "1", entryAmount1: "2", lifetimeFees0: "1", lifetimeFees1: "0" },
    ];
    const lookup = vi.fn(async () => [pos("0xab98", { entryAmount0: "3", entryAmount1: "4", lives })]);
    const out = await withEntryFrom(graph([pos("0xAB98")]), lookup).fetch(q);
    expect(out.data[0].lives).toEqual(lives);
    expect(out.data[0].entryAmount0).toBe("3");
  });
});
