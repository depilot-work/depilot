import type { Address } from "viem";
import { stableToUsd } from "@/lib/format";
import type { PositionView } from "@/lib/types";

/** Decimals lookup, as returned by `useTokenMetas().get`. */
export type MetaGet = (a: Address) => { decimals: number };

/**
 * USD value of the idle (unallocated) stable balances sitting on a manager.
 * `stables[i]` pairs with `idleBalances[i]`; a missing balance counts as 0.
 */
export function idleUsd(
  stables: readonly Address[] | undefined,
  idleBalances: readonly bigint[] | undefined,
  get: MetaGet,
): number {
  if (!stables || !idleBalances) return 0;
  return stables.reduce((s, a, i) => s + stableToUsd(idleBalances[i] ?? 0n, get(a).decimals), 0);
}

/** USD value locked in a manager's open Uniswap positions (both legs). */
export function positionsTvl(positions: readonly PositionView[] | undefined, get: MetaGet): number {
  return (
    positions?.reduce(
      (s, p) => s + stableToUsd(p.amount0, get(p.key.currency0).decimals) + stableToUsd(p.amount1, get(p.key.currency1).decimals),
      0,
    ) ?? 0
  );
}

/** Mean daily fees across a pool's recent days (0 when there is no history). */
export function avgDailyFees(days: readonly { feesUsd: number }[] | undefined): number {
  return days && days.length ? days.reduce((s, d) => s + d.feesUsd, 0) / days.length : 0;
}

/**
 * Annualised fee APR (%) from recent daily fees over TVL, or `undefined`
 * when TVL is non-positive (APR is meaningless without a base).
 */
export function feeAprPct(days: readonly { feesUsd: number }[] | undefined, tvlUsd: number): number | undefined {
  return tvlUsd > 0 ? (avgDailyFees(days) / tvlUsd) * 365 * 100 : undefined;
}
