import type { PositionView } from "@/lib/types";

// Deciding whether a pool can still take a two-sided deposit.
//
// A pool has no range — a range belongs to a position. What a stable manager applies is a product
// policy: one position per pool, always at one range, fixed at `initialize`. That range is public —
// `rangeOf(poolId)` on the manager, `UniLens.stableRanges(manager)` for all pools at once (the MCP
// server's Reader.stableRange reads it; task_143). This module still works from positions only, where
// `UniLens.positions` carries the real ticks and for the stable product the salt IS the poolId; wiring
// the lens read into the dApp is a follow-up.
//
// The rule that matters: when the range is unknown, say nothing. The predecessor of this module
// substituted 0/0 for "unknown" and compared the live tick against that, which reduced the test to
// "tick ≠ 0" and disabled every stable pool not sitting exactly on par — including healthy ones
// whose position was comfortably in range.

export type KnownRange = { lower: number; upper: number };

/**
 * Real ranges of the manager's open positions, keyed by lower-cased salt.
 *
 * Only positions with liquidity are included: a fully-withdrawn position tells us nothing about the
 * range the manager would open the next one at (and the manager's own `positionOf` returns an empty
 * struct at zero liquidity, so it would arrive here as 0/0 anyway).
 */
export function positionRanges(positions: readonly PositionView[] | undefined): Map<string, KnownRange> {
  const m = new Map<string, KnownRange>();
  positions?.forEach((p) => {
    if (p.liquidity > 0n) m.set(p.salt.toLowerCase(), { lower: p.tickLower, upper: p.tickUpper });
  });
  return m;
}

/**
 * Whether a live tick has left a known range, so a two-sided deposit is no longer possible.
 *
 * Unknown range or unknown price ⇒ `false`. That is not a fail-open oversight but the point: we
 * cannot assert a position is out of range without knowing the range, and a warning that fires on
 * missing data is worse than no warning — it tells users to fix something that isn't broken.
 *
 * The interval is half-open, `[lower, upper)`, matching Uniswap's own definition and `inRange` in
 * lib/format.ts: at exactly `tickUpper` the position holds a single token, so it cannot take a
 * two-sided deposit either.
 */
export function isTickOutsideRange(tick: number | undefined, range: KnownRange | undefined): boolean {
  if (range === undefined || tick === undefined) return false;
  return tick < range.lower || tick >= range.upper;
}
