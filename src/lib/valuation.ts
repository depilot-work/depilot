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
 * Annualised fee APR (%) from average daily fees over TVL, or `undefined` when the inputs cannot
 * produce a number: non-positive TVL (APR is meaningless without a base) or a non-finite fee figure.
 *
 * The `isFinite` guard is not defensive padding. Both fee sources are external and both can yield
 * NaN — the subgraph's `feesUSD` is a string that `Number()` turns into NaN on a malformed row, and
 * the gateway's `volume1Day` is optional. Without the guard the NaN survives every arithmetic step
 * and only becomes visible at `toFixed(2)`, which renders "NaN% APR" in the position card. This is
 * the single home for the formula precisely because the copy that lacked this line shipped that bug.
 */
export function feeAprFromDaily(dailyFeesUsd: number, tvlUsd?: number): number | undefined {
  if (!tvlUsd || tvlUsd <= 0 || !Number.isFinite(dailyFeesUsd)) return undefined;
  return (dailyFeesUsd / tvlUsd) * 365 * 100;
}

/** Annualised fee APR (%) from a series of recent daily fee figures. */
export function feeAprPct(days: readonly { feesUsd: number }[] | undefined, tvlUsd: number): number | undefined {
  return feeAprFromDaily(avgDailyFees(days), tvlUsd);
}

/**
 * Annualised fee APR (%) from the last COMPLETE day, which is what the product headlines (task_083).
 *
 * `days` arrives newest-first from the subgraph (`orderDirection: desc`, see data/pools.ts), so
 * `days[0]` is today and is still filling: its fees cover part of a day while TVL covers all of it,
 * which understates the figure by a shrinking amount as the UTC day goes on — an APR that ramps
 * every day and resets at midnight. `days[1]` is the last complete day and is unbiased; a pool with
 * only one data point has nothing else to offer, so it falls back to `days[0]` rather than to "—".
 */
export function feeAprLast24h(days: readonly { feesUsd: number }[] | undefined, tvlUsd: number): number | undefined {
  const day = days?.[1] ?? days?.[0];
  return day === undefined ? undefined : feeAprFromDaily(day.feesUsd, tvlUsd);
}

// Scale the numerator before dividing: liquidity routinely exceeds 2^53, so Number(a)/Number(b) would
// quietly drop bits. 1e9 leaves ~7 significant decimals on a percentage — far past what we render.
const SHARE_SCALE = 1_000_000_000n;

/**
 * The share (%) of a pool's **currently active** liquidity that a position holds — i.e. the share of
 * the fees it earns on each swap at the present price.
 *
 * `poolLiquidity` is `getLiquidity(poolId)`: the liquidity active at the current tick, NOT the total
 * across the position's range. Hence the two refusals to answer:
 *
 * - out of range ⇒ `undefined`, not 0 — the position contributes nothing to the active liquidity, so
 *   there is no share to report rather than a vanishing one;
 * - absent or zero pool liquidity ⇒ `undefined` — the pool state was not read (no lens on the chain,
 *   pool outside the manager's config), which is not the same as owning none of it.
 *
 * The position's own liquidity is already part of `poolLiquidity`, so this is `ours / total` — adding
 * ours to the denominator would double-count it. The 100 cap guards the one way that can break: the two
 * numbers may be read a block apart, and a share above 100% is impossible rather than merely surprising.
 */
export function poolSharePct(
  ourLiquidity: bigint,
  poolLiquidity: bigint | undefined,
  inRange: boolean,
): number | undefined {
  if (!inRange) return undefined;
  if (poolLiquidity === undefined || poolLiquidity <= 0n) return undefined;
  if (ourLiquidity <= 0n) return 0;
  const pct = Number((ourLiquidity * 100n * SHARE_SCALE) / poolLiquidity) / Number(SHARE_SCALE);
  return Math.min(pct, 100);
}
