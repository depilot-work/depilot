import type { OraclePosition } from "@/lib/data/positionHistoryOracle";
import type { Source } from "./types.js";
import type { HistoryQuery } from "./graphHistory.js";

/** How long the index's answer waits for the entry amounts before going out without them. */
export const ENTRY_LOOKUP_BUDGET_MS = 3_000;

/**
 * The index's history, with the entry basket filled in from the Envelop history API where the index
 * has none (task_165).
 *
 * The index never has one: a v4 ModifyLiquidity carries a liquidity delta, not token amounts, and
 * splitting it needs the pool price at that block, which the sink does not read (`graphHistory.ts`).
 * So on Ethereum and Unichain — the chains it covers — `get_position_history` came back without
 * `entryAmount0/1` for every position, and an agent could not compute impermanent loss there, while
 * the oracle one step down the cascade had both figures for the same salts.
 *
 * One request per manager, bounded by {@link ENTRY_LOOKUP_BUDGET_MS}, and strictly best-effort: the
 * index's answer is the answer, its provenance stays `graph`, and a lookup that fails or is slow
 * leaves the amounts absent — which the type already reads as "unavailable", never as zero. Only
 * whole pairs are copied; half a basket would read as a position that cost one token.
 */
export function withEntryFrom(
  source: Source<HistoryQuery, OraclePosition[]>,
  lookup: (q: HistoryQuery) => Promise<OraclePosition[]>,
  budgetMs: number = ENTRY_LOOKUP_BUDGET_MS,
): Source<HistoryQuery, OraclePosition[]> {
  return {
    name: source.name,
    enabled: source.enabled,

    async fetch(q) {
      const answer = await source.fetch(q);
      if (!answer.data.some((p) => p.entryAmount0 === undefined || p.entryAmount1 === undefined)) return answer;

      let stop = () => {};
      const other = await Promise.race([
        lookup(q).catch(() => undefined),
        new Promise<undefined>((r) => {
          const t = setTimeout(r, budgetMs);
          stop = () => clearTimeout(t);
        }),
      ]);
      stop();
      if (!other?.length) return answer;

      const bySalt = new Map(other.map((p) => [p.salt.toLowerCase(), p]));
      return {
        ...answer,
        data: answer.data.map((p) => {
          if (p.entryAmount0 !== undefined && p.entryAmount1 !== undefined) return p;
          const o = bySalt.get(p.salt.toLowerCase());
          // The openings of a reopened salt come from the same oracle row (task_188): the index has
          // no amounts to cut them by.
          const lives = p.lives === undefined && o?.lives !== undefined ? { lives: o.lives } : {};
          if (o?.entryAmount0 === undefined || o.entryAmount1 === undefined) return { ...p, ...lives };
          return { ...p, entryAmount0: o.entryAmount0, entryAmount1: o.entryAmount1, ...lives };
        }),
      };
    },
  };
}
