import type { Address } from "viem";
import { stableToUsd } from "@/lib/format";
import { poolTokenUsd, resolvePriceUsd, valueUsd } from "@/lib/pricing/usd";
import type { PoolKey, PositionView } from "@/lib/types";

/** Decimals lookup, as returned by `useTokenMetas().get`. */
export type MetaGet = (a: Address) => { decimals: number };
/** USD price per whole token, or `undefined` when unknown (Uniswap API → pool → oracle). */
export type PriceGet = (a: Address) => number | undefined;

// USD of a raw amount, or `undefined` when it cannot be known. With a `price` lookup (the pricing
// service) an unknown token is an unknown value — not $0 and not $1. Both are inventions: $1 fakes a
// volatile token at par; $0 (what this returned until task_078) hides half of a RYZE/USDC position
// inside a confident, plausible, understated "Total value". This is the same refusal `feeAprFromDaily`
// and `poolSharePct` below make, and for the same reason: a number the reader will act on has to be
// one we can stand behind. With no `price` lookup, keep the legacy $1-par stable model.
function amountUsd(raw: bigint, token: Address, get: MetaGet, price?: PriceGet): number | undefined {
  if (price) {
    const p = price(token);
    return p !== undefined ? valueUsd(raw, get(token).decimals, p) : undefined;
  }
  return stableToUsd(raw, get(token).decimals);
}

/**
 * USD value of the idle (unallocated) balances sitting on a manager — the sum of what can be priced.
 * `stables[i]` pairs with `idleBalances[i]`; a missing balance counts as 0. A token without a price
 * adds nothing here and is reported by {@link unpricedTokens}; callers show the sum as a lower bound.
 */
export function idleUsd(
  stables: readonly Address[] | undefined,
  idleBalances: readonly bigint[] | undefined,
  get: MetaGet,
  price?: PriceGet,
): number {
  if (!stables || !idleBalances) return 0;
  return stables.reduce((s, a, i) => s + (amountUsd(idleBalances[i] ?? 0n, a, get, price) ?? 0), 0);
}

/** USD value locked in a manager's open Uniswap positions (both legs) — the sum of what can be priced. */
export function positionsTvl(positions: readonly PositionView[] | undefined, get: MetaGet, price?: PriceGet): number {
  return (
    positions?.reduce(
      (s, p) =>
        s + (amountUsd(p.amount0, p.key.currency0, get, price) ?? 0) + (amountUsd(p.amount1, p.key.currency1, get, price) ?? 0),
      0,
    ) ?? 0
  );
}

/**
 * Tokens among the idle balances and position legs that `price` cannot value — the ones a "Total
 * value" built from {@link idleUsd} + {@link positionsTvl} silently leaves out. Empty without a
 * price lookup (the $1-par model prices everything by definition). Only tokens that actually hold
 * something are reported: an unpriced token with a zero balance changes no number.
 */
export function unpricedTokens(
  idleTokens: readonly Address[] | undefined,
  idleBalances: readonly bigint[] | undefined,
  positions: readonly PositionView[] | undefined,
  price?: PriceGet,
): Address[] {
  if (!price) return [];
  const out = new Map<string, Address>();
  const note = (token: Address, amount: bigint) => {
    if (amount > 0n && price(token) === undefined) out.set(token.toLowerCase(), token);
  };
  idleTokens?.forEach((a, i) => note(a, idleBalances?.[i] ?? 0n));
  positions?.forEach((p) => {
    note(p.key.currency0, p.amount0);
    note(p.key.currency1, p.amount1);
  });
  return [...out.values()];
}

/**
 * The second pricing source the UI promised and never wired (task_078): a token the price service
 * does not know, priced from a pool it sits in, through the leg that IS known. Every open position
 * carries its pool's live `sqrtPriceX96` (and so does every configured pool in `ManagerView.pools`),
 * so a RYZE/USDC pool prices RYZE off USDC at the pool's own rate. Wraps `price` so callers see one
 * lookup: API first, pool spot second, unknown third.
 */
