import type { Address, Hex } from "viem";
import type { OracleHistoryEvent, OraclePosition } from "@/lib/data/positionHistoryOracle";
import { SourceUnavailable, type Source } from "./types.js";

/**
 * Position history out of the Substreams index.
 *
 * The answer is shaped as {@link OraclePosition} on purpose — the same type the Envelop history API
 * returns. Every consumer downstream already handles it, and keeping the two shapes identical is what
 * makes the fallback invisible: an agent that reads this must not have to know which source served it,
 * beyond the provenance the cascade attaches.
 */

/** The narrowest thing this needs from a database client, so tests do not need one. */
export type Queryer = {
  query<R extends object>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
};

export type HistoryQuery = {
  chainId: number;
  manager: Address;
  /** One position, or every position of the manager when absent. */
  salt?: Hex;
};

type DeltaRow = {
  salt: string;
  pool_id: string;
  block_number: string;
  block_timestamp: string;
  log_index: number;
  liquidity_delta: string;
};

type EventRow = {
  salt: string;
  kind: "fees" | "reinvest" | "recenter" | "move_in" | "move_out";
  block_number: string;
  log_index: number;
  block_timestamp: string;
  fees0: string | null;
  fees1: string | null;
  tick_lower: number | null;
  tick_upper: number | null;
  /** move rows only: the salt on the other side, and the liquidity moved. */
  counterpart: string | null;
  liquidity: string | null;
};

