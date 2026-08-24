import { formatUnits } from "viem";
import type { HistoryEvent } from "@/lib/data/positionHistory";

// The bigint boundary for the history charts.
//
// Everything downstream in lib/charts works in `number`, and this is the single place raw token amounts
// cross over. The conversion goes through `formatUnits` and never `Number(raw) / 10 ** dec`: an 18-decimal
// amount routinely exceeds 2**53, so the arithmetic version silently drops low bits.
//
// No other module in lib/charts may take a bigint. The check:
//
//   grep -rn ': bigint' src/lib/charts --include='*.ts' | grep -v '\.test\.'
//
// should only ever print lines from this file.

/** One collect/reinvest observation: when it happened, and what it was worth at today's prices. */
export type FeePoint = { t: number; usd: number };

export type FeeEvents = {
  points: FeePoint[];
  /** Timestamps of `recenter` events, for tick marks on the same time axis. */
  recenters: number[];
  /** Events that could not be used — no price, or no resolvable block timestamp. */
  omitted: number;
};

const carriesAmounts = (e: HistoryEvent): boolean => e.fees0 !== undefined || e.fees1 !== undefined;

/**
 * Fee events converted to dated USD amounts.
 *
 * Both prices are required. With one missing, the result would be a chart of half a basket — a line
 * that looks like the position earned less than it did — so the points come back empty and nothing
 * renders. Half a chart is worse than no chart.
 *
 * Events whose `time` is falsy are dropped and counted: `fetchPositionHistory` substitutes `0n` when
 * a `getBlock` call fails, and a point at the epoch would drag the whole time axis to 1970.
 */
export function feeEventsUsd(
  events: readonly HistoryEvent[] | undefined,
  a: { dec0: number; dec1: number; price0?: number; price1?: number },
): FeeEvents {
  const { dec0, dec1, price0, price1 } = a;
  if (!events?.length) return { points: [], recenters: [], omitted: 0 };
  if (price0 === undefined || price1 === undefined) {
    // Every fee event is unusable, which is what the caller has to be able to say.
    return { points: [], recenters: [], omitted: events.filter(carriesAmounts).length };
  }

  const usd = (raw: bigint | undefined, dec: number, px: number) => (raw === undefined ? 0 : Number(formatUnits(raw, dec)) * px);

  const points: FeePoint[] = [];
  const recenters: number[] = [];
  let omitted = 0;

  for (const e of events) {
    if (e.kind === "recenter" && e.time) recenters.push(e.time);
    // A step needs a SIZE, so the test is whether the event carries amounts — not what kind it is.
    // Today only `fees` does: `recenter` records the new range and `reinvest` the liquidity added,
    // and both realise fees without saying how much (uniswap-smart-wallet/tasks/task_047). They are
    // recorded observations of fees leaving the unclaimed pot, not of their size, so they draw a tick
    // mark at most. When the amounts start arriving — from the contracts or from the index — those
    // same events become steps here with no change to this file.
    if (!carriesAmounts(e)) continue;
    if (!e.time) {
      omitted++;
      continue;
    }
    points.push({ t: e.time, usd: usd(e.fees0, dec0, price0) + usd(e.fees1, dec1, price1) });
  }

  points.sort((x, y) => x.t - y.t);
  return { points, recenters, omitted };
}
