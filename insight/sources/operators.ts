import type { Address, PublicClient } from "viem";
import { UniLensAbi } from "@abi/index";
import { fetchOperators } from "@/lib/data/operators";
import type { LogClient } from "@/lib/data/logScan";
import { SourceUnavailable, type Source } from "./types.js";
import type { Queryer } from "./graphHistory.js";

/**
 * Who may act on a manager.
 *
 * Three sources, and the order is not the usual one. For a question about *current state* the contract
 * is the answer, not a view of it: `UniLens.operators` is a single call and cannot be behind, so it
 * goes first wherever it works — which is every manager created from the 2026-09-08 implementations
 * onward (task_042 made the list public; before that it was `internal` and the call reverts).
 *
 * Behind it the index, and behind that a log scan — which is where this read used to start, and why it
 * failed in practice. On chain the older managers cannot be asked at all, so folding `OperatorSet` over
 * the manager's whole history was the only route: dozens of RPC calls on a slow chain, thousands on a
 * fast one, and wrong in the dangerous direction when a span is dropped, because a missing
 * `OperatorSet(op, false)` leaves the earlier `true` as the last word and a **revoked operator is
 * reported as still active**.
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

/**
 * The contract's own list, through the lens: one call, current by construction, never partial.
 *
 * Reverts for a manager whose implementation predates the public getter — that is a real "this source
 * cannot answer", not an outage, so it falls through to the index and then to the scan.
 */
export function lensOperatorsSource(opts: {
  enabled: boolean;
  clientFor: (chainId: number) => PublicClient | undefined;
  lensFor: (chainId: number) => Address | undefined;
}): Source<OperatorQuery, OperatorList> {
  return {
    name: "lens",
    enabled: opts.enabled,

    async fetch(q) {
      const client = opts.clientFor(q.chainId);
      const lens = opts.lensFor(q.chainId);
      // "Could not ask" vs "asked and refused": a missing client or lens address is configuration —
      // deterministic, nothing to retry — and so is a revert, which says this manager's code has no
      // enumeration and never will.
      if (!client) throw new SourceUnavailable(`no RPC configured for chain ${q.chainId}`, true);
      if (!lens) throw new SourceUnavailable(`no UniLens address for chain ${q.chainId}`, true);

      try {
        const operators = (await client.readContract({
          address: lens,
          abi: UniLensAbi,
          functionName: "operators",
          args: [q.manager],
        })) as readonly Address[];
        return { data: { operators: [...operators], partial: false } };
      } catch (e) {
        // A revert here means this manager's code has no enumeration — permanent for that manager,
        // so it is not worth retrying, and the trail should say which it was.
        throw new SourceUnavailable(
          `manager ${q.manager} does not expose an operator list (${e instanceof Error ? e.message.split("\n")[0] : "revert"})`,
          true,
        );
      }
    },
  };
}
