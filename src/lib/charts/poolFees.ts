import type { PoolDay } from "@/lib/data/pools";
import type { ReserveState } from "@/lib/data/poolView";
import { fmtDate } from "@/lib/format";

// The pool's daily swap fees as columns, and the six states the panel can be in.
//
// The days are already fetched by the position card (usePool) and, until now, collapsed to a single
// APR scalar and thrown away. Turning it into fourteen columns costs no new request and makes that
// scalar checkable: "12.4% APR" is a very different claim when the fortnight is flat than when it is
// one outlier and thirteen quiet days.
//
// The most dangerous line in this module is the reverse. Both sources hand the days newest first
// (the subgraph's `orderDirection: desc` in pools.ts, the gateway's sort in exploreGateway.ts), and a chart that is silently mirrored in time is both wrong and
// completely plausible-looking. That belongs in a tested function, not in a `.map()` inside JSX.

export type Column = {
  date: number;
  value: number;
  /** Share of the series maximum, 0..100. The baseline is always zero — never a truncated minimum. */
  pct: number;
  isMax: boolean;
  isLast: boolean;
  label: string;
};

export type ColumnSeries = {
  /** CHRONOLOGICAL — oldest first, whatever order the source arrived in. */
  columns: Column[];
  max: number;
  maxDate: number;
  last: number;
  lastDate: number;
  avg: number;
  total: number;
  days: number;
  /** Days with no fees at all — worth saying out loud, since they render as no bar. */
  zeroDays: number;
  /** Every value is zero, so there is no scale; the panel says so instead of drawing flat nothing. */
  allZero: boolean;
};

/**
 * Daily fee columns, oldest first.
 *
 * `null` for an absent or empty series — the panel then shows why, rather than an empty plot.
 * `limit` trims from the **newest** end (the most recent N days), since that is the window anyone
 * means by "the last week".
 */
export function poolFeeColumns(days: readonly PoolDay[] | undefined, limit?: number): ColumnSeries | null {
  if (!days?.length) return null;

  // Sort rather than reverse: `orderDirection: desc` is the contract today, but sorting is correct for
  // any input order and costs nothing at n=14.
  const asc = [...days].sort((a, b) => a.date - b.date);
  const windowed = limit !== undefined && limit > 0 ? asc.slice(-limit) : asc;

  // A sparse subgraph row yields `Number("")` ⇒ NaN. Treat it as a day with no fees, never propagate it.
  const values = windowed.map((d) => (Number.isFinite(d.feesUsd) && d.feesUsd > 0 ? d.feesUsd : 0));

  const max = Math.max(...values);
  const total = values.reduce((s, v) => s + v, 0);
  const maxIdx = values.indexOf(max);
  const lastIdx = values.length - 1;

  const columns: Column[] = windowed.map((d, i) => ({
    date: d.date,
    value: values[i],
    // max <= 0 ⇒ every pct is 0 and the panel prints a sentence over the zero rule instead.
    pct: max > 0 ? (values[i] / max) * 100 : 0,
    // Exactly one column is the extreme, so the chart gets exactly one direct label.
    isMax: max > 0 && i === maxIdx,
    isLast: i === lastIdx,
    label: fmtDate(d.date),
  }));

  return {
    columns,
    max,
    maxDate: windowed[maxIdx]?.date ?? 0,
    last: values[lastIdx],
    lastDate: windowed[lastIdx].date,
    avg: total / values.length,
    total,
    days: values.length,
    zeroDays: values.filter((v) => v === 0).length,
    allZero: max <= 0,
  };
}

/**
 * Which of the six things the fees panel has to say.
 *
 * This is a truth table rather than a nest of `&&` in JSX because the distinctions matter and are easy
 * to collapse: "this chain has no analytics source" is not "this pool earned nothing", and neither is
 * "still loading". Getting that wrong is how a chart ends up asserting zero.
 *
 * Since task_189 the days come from Uniswap's own analytics (the gateway's per-pool record) first and
 * from The Graph only in reserve. `reserve` says what the backup did when the gateway had nothing:
 * "off" — no key, or a key the Graph refuses (payment required, the state since 2026-10-22) — or
 * "failed" — asked, and it errored. The panel names it, so "not available" is never mistaken for
 * "try again in a minute" when nothing is coming back.
 *
 * `no-source` dominates everything, including `isPending`: with no source the query is never enabled,
 * so it sits at pending forever and a naive check would show a spinner that never resolves.
 */
export type FeesPanelState =
  | { kind: "no-source" }
  | { kind: "loading" }
  /** No source answered: the route itself failed, or the gateway did not answer. NOT an unknown pool. */
  | { kind: "source-error"; reserve?: ReserveState }
  /** The gateway answered and does not list the pool, and the reserve had nothing either. */
  | { kind: "not-indexed"; reserve?: ReserveState }
  | { kind: "no-days" }
  | { kind: "ready"; series: ColumnSeries };

export function feesPanelState(a: {
  hasSource: boolean;
  isPending: boolean;
  /** The request to our own route failed. */
  isError: boolean;
  days: readonly PoolDay[] | undefined;
  /** The query settled (data or error), so `days === undefined` really means "not found". */
  poolResolved: boolean;
  /** The gateway was asked for this pool and did not answer (as opposed to not listing it). */
  gatewayFailed?: boolean;
  reserve?: ReserveState;
}): FeesPanelState {
  if (!a.hasSource) return { kind: "no-source" };
  // A failed query is NOT an unindexed pool. Observed live on Unichain: the source's own indexers were
  // erroring, and "this pool is not indexed yet" pointed the reader at the wrong thing. Two causes, two
  // sentences.
  const reserve = a.reserve ? { reserve: a.reserve } : {};
  if (a.isError) return { kind: "source-error", ...reserve };
  if (a.isPending || !a.poolResolved) return { kind: "loading" };
  if (a.days === undefined) return a.gatewayFailed ? { kind: "source-error", ...reserve } : { kind: "not-indexed", ...reserve };
  const series = poolFeeColumns(a.days);
  return series ? { kind: "ready", series } : { kind: "no-days" };
}

/** What the panel says instead of the chart — one sentence per state, the backup named when it is out. */
export function feesPanelEmptyCopy(state: Exclude<FeesPanelState, { kind: "ready" }>): string {
  const backup = (r: ReserveState | undefined) =>
    r === "off" ? ", and the backup index (The Graph) is off" : r === "failed" ? ", and the backup index (The Graph) is not answering" : "";
  switch (state.kind) {
    case "no-source":
      return "Daily fees are not available on this network: Uniswap's pool analytics does not cover it.";
    case "loading":
      return "Loading daily fees…";
    case "source-error":
      return `Daily fees could not be loaded: Uniswap's pool analytics did not answer${backup(state.reserve)}.`;
    case "not-indexed":
      return `Uniswap's pool analytics does not list this pool${backup(state.reserve)}, so there is no daily fee history for it here.`;
    case "no-days":
      return "No daily fee history recorded for this pool yet.";
  }
}
