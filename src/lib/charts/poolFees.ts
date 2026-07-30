import type { PoolDay } from "@/lib/data/pools";
import { fmtDate } from "@/lib/format";

// The pool's daily swap fees as columns, and the six states the panel can be in.
//
// `pool.days` is already fetched by the position card (usePool) and, until now, collapsed to a single
// APR scalar and thrown away. Turning it into fourteen columns costs no new request and makes that
// scalar checkable: "12.4% APR" is a very different claim when the fortnight is flat than when it is
// one outlier and thirteen quiet days.
//
// The most dangerous line in this module is the reverse. The subgraph returns `orderDirection: desc`
// (pools.ts), i.e. newest first, and a chart that is silently mirrored in time is both wrong and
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
 * `no-source` dominates everything, including `isPending`: with no subgraph id the query is never
 * enabled, so it sits at pending forever and a naive check would show a spinner that never resolves.
 */
export type FeesPanelState =
  | { kind: "no-source" }
  | { kind: "loading" }
  /** The query failed — the source is broken or unreachable. NOT the same as an unknown pool. */
  | { kind: "source-error" }
  | { kind: "not-indexed" }
  | { kind: "no-days" }
  | { kind: "ready"; series: ColumnSeries };

export function feesPanelState(a: {
  hasSource: boolean;
  isPending: boolean;
  isError: boolean;
  days: readonly PoolDay[] | undefined;
  /** The query settled (data or error), so `days === undefined` really means "not found". */
  poolResolved: boolean;
}): FeesPanelState {
  if (!a.hasSource) return { kind: "no-source" };
  // A failed query is NOT an unindexed pool. Observed live on Unichain: /api/pool answered 502 with
  // `bad indexers: … indexing_error`, i.e. the subgraph's own indexers were erroring. Telling the
  // reader "this pool is not indexed yet" there points at the wrong thing and implies that waiting
  // for their pool to be picked up will help, when the breakage is upstream and nothing to do with
  // their pool. Two causes, two sentences.
  if (a.isError) return { kind: "source-error" };
  if (a.isPending || !a.poolResolved) return { kind: "loading" };
  if (a.days === undefined) return { kind: "not-indexed" };
  const series = poolFeeColumns(a.days);
  return series ? { kind: "ready", series } : { kind: "no-days" };
}
