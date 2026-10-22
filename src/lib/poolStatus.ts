import type { PoolApr } from "@/lib/data/poolApr";
import type { PoolStatsRejectReason } from "@/lib/data/pools";
import { aprWindowSuffix, inRange } from "@/lib/format";

// The status dot on a configured-pool chip (Portfolio → "Available pools", task_187).
//
// Owner's rule: the PULSE says "this manager has a position here"; the COLOUR says how the pool looks.
// Phase 1 only reads what the page already holds — the lens `info.pools` (price + active liquidity),
// the manager's positions, and the /api/pool cache entry usePoolAprs shares with the position cards.
// Oracle-based states (operator actions paused / near the limit) are phase 2, see the task file.
//
// Kept pure so the whole decision table is one unit test, not a rendered page.

export type PoolDotVariant = "ok" | "warn" | "bad" | "idle" | "unknown";

export type PoolStatusInput = {
  /** From the lens `info.pools` (or a position's own read); undefined when nothing carried it. */
  sqrtPriceX96?: bigint;
  /** Active liquidity at the current tick, same source. */
  liquidity?: bigint;
  /** The manager's positions in THIS pool (already grouped by poolId); undefined while loading. */
  positions?: readonly { sqrtPriceX96: bigint; tickLower: number; tickUpper: number }[];
  /** Fee APR from the shared /api/pool cache entry; undefined while loading or with no source. */
  apr?: PoolApr;
  /** The APR query is still in flight (false on a chain with no source). */
  aprPending?: boolean;
  /** The index answered and refused the pool's record (negative / implausible balance). */
  rejected?: PoolStatsRejectReason;
};

export type PoolStatus = { variant: PoolDotVariant; pulse: boolean; label: string };

export const POOL_STATUS_TEXT = {
  noLiquidity: "No active liquidity at the current price — don't allocate here",
  rejected: "The index reports an impossible balance for this pool — check it before allocating",
  outOfRange: "Your position is out of range — earning no fees; recenter needed",
  noFees: "No fees in the last 24h — little trading in this pool",
  healthy: "Healthy",
  unknown: "Status unavailable",
} as const;

function healthyLabel(apr?: PoolApr): string {
  if (!apr) return POOL_STATUS_TEXT.healthy;
  // "(24h)", "(14d)"; no window → no brackets. Reuses the suffix the chips already print.
  const window = aprWindowSuffix(apr.windowDays).replace(" · ", "");
  return `${POOL_STATUS_TEXT.healthy} · fee APR ${apr.pct.toFixed(2)}%${window ? ` (${window})` : ""}`;
}

function base({ sqrtPriceX96, liquidity, positions, apr, aprPending, rejected }: PoolStatusInput): {
  variant: PoolDotVariant;
  label: string;
} {
  // 1. bad — nothing to earn at the current price, or the pool's own record is not believable.
  if (liquidity === 0n || sqrtPriceX96 === 0n) return { variant: "bad", label: POOL_STATUS_TEXT.noLiquidity };
  if (rejected) return { variant: "bad", label: POOL_STATUS_TEXT.rejected };
  // 2. warn — the manager's own money here is idle.
  if (positions?.some((p) => !inRange(p))) return { variant: "warn", label: POOL_STATUS_TEXT.outOfRange };
  // 3. idle — the pool answered and paid nothing in the last complete day.
  if (apr && apr.pct === 0) return { variant: "idle", label: POOL_STATUS_TEXT.noFees };
  // Still waiting for the APR: say nothing rather than flash green and then go grey.
  if (aprPending) return { variant: "unknown", label: POOL_STATUS_TEXT.unknown };
  // 4. ok — nothing above fired, and something shows the pool is live: a price, or fees paid in the
  // last window (the direct-read fallback of useManagerInfo carries no price for a pool the manager
  // holds no position in, and fees cannot be paid by a pool without a price).
  if (sqrtPriceX96 !== undefined || (apr && apr.pct > 0)) return { variant: "ok", label: healthyLabel(apr) };
  // 5. unknown — the lens did not give us a price.
  return { variant: "unknown", label: POOL_STATUS_TEXT.unknown };
}

export function poolStatus(input: PoolStatusInput): PoolStatus {
  const { variant, label } = base(input);
  const n = input.positions?.length ?? 0;
  const pulse = n > 0;
  return {
    variant,
    pulse,
    label: pulse ? `${label} · you have ${n} position${n === 1 ? "" : "s"}` : label,
  };
}
