// Default range helper. Copied from the frontend's `src/lib/data/pools.ts:rangeAroundTick` on
// purpose: importing it from there pulls the whole pool-discovery module — a subgraph client and its
// fetch paths — into the published bundle, code this server never runs. Keep the two in sync if the
// UI's default width ever changes.
//
// The copy previously omitted the `usableSpacing` guard, which the frontend original gained after a
// `tickSpacing` of 0 turned every tick into NaN and `BigInt(NaN)` threw a RangeError inside viem's
// int24 encoder. That guard matters more here than there: this server's `tickSpacing` arrives from a
// model (`AllocLegInput`), not from a validated pool row.

/** A tickSpacing that can actually be snapped to: a finite positive integer. */
export function usableSpacing(tickSpacing: number): boolean {
  return Number.isInteger(tickSpacing) && tickSpacing > 0;
}

// Symmetric, tickSpacing-aligned range of ±(spacing*100) centered on a given tick (snapped to
// spacing). Returns the degenerate {0, 0} when the inputs cannot produce a real range — deliberately
// NOT a valid range, so a caller that skips validation still fails loudly rather than encoding NaN.
export function rangeAroundTick(tickSpacing: number, tick: number): { tickLower: number; tickUpper: number } {
  if (!usableSpacing(tickSpacing) || !Number.isFinite(tick)) return { tickLower: 0, tickUpper: 0 };
  const half = tickSpacing * 100;
  const center = Math.round(tick / tickSpacing) * tickSpacing;
  return { tickLower: center - half, tickUpper: center + half };
}
