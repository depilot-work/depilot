import type { Address } from "viem";
import { fetchOperators } from "@/lib/data/operators";
import type { LogClient } from "@/lib/data/logScan";
import { SourceUnavailable, type Source } from "./types.js";
import type { Queryer } from "./graphHistory.js";

/**
 * Who may act on a manager.
 *
 * This is the read where an index earns its keep most obviously. On chain the answer cannot be asked
 * for at all: the deployed managers are non-upgradeable clones whose implementation predates
 * `operatorCount()`, so enumeration reverts. What is left is folding `OperatorSet` logs over the
 * manager's whole history — dozens of RPC calls, and wrong in the dangerous direction when a span is
 * dropped, because a missing `OperatorSet(op, false)` leaves the earlier `true` as the last word and a
 * **revoked operator is reported as still active**.
 *
 * In SQL it is one ordered fold, and the answer carries the block it is current as of.
 */

export type OperatorQuery = {
  chainId: number;
  manager: Address;
};

export type OperatorList = {
  operators: Address[];
  /** True when the answer may be missing revocations. The scan sets it; the index never needs to. */
  partial: boolean;
};

type Row = { operator: string; allowed: boolean };

export function graphOperatorsSource(opts: {
  enabled: boolean;
  schemaFor: (chainId: number) => string | undefined;
  db: Queryer;
}): Source<OperatorQuery, OperatorList> {
  return {
    name: "graph",
    enabled: opts.enabled,

    async fetch(q) {
      const schema = opts.schemaFor(q.chainId);
      if (!schema) throw new SourceUnavailable(`chain ${q.chainId} is not covered by the index`, true);
      const manager = q.manager.toLowerCase();

      const head = await opts.db.query<{ block_num: string | number | null }>(
        `SELECT max(block_num) AS block_num FROM ${schema}.cursors`,
      );
      const indexedToBlock = head.rows[0]?.block_num ?? undefined;
      if (indexedToBlock === null || indexedToBlock === undefined) {
        throw new SourceUnavailable("the index has no cursor yet — nothing has been ingested", false);
      }

      const known = await opts.db.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${schema}.manager_deployed WHERE manager = $1`,
        [manager],
      );
      if (Number(known.rows[0]?.n ?? 0) === 0) {
        throw new SourceUnavailable(`manager ${manager} is not in the index`, false);
      }

      // Last write per operator, ordered by position in the chain rather than by wall clock. DISTINCT ON
      // does the fold in the database: one row per operator, the newest kept.
      const rows = await opts.db.query<Row>(
        `SELECT DISTINCT ON (operator) operator, allowed
           FROM ${schema}.operator_set
          WHERE manager = $1
          ORDER BY operator, block_number DESC, log_index DESC`,
        [manager],
      );

      return {
        data: {
          operators: rows.rows.filter((r) => r.allowed).map((r) => r.operator as Address),
          partial: false,
        },
        indexedToBlock: Number(indexedToBlock),
      };
    },
  };
}

export function chainOperatorsSource(opts: {
  enabled: boolean;
  clientFor: (chainId: number) => LogClient | undefined;
  fromBlockFor: (chainId: number) => bigint;
}): Source<OperatorQuery, OperatorList> {
  return {
    name: "chain",
    enabled: opts.enabled,

    async fetch(q) {
      const client = opts.clientFor(q.chainId);
      if (!client) throw new SourceUnavailable(`no RPC configured for chain ${q.chainId}`, true);

      const res = await fetchOperators(client, q.manager, { fromBlock: opts.fromBlockFor(q.chainId) });
      // Unlike history, a truncated operator list is still returned — with the flag. There is nothing
      // behind this source to fall through to, and "these are the operators I could see" is more use to
      // a caller than nothing at all, as long as it never pretends to be the whole list.
      return { data: { operators: res.operators, partial: res.truncated } };
    },
  };
}
