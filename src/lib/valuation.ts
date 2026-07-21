import type { Address } from "viem";
import { stableToUsd } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import type { PositionView } from "@/lib/types";

/** Decimals lookup, as returned by `useTokenMetas().get`. */
export type MetaGet = (a: Address) => { decimals: number };
/** USD price per whole token, or `undefined` when unknown (Uniswap API → pool → oracle). */
export type PriceGet = (a: Address) => number | undefined;

// USD of a raw amount. When a `price` lookup is supplied (the pricing service), use the real price and
// treat an unknown token as 0 — never fake a volatile token at $1 (the service already floors known
// stables at $1). With no `price` lookup, keep the legacy $1-par stable model (backwards compatible).
function amountUsd(raw: bigint, token: Address, get: MetaGet, price?: PriceGet): number {
  if (price) {
    const p = price(token);
    return p !== undefined ? valueUsd(raw, get(token).decimals, p) : 0;
  }
  return stableToUsd(raw, get(token).decimals);
}

/**
 * USD value of the idle (unallocated) balances sitting on a manager.
 * `stables[i]` pairs with `idleBalances[i]`; a missing balance counts as 0.
 */
export function idleUsd(
  stables: readonly Address[] | undefined,
  idleBalances: readonly bigint[] | undefined,
  get: MetaGet,
  price?: PriceGet,
): number {
  if (!stables || !idleBalances) return 0;
  return stables.reduce((s, a, i) => s + amountUsd(idleBalances[i] ?? 0n, a, get, price), 0);
}

/** USD value locked in a manager's open Uniswap positions (both legs). */
export function positionsTvl(positions: readonly PositionView[] | undefined, get: MetaGet, price?: PriceGet): number {
  return (
    positions?.reduce(
      (s, p) => s + amountUsd(p.amount0, p.key.currency0, get, price) + amountUsd(p.amount1, p.key.currency1, get, price),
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
