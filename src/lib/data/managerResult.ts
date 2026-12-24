import type { Address } from "viem";
import { positionIl } from "@/lib/data/positionIl";
import { poolIdOf } from "@/lib/planner/allocate";
import type { ManagerLedger } from "@/lib/data/ledgerApi";
import type { VsHold } from "@/lib/data/vsHold";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { ManagerPool, PoolKey, PositionView } from "@/lib/types";

// The manager's result in dollars against what was put in, and what it is made of (task_300).
//
// An owner asks "how much did I lose?", and the page answered two other questions: the position card's
// impermanent loss (the position against holding the same pair of coins) and "vs holding" (everything
// the manager holds against holding what was deposited, both at today's prices — a falling market is
// in neither number). The answer to the question asked needs each deposit at its own price; the ledger
// has it since task_300. From there:
//
//   result      = now − invested                      invested = deposits − withdrawals, each at its time
//   ├ market    = deposits at today's prices − invested     what holding would have made or lost
//   └ vs hold   = now − deposits at today's prices          the manager's own doing (task_289)
//     ├ fees      what the pools paid, after the protocol fee — the header's Earned
//     ├ IL        every position's impermanent loss by segment — the cards' numbers, summed
//     └ swaps…    the rest: swapping the deposit into the pair's other coin and what that coin did
//                 since, and the cost of the swaps a recenter makes
//
// All or nothing: either every row or one line saying why not. A breakdown with a row missing reads as
// a breakdown whose rows add up, and it would not.

export type ResultRows = {
  invested: number;
  now: number;
  result: number;
  market: number;
  vsHold: number;
  fees: number;
  /** Fees may be a lower bound: a recenter or reinvest that realised fees without logging the amount. */
  feesLowerBound: boolean;
  il: number;
  other: number;
};

export type ManagerResult =
  | { state: "ready"; rows: ResultRows }
  | { state: "loading" }
  /** Nothing to measure against: no deposit has reached the manager. */
  | { state: "empty" }
  | { state: "unavailable"; reason: string };

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Impermanent loss of every position the ledger knows on this manager — open and closed — in USD, by the
 * same rule as the position card (`positionIl` on verified segments). Undefined when any one of them
 * cannot be measured: a sum with a position left out is not the manager's IL.
 */
export function managerIlUsd(args: {
  ledger: ManagerLedger;
  positions: readonly PositionView[];
  pools: readonly ManagerPool[];
  get: MetaGet;
  price: PriceGet;
}): number | undefined {
  const { ledger, positions, pools, get, price } = args;
  const keyById = new Map<string, PoolKey>(pools.map((p) => [poolIdOf(p.key).toLowerCase(), p.key]));
  const live = new Map(positions.map((p) => [p.salt.toLowerCase(), p]));
  // A live position the ledger does not know is a position nobody measured.
  for (const salt of live.keys()) if (!ledger.positions.has(salt)) return undefined;
  let total = 0;
  for (const [salt, lp] of ledger.positions) {
    if (!lp.verified) return undefined;
    if (!lp.segments.length) continue;
    const p = live.get(salt);
    const key = p?.key ?? keyById.get(lp.segments[0].poolId.toLowerCase());
    if (!key) return undefined;
    const il = positionIl({
      segments: lp.segments,
      now: { amount0: p?.amount0 ?? 0n, amount1: p?.amount1 ?? 0n },
      dec0: get(key.currency0 as Address).decimals,
      dec1: get(key.currency1 as Address).decimals,
      price0: price(key.currency0 as Address),
      price1: price(key.currency1 as Address),
    });
    if (il.lifetimeUsd === undefined) return undefined;
    total += il.lifetimeUsd;
  }
  return total;
}

export function managerResult(args: {
  ledger: ManagerLedger | undefined;
  /** Anything the rows need is still on its way: the ledger, the manager's config, its prices, its fees. */
  loading: boolean;
  hold: VsHold | undefined;
  /** Currencies the manager holds that have no USD price today (the page's TVL leaves them out). */
  todayUnpriced: readonly string[];
  feesUsd: number | undefined;
  feesLowerBound: boolean;
  ilUsd: number | undefined;
  symbol: (currency: string) => string;
}): ManagerResult {
  const { ledger, loading, hold, todayUnpriced, feesUsd, feesLowerBound, ilUsd, symbol } = args;
  if (loading) return { state: "loading" };
  if (!ledger) return { state: "unavailable", reason: "the manager's ledger did not answer" };
  if (ledger.status === "unavailable") return { state: "unavailable", reason: "the manager's ledger is unavailable" };
  if (ledger.status === "scanning") return { state: "unavailable", reason: "the ledger has not reached this manager yet — try again in a few minutes" };
  if (!ledger.flowList.length) return { state: "empty" };
  if (ledger.status === "incomplete") return { state: "unavailable", reason: "the history of a position does not add up to what the contract holds" };
  if (ledger.noPrice.length) return { state: "unavailable", reason: `no price history for ${ledger.noPrice.map(symbol).join(", ")}` };
  if (!ledger.flowsUsd || ledger.unpriced.length) return { state: "unavailable", reason: "deposits are still being priced — try again in a few minutes" };
  if (todayUnpriced.length) return { state: "unavailable", reason: `no USD price today for ${todayUnpriced.map(symbol).join(", ")}` };
  if (!hold) return { state: "unavailable", reason: "no USD price today for a token the manager holds" };
  if (feesUsd === undefined) return { state: "unavailable", reason: "the fees earned could not be read" };
  if (ilUsd === undefined) return { state: "unavailable", reason: "the impermanent loss of a position could not be measured" };

  // Cents first, then everything derived from them, so the printed rows add up (the rule of task_038).
  const invested = cents(ledger.flowsUsd.deposited - ledger.flowsUsd.withdrawn);
  const now = cents(hold.holdingsUsd);
  const today = cents(hold.hodlUsd);
  const fees = cents(feesUsd);
  const il = cents(ilUsd);
  const result = cents(now - invested);
  const market = cents(today - invested);
  const vsHold = cents(now - today);
  const other = cents(vsHold - fees - il);
  return { state: "ready", rows: { invested, now, result, market, vsHold, fees, feesLowerBound, il, other } };
}
