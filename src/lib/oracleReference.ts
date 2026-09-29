// Where the oracle thinks the pair trades, expressed as a pool tick.
//
// Since task_054 an operator's range has to be centred on that reference: the manager compares the
// midpoint of the range against it and rejects anything further than `maxMidOffsetBps`. The distance is
// the loss the operation accepts, which is why it is bounded at all — a range parked away from fair
// value is a standing offer to trade at the wrong price.
//
// The pool tick is NOT the reference. They agree only while the pool tracks the feeds, and it is exactly
// when they disagree that centring on the pool produces a range the contract refuses.

// A Chainlink answer for one currency of the pair: the price the feed reports and the two decimal
// scales needed to read it — the feed's own, and the token's.
export type FeedPrice = {
  /** Raw `latestRoundData().answer`. */
  answer: bigint;
  /** Decimals of the feed itself (8 for a Chainlink USD feed). */
  feedDecimals: number;
  /** Decimals of the token the feed prices. */
  tokenDecimals: number;
};

/**
 * Tick at which the pair trades according to the two USD feeds.
 *
 * The identity is the same one `priceAtTick` inverts: a pool's raw price is token1 per token0 in BASE
 * units, so the human ratio (usd0 / usd1) has to be scaled by the decimal gap before the logarithm.
 * Returns undefined rather than a wrong number when a feed is missing or non-positive — a zero or
 * negative answer means the feed is broken, and the guard on chain rejects that case too.
 */
export function referenceTick(price0: FeedPrice | undefined, price1: FeedPrice | undefined): number | undefined {
  if (!price0 || !price1) return undefined;
  const usd0 = Number(price0.answer) / 10 ** price0.feedDecimals;
  const usd1 = Number(price1.answer) / 10 ** price1.feedDecimals;
  if (!(usd0 > 0) || !(usd1 > 0)) return undefined;
  const raw = (usd0 / usd1) * 10 ** (price1.tokenDecimals - price0.tokenDecimals);
  if (!(raw > 0) || !Number.isFinite(raw)) return undefined;
  return Math.round(Math.log(raw) / Math.log(1.0001));
}

/**
 * How far a range's midpoint sits from the reference, in basis points of price.
 *
 * Ticks are logarithmic, so a tick distance is a ratio: 1.0001^Δ − 1. The contract measures the same
 * thing on prices, and the two agree to well under a basis point over the distances that matter here.
 * Reported as an absolute value — the guard does not care which side the range drifted to.
 */
export function midOffsetBps(tickLower: number, tickUpper: number, reference: number): number {
  const mid = (tickLower + tickUpper) / 2;
  return Math.abs(1.0001 ** (mid - reference) - 1) * 10_000;
}

/**
 * How far the pool's price sits from the reference, in basis points, SIGNED: positive when the pool
 * trades above it (more token1 per token0), negative below.
 *
 * This is the distance the oracle's spot guard checks when an operator adds liquidity — on the price
 * AFTER any pre-swap in the same call, but where the pool already sits is where that swap starts. The
 * sign says which way a swap has to push to bring it back: token0 in lowers the price, token1 in raises
 * it. Callers that only need the size take `Math.abs`.
 */
export function spotOffsetBps(poolTick: number, reference: number): number {
  return (1.0001 ** (poolTick - reference) - 1) * 10_000;
}

/**
 * How far past the operator's bound a range's midpoint sits, in bps of price — undefined when it is
 * within the bound, or when there is no reference or no bound to measure against (an owner, a feed
 * that cannot be read, an oracle that predates `maxMidOffsetBps`). The manager applies this to every
 * operator add, a top-up included: it re-adds on the position's own ticks, so a position that drifted
 * off the reference cannot be topped up by an operator until it is recentered.
 */
export function rangeOffReference(
  tickLower: number,
  tickUpper: number,
  ref: { tick?: number; maxMidOffsetBps?: number },
): number | undefined {
  if (ref.tick === undefined || ref.maxMidOffsetBps === undefined) return undefined;
  const off = midOffsetBps(tickLower, tickUpper, ref.tick);
  return off > ref.maxMidOffsetBps ? off : undefined;
}
