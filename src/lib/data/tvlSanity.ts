import type { Address } from "viem";
import { stablecoinsFor } from "@config/stablecoins";
import { WETH_BY_CHAIN } from "@config/tokens";
import { isNative } from "@/lib/types";

// A pool's TVL computed by us, not read from the subgraph (task_126).
//
// The V4 subgraphs price a token from whatever pool first gave it a price, however thin: a 2-tx
// USDC/1xUSDC pool with $1 of lifetime volume came out at $1 000 049 998 and led the Ethereum
// volatile shelf; USDC/RYY on Base at $3.19B. And the same indexes keep token balances that go
// negative (USDT/USDS on Ethereum at −51.5T USDT), which the TVL floor dropped without a trace. The
// token AMOUNTS are what the index actually counts; the USD figure is its opinion. So the shelf
// multiplies the amounts by our own price map — the one /api/prices serves, the one every position
// on the site is valued with — and a row it cannot price that way is an outcome, not a number.

export type TvlRejectReason = "unpriced" | "negative";
export type PricedTvl = { tvlUsd: number } | { reason: TvlRejectReason };

/**
 * USD price of a currency, by the rule usePricesUsd values every position with: the map's price
 * (keyed by lowercase ERC-20; the gateway never prices native ETH, so native aliases to the chain's
 * WETH), else $1 for a stablecoin on the chain's allowlist that the gateway missed, else nothing. A
 * shelf row and the position it would become must not be valued by two different rules.
 */
export function priceOf(chainId: number, prices: Record<string, number>, currency: Address | string): number | undefined {
  const native = isNative(currency as Address);
  const key = (native ? (WETH_BY_CHAIN[chainId] ?? currency) : currency).toLowerCase();
  const p = prices[key];
  if (typeof p === "number" && Number.isFinite(p) && p > 0) return p;
  if (!native && stablecoinsFor(chainId)?.some((a) => a.toLowerCase() === key)) return 1;
  return undefined;
}

/**
 * `amount0 × price0 + amount1 × price1`, or why not. A negative (or non-numeric) amount is checked
 * first: it is the index's accounting fault whatever the price, and it is the outcome the gateway
 * backfill looks for. A token without a price is not valued at $0 — "no price = no number"
 * (task_041/078) — so the row is rejected rather than shown at half its size.
 */
export function pricedTvlUsd(args: {
  chainId: number;
  prices: Record<string, number>;
  currency0: Address | string;
  currency1: Address | string;
  amount0: number;
  amount1: number;
}): PricedTvl {
  const { chainId, prices, currency0, currency1, amount0, amount1 } = args;
  // `!(x >= 0)` and not `x < 0`: NaN from a malformed field must not pass as a count.
  if (!(amount0 >= 0) || !(amount1 >= 0)) return { reason: "negative" };
  const p0 = priceOf(chainId, prices, currency0);
  const p1 = priceOf(chainId, prices, currency1);
  if (p0 === undefined || p1 === undefined) return { reason: "unpriced" };
  const tvlUsd = amount0 * p0 + amount1 * p1;
  return Number.isFinite(tvlUsd) ? { tvlUsd } : { reason: "unpriced" };
}