export function graphHistorySource(opts: {
  enabled: boolean;
  /** chainId → Postgres schema. A chain with no schema is a chain this index does not cover. */
  schemaFor: (chainId: number) => string | undefined;
  db: Queryer;
  /**
   * How far behind the chain this index may be and still answer, in blocks, per chain.
   *
   * Without this the index answers whatever it has, however old — which is exactly the failure the
   * cascade's own comment warns about and does not otherwise prevent. It was found the obvious way: a
   * claim landed on chain, the sink had stopped an hour earlier, and the answer came back from the
   * index with an empty degradation trail and no fees.
   */
  maxLagBlocksFor?: (chainId: number) => number | undefined;
  /** Chain head, for measuring that lag. Absent or failing means the lag cannot be measured. */
  headFor?: (chainId: number) => Promise<bigint | undefined>;
  /**
   * Whether an address has code on the chain. Consulted only for a manager the index has never seen,
   * to tell "ingestion has not reached it" (transient) from "it is not a contract at all" (permanent).
   * Absent or failing means the question stays open and the miss stays transient.
   */
  hasCode?: (chainId: number, address: string) => Promise<boolean | undefined>;
}): Source<HistoryQuery, OraclePosition[]> {
  return {
    name: "graph",
    enabled: opts.enabled,

    async fetch(q) {
      const schema = opts.schemaFor(q.chainId);
      if (!schema) {
        throw new SourceUnavailable(`chain ${q.chainId} is not covered by the index`, true);
      }
      const manager = q.manager.toLowerCase();

      // How far the index has actually got. Asked first, so a slow query below cannot make the answer
      // look fresher than it is.
      const head = await indexedToBlock(opts.db, schema);
      if (head === undefined) {
        throw new SourceUnavailable("the index has no cursor yet — nothing has been ingested", false);
      }

      // Behind by more than its budget is not an answer, it is a stale one, and a stale answer to
      // "what has this position done" is indistinguishable from "nothing has happened". Fall through
      // to a source that is current and say why.
      //
      // Failing to READ the head is different: it cannot make the index stale, only unmeasurable, so
      // it must not knock out the primary source. Fail open, deliberately.
      const budget = opts.maxLagBlocksFor?.(q.chainId);
      if (budget !== undefined && opts.headFor) {
        let chainHead: bigint | undefined;
        try {
          chainHead = await opts.headFor(q.chainId);
        } catch {
          chainHead = undefined;
        }
        if (chainHead !== undefined) {
          const lag = chainHead - BigInt(head);
          if (lag > BigInt(budget)) {
            throw new SourceUnavailable(
              `the index is ${lag} blocks behind chain head (${head} of ${chainHead}, budget ${budget})`,
              false,
            );
          }
        }
      }

      // Is this manager known to the index at all? It matters because an empty result has two very
      // different meanings. For a manager the index has seen, "no rows for that salt" is an answer. For
      // one it has never seen, it is far more likely that ingestion has not reached the manager's
      // deployment than that a manager exists with no activity whatsoever — so we decline and let the
      // proven source answer instead of inventing an empty history.
      const known = await opts.db.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${schema}.manager_deployed WHERE manager = $1`,
        [manager],
      );
      if (Number(known.rows[0]?.n ?? 0) === 0) {
        // An address with no code is not a manager the index is late for; it is not a manager. Say
        // so deterministically, or the caller keeps retrying a 404 dressed as a 503 (task_114).
        let code: boolean | undefined;
        try {
          code = await opts.hasCode?.(q.chainId, manager);
        } catch {
          code = undefined;
        }
        if (code === false) {
          throw new SourceUnavailable(`${manager} has no code on chain ${q.chainId} — not a manager`, true);
        }
        throw new SourceUnavailable(`manager ${manager} is not in the index (indexed to ${head})`, false);
      }

      const params: unknown[] = [manager];
      let saltClause = "";
      if (q.salt) {
        params.push(q.salt.toLowerCase());
        saltClause = " AND salt = $2";
      }

      const deltas = await opts.db.query<DeltaRow>(
        `SELECT salt, pool_id, block_number, block_timestamp, log_index, liquidity_delta
           FROM ${schema}.position_delta
          WHERE manager = $1${saltClause}
          ORDER BY block_number, log_index`,
        params,
      );

      // Ordered by position in the chain, not by time. Several of these land in one block — a
      // recenter realises fees, so `FeesCollected` and `Recentered` share a timestamp — and on the
      // chains with no block-time feed the timestamp is not even populated. `(block_number, log_index)`
      // is the only total order there is.
      const events = await opts.db.query<EventRow>(
        `SELECT salt, 'fees' AS kind, block_number, log_index, block_timestamp, fees0, fees1,
                NULL::int AS tick_lower, NULL::int AS tick_upper,
                NULL::varchar AS counterpart, NULL::numeric AS liquidity
           FROM ${schema}.fees_collected WHERE manager = $1${saltClause}
          UNION ALL
         SELECT salt, 'reinvest' AS kind, block_number, log_index, block_timestamp,
                NULL, NULL, NULL::int, NULL::int, NULL, NULL
           FROM ${schema}.reinvested WHERE manager = $1${saltClause}
          UNION ALL
         SELECT salt, 'recenter' AS kind, block_number, log_index, block_timestamp,
                NULL, NULL, new_tick_lower, new_tick_upper, NULL, NULL
           FROM ${schema}.recentered WHERE manager = $1${saltClause}
          UNION ALL
         -- One LiquidityMoved, two rows: the position it left and the one it reached (task_165).
         SELECT salt, kind, block_number, log_index, block_timestamp,
                NULL, NULL, NULL::int, NULL::int, counterpart, liquidity_pulled
           FROM (SELECT from_salt AS salt, 'move_out' AS kind, to_salt AS counterpart,
                        block_number, log_index, block_timestamp, liquidity_pulled, manager
                   FROM ${schema}.liquidity_moved
                 UNION ALL
                 SELECT to_salt, 'move_in', from_salt,
                        block_number, log_index, block_timestamp, liquidity_pulled, manager
                   FROM ${schema}.liquidity_moved) m
          WHERE manager = $1${saltClause}
          ORDER BY block_number, log_index`,
        params,
      );

      return { data: assemble(q, deltas.rows, events.rows), indexedToBlock: head };
    },
  };
}

/**
 * The sink's own cursor table is the honest answer to "how current is this": it is what the sink
 * commits alongside the rows, so it cannot claim a block whose rows are not there.
 */
export async function indexedToBlock(db: Queryer, schema: string): Promise<number | undefined> {
  const res = await db.query<{ block_num: string | number | null }>(
    `SELECT max(block_num) AS block_num FROM ${schema}.cursors`,
  );
  const raw = res.rows[0]?.block_num;
  return raw === null || raw === undefined ? undefined : Number(raw);
}

/** An event plus where it sits in the chain, so the merge can order by that and then throw it away. */
type Placed = { at: readonly [bigint, number]; event: OracleHistoryEvent };

function assemble(q: HistoryQuery, deltas: DeltaRow[], events: EventRow[]): OraclePosition[] {
  const bySalt = new Map<string, OraclePosition>();
  const placed = new Map<string, Placed[]>();

  for (const d of deltas) {
    let p = bySalt.get(d.salt);
    if (!p) {
      placed.set(d.salt, [
        { at: [BigInt(d.block_number), d.log_index], event: { kind: "open", time: Number(d.block_timestamp) } },
      ]);
      p = {
        chainId: q.chainId,
        manager: q.manager,
        salt: d.salt as Hex,
        poolId: d.pool_id as Hex,
        openedAt: Number(d.block_timestamp),
        // Deliberately absent, never zero. v4's ModifyLiquidity log carries a liquidity delta, not token
        // amounts; splitting it into a basket needs the pool price at that block, which this index does
        // not read. The type already says absent means "unavailable", and the frontend already treats it
        // that way — inventing zeros here would quietly report a position that cost nothing.
        lifetimeFees0: "0",
        lifetimeFees1: "0",
        events: [],
      };
      bySalt.set(d.salt, p);
    }
  }

  for (const e of events) {
    const p = bySalt.get(e.salt);
    if (!p) continue; // an event for a salt with no position rows: nothing to attach it to
    const move = e.kind === "move_in" || e.kind === "move_out";
    const kind: OracleHistoryEvent["kind"] = e.kind === "move_in" || e.kind === "move_out" ? "move" : e.kind;
    const ev: OracleHistoryEvent = { kind, time: Number(e.block_timestamp) };
    if (move) {
      ev.direction = e.kind === "move_out" ? "out" : "in";
      if (e.counterpart !== null) ev.counterpartSalt = e.counterpart as Hex;
      if (e.liquidity !== null) ev.liquidity = String(e.liquidity);
    }
    if (e.kind === "fees") {
      ev.fees0 = e.fees0 ?? "0";
      ev.fees1 = e.fees1 ?? "0";
      p.lifetimeFees0 = addDecimal(p.lifetimeFees0, ev.fees0);
      p.lifetimeFees1 = addDecimal(p.lifetimeFees1, ev.fees1);
    }
    if (e.kind === "recenter") {
      if (e.tick_lower !== null) ev.tickLower = e.tick_lower;
      if (e.tick_upper !== null) ev.tickUpper = e.tick_upper;
    }
    placed.get(e.salt)?.push({ at: [BigInt(e.block_number), e.log_index], event: ev });
  }

  for (const [salt, p] of bySalt) {
    const list = placed.get(salt) ?? [];
    list.sort((a, b) => (a.at[0] === b.at[0] ? a.at[1] - b.at[1] : a.at[0] < b.at[0] ? -1 : 1));
    p.events = list.map((x) => x.event);
  }
  return [...bySalt.values()];
}

/** Base units are decimal strings all the way through; going via Number would round above 2^53. */
function addDecimal(a: string, b: string): string {
  return (BigInt(a) + BigInt(b)).toString();
}
