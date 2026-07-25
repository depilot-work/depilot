// Default range helper. Copied (4 lines) from the frontend's `src/lib/data/pools.ts:rangeAroundTick`
// on purpose: importing it from there pulls the whole pool-discovery module — a subgraph client and its
// fetch paths — into the published bundle, code this server never runs. Keep the two in sync if the
// UI's default width ever changes.
export function rangeAroundTick(tickSpacing: number, tick: number): { tickLower: number; tickUpper: number } {
  const half = tickSpacing * 100;
  const center = Math.round(tick / tickSpacing) * tickSpacing;
  return { tickLower: center - half, tickUpper: center + half };
}
