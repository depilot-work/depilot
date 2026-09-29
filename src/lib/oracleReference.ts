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
  const exact = referenceTickExact(price0, price1);
  return exact === undefined ? undefined : Math.round(exact);
}

/**
 * The same reference before it is rounded onto the tick grid. A range is centred on the rounded one — a
 * range can only sit on whole ticks — but a verdict should be measured against the unrounded one, which
 * is the price the contract compares with (the audit's M5: rounding alone moves the answer by up to half
 * a basis point, enough to flip a range sitting on the bound).
 */
export function referenceTickExact(price0: FeedPrice | undefined, price1: FeedPrice | undefined): number | undefined {
  if (!price0 || !price1) return undefined;
  const usd0 = Number(price0.answer) / 10 ** price0.feedDecimals;
  const usd1 = Number(price1.answer) / 10 ** price1.feedDecimals;
  if (!(usd0 > 0) || !(usd1 > 0)) return undefined;
  const raw = (usd0 / usd1) * 10 ** (price1.tokenDecimals - price0.tokenDecimals);
  if (!(raw > 0) || !Number.isFinite(raw)) return undefined;
  return Math.log(raw) / Math.log(1.0001);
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
 * A `sqrtPriceX96` as a fractional tick — the pool's price itself rather than `slot0.tick`, which is
 * floored and so reads up to a whole basis point low. What `spotOffsetBps` wants when the spot bound's
 * margin is the question.
 */
export function sqrtPriceTick(sqrtPriceX96: bigint): number | undefined {
  const sp = Number(sqrtPriceX96) / 2 ** 96;
  if (!(sp > 0) || !Number.isFinite(sp)) return undefined;
  return (2 * Math.log(sp)) / Math.log(1.0001);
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
  ref: { tick?: number; tickExact?: number; maxMidOffsetBps?: number },
): number | undefined {
  const reference = ref.tickExact ?? ref.tick;
  if (reference === undefined || ref.maxMidOffsetBps === undefined) return undefined;
  // A verdict, so it is taken the way `_checkAdd` takes it rather than the way `midOffsetBps` displays
  // it: the midpoint truncated to a whole tick (int24 division rounds toward zero), measured against the
  // unrounded reference, and the distance floored to whole basis points. The float display version can
  // sit up to ~1 bps from that, which is the whole margin on a 10 bps bound (the audit's M5).
  const mid = Math.trunc((tickLower + tickUpper) / 2);
  const off = Math.floor(Math.abs(1.0001 ** (mid - reference) - 1) * 10_000);
  return off > ref.maxMidOffsetBps ? off : undefined;
}

// ---- One reading of the oracle, for the dApp's hook and the MCP Reader alike ----
//
// The lens → feeds → latestRoundData → reference chain used to be written twice, and the two had
// already drifted: the server dropped `maxSpotDeviationBps`, the hook kept a zero aggregator as a feed
// (the audit's M5). Both now do the reads their own way — a React query, a viem client — and hand the
// results here.

/** A feed as `UniLens.oracleStatus` lists it. */
export type OracleFeed = {
  currency: string;
  aggregator: string;
  /** Seconds after which the oracle treats an answer as stale and declines to judge. */
  heartbeat: number;
  feedDecimals: number;
  tokenDecimals: number;
};

/** The part of `UniLens.oracleStatus` a reference needs. Bounds absent ⇒ an oracle that predates them. */
export type OracleStatusView = {
  oracle: string;
  maxDeviationBps?: number | null;
  maxSpotDeviationBps?: number;
  maxMidOffsetBps?: number;
  feeds?: readonly OracleFeed[];
};

/** `latestRoundData()`'s answer and the time it was written. */
export type FeedRound = { answer: bigint; updatedAt: bigint };

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * The feeds the oracle holds for a pair, and the currencies it holds none for. A feed registered with a
 * zero aggregator is no feed: the contract's `_read` returns "no opinion" for it.
 */
export function pairFeeds(status: OracleStatusView | undefined, currency0: string, currency1: string) {
  const wired = status && status.oracle.toLowerCase() !== ZERO_ADDRESS ? status : undefined;
  const feedFor = (c: string) =>
    wired?.feeds?.find((f) => f.currency.toLowerCase() === c.toLowerCase() && f.aggregator.toLowerCase() !== ZERO_ADDRESS);
  const f0 = feedFor(currency0);
  const f1 = feedFor(currency1);
  const missing = [...(f0 ? [] : [currency0]), ...(f1 ? [] : [currency1])];
  return { wired, f0, f1, missing };
}

/**
 * Whether the oracle will refuse to judge on this answer because of its age — the contract's `_read`
 * tests: no timestamp, or one older than the heartbeat. `now` is CHAIN time (a block timestamp): the
 * contract measures against `block.timestamp`, and a browser clock a minute off would flip the verdict
 * near the edge. Unknown `now` ⇒ not judged.
 *
 * The contract's third test, a timestamp in the future, is deliberately NOT copied. On chain it reads
 * the round in the block it compares against, so it never fires on a live feed. Here the block comes
 * from a separate read — a parallel `getBlock` that a lagging node behind a load-balanced RPC may
 * answer, or a separately cached `useBlock` query — and a round written between the two reads lands
 * "in the future" of it. That round is the freshest there is; calling it stale refused the operator
 * exactly when the feed had just updated (review of the audit's U6 fix).
 *
 * Not modelled: an answer pinned at the aggregator's circuit breaker and a sequencer that is down or
 * inside its grace period. Both also make the oracle decline, and the simulation still names them.
 */
export function feedStale(round: FeedRound, heartbeat: number, now: bigint | undefined): boolean {
  if (now === undefined) return false;
  if (round.updatedAt === 0n) return true;
  // A round newer than our `now` is fresher than the block we happened to read — see above.
  return round.updatedAt < now && now - round.updatedAt > BigInt(heartbeat);
}

export type OracleReference = {
  /** The oracle the manager is wired to; undefined when none (an operator cannot act at all). */
  oracle?: string;
  /** Fair tick, rounded — what a range is centred on. */
  tick?: number;
  /** Fair tick before rounding — what a verdict is measured against. */
  tickExact?: number;
  /** Pool currencies the oracle has no feed for: no reference at all while any is listed. */
  missing: string[];
  /** Pool currencies whose feed answer is past its heartbeat: the oracle declines to judge. */
  stale: string[];
  maxMidOffsetBps?: number;
  maxSpotDeviationBps?: number;
  maxDeviationBps?: number;
};

/**
 * The reference, the bounds and what stands in the way of using them, from one `oracleStatus` read and
 * the two feeds' rounds (undefined where a read failed — the same as no feed).
 */
export function oracleReferenceFromStatus(args: {
  status: OracleStatusView | undefined;
  currency0: string;
  currency1: string;
  rounds: readonly [FeedRound | undefined, FeedRound | undefined];
  now?: bigint;
}): OracleReference {
  const { status, currency0, currency1, rounds, now } = args;
  const { wired, f0, f1, missing } = pairFeeds(status, currency0, currency1);
  const bounds = {
    oracle: wired?.oracle,
    maxMidOffsetBps: wired?.maxMidOffsetBps,
    maxSpotDeviationBps: wired?.maxSpotDeviationBps,
    maxDeviationBps: wired?.maxDeviationBps ?? undefined,
  };
  if (!f0 || !f1) return { ...bounds, missing, stale: [] };
  const price = (r: FeedRound | undefined, f: OracleFeed): FeedPrice | undefined =>
    r ? { answer: r.answer, feedDecimals: f.feedDecimals, tokenDecimals: f.tokenDecimals } : undefined;
  const p0 = price(rounds[0], f0);
  const p1 = price(rounds[1], f1);
  const stale = [
    ...(rounds[0] && feedStale(rounds[0], f0.heartbeat, now) ? [currency0] : []),
    ...(rounds[1] && feedStale(rounds[1], f1.heartbeat, now) ? [currency1] : []),
  ];
  const tickExact = referenceTickExact(p0, p1);
  return {
    ...bounds,
    // A stale answer still says where the market last was, so a range is still centred on it — the
    // `stale` list is what tells a caller the operator cannot act on it right now.
    tick: tickExact === undefined ? undefined : Math.round(tickExact),
    tickExact,
    missing,
    stale,
  };
}