export function withPoolSpotPrices(
  price: PriceGet,
  pools: readonly { key: PoolKey; sqrtPriceX96?: bigint }[] | undefined,
  get: MetaGet,
): PriceGet {
  if (!pools?.length) return price;
  const derived = new Map<string, number>();
  for (const p of pools) {
    if (p.sqrtPriceX96 === undefined) continue; // a pool whose price was never read anchors nothing
    const c0 = p.key.currency0;
    const c1 = p.key.currency1;
    const p0 = price(c0);
    const p1 = price(c1);
    if ((p0 === undefined) === (p1 === undefined)) continue; // both known or both unknown
    const tokenIsCurrency0 = p0 === undefined;
    const usd = poolTokenUsd({
      sqrtPriceX96: p.sqrtPriceX96,
      tokenIsCurrency0,
      dec0: get(c0).decimals,
      dec1: get(c1).decimals,
      otherUsd: (tokenIsCurrency0 ? p1 : p0) as number,
    });
    const token = tokenIsCurrency0 ? c0 : c1;
    if (usd !== undefined && !derived.has(token.toLowerCase())) derived.set(token.toLowerCase(), usd);
  }
  if (derived.size === 0) return price;
  return (a: Address) => resolvePriceUsd(price(a), derived.get(a.toLowerCase()));
}

const DAY = 86_400;
const dated = (d: { date?: number }) => Number.isFinite(d.date);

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
export function feeAprPct(days: readonly { feesUsd: number }[] | undefined, tvlUsd: number | undefined): number | undefined {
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
export function feeAprLast24h(
  days: readonly { feesUsd: number; date?: number }[] | undefined,
  /** Undefined when the pool's TVL could not be valued (task_155): no base, no APR. */
  tvlUsd: number | undefined,
  /**
   * When the data was indexed (unix seconds; defaults to now). "The last complete day" is a
   * statement about the INDEX, not about the array: on a frozen index `days[0]` is yesterday and
   * `days[1]` is the day before — 40 hours old under a "24h" label, and unbounded from there
   * (task_121). The first row whose day ended by `indexedAt` is complete; a row without a `date`
   * (older fixtures) falls back to the positional rule.
   */
  indexedAt: number = Date.now() / 1000,
): number | undefined {
  if (!days?.length) return undefined;
  const complete = days.find((d) => dated(d) && (d.date as number) + DAY <= indexedAt);
  // The index writes no row for a day without a swap, so the newest complete ROW is not always the
  // last complete DAY. A fresh index over a pool that went quiet answered with August 2025 under a
  // "24h" label (task_156). Older than the day before the index's own today means the last day had
  // no row — it paid nothing, and that is the answer.
  if (complete && (complete.date as number) < indexedAt - 2 * DAY) return feeAprFromDaily(0, tvlUsd);
  // No complete day by the index's own clock: a one-row pool, or rows without dates — the
  // positional rule, as before task_121.
  const day = complete ?? (dated(days[0]) ? days[0] : (days[1] ?? days[0]));
  return feeAprFromDaily(day.feesUsd, tvlUsd);
}

/** How many calendar days the fortnight figure covers — what both `poolDayData(first: 14)` queries ask for. */
export const FEE_AVG_WINDOW_DAYS = 14;

/**
 * The fortnight fee APR (%) beside the 24h headline, over CALENDAR days up to the index's clock — the
 * one helper the shelf, the pool page and resolvePoolApr all call (task_156).
 *
 * It used to be the mean of whatever rows came back. The index writes no row for a quiet day, so
 * "the last 14 rows" of a pool idle since August 2025 were July–August 2025 — "14d avg 5.61 %", the
 * best on the Unichain shelf, for a pool that had paid nothing for a year. Now rows outside the window
 * are dropped, a day without a row counts as zero, and the divisor is the days in the window the pool
 * existed: all 14, unless the index returned fewer rows than asked and the oldest one — the pool's
 * first day — falls inside it. The window includes the index's today, as the 14-row figure always did.
 *
 * `windowDays` is that divisor, for the "Nd avg" label. Rows without dates (older fixtures) keep the
 * row-mean, over their count.
 */
export function feeAprWindowAvg(
  days: readonly { feesUsd: number; date?: number }[] | undefined,
  tvlUsd: number | undefined,
  /** The index's clock (unix seconds; defaults to now) — as for feeAprLast24h. */
  indexedAt: number = Date.now() / 1000,
): { pct: number | undefined; windowDays: number } | undefined {
  if (!days?.length) return undefined;
  if (!days.every(dated)) return { pct: feeAprPct(days, tvlUsd), windowDays: days.length };
  const today = Math.floor(indexedAt / DAY) * DAY;
  let start = today - (FEE_AVG_WINDOW_DAYS - 1) * DAY;
  if (days.length < FEE_AVG_WINDOW_DAYS) start = Math.max(start, Math.min(...days.map((d) => d.date as number)));
  const windowDays = Math.max(1, Math.round((today - start) / DAY) + 1);
  const fees = days.reduce((sum, d) => ((d.date as number) >= start && (d.date as number) <= today ? sum + d.feesUsd : sum), 0);
  return { pct: feeAprFromDaily(fees / windowDays, tvlUsd), windowDays };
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
