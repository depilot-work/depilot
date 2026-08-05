import type { Address } from "viem";
import { MAX_POOLS, defaultTickRange, poolCandidateKey, type PoolCandidate } from "@/lib/data/pools";
import type { PoolConfig, PoolKey } from "@/lib/types";

// The create wizard's pool selection, as pure data. The modal used to keep two disjoint selections —
// a Set of discovery keys and an array of manually-entered pools — and read only one of them
// depending on the open tab, which silently dropped the other. One list ends that, and it is the only
// shape in which "Selected (n/8)" and the on-chain cap can be honest.
//
// These live at module scope, not inside the component, because a helper defined in a component body
// that returns a fresh object opts that component out of the React Compiler (the constraint
// PositionCard, SplitBar and DivergingBars already pay for — see docs/audit-2026-08.md).

const ZERO: Address = "0x0000000000000000000000000000000000000000";

export type SelectedPool = PoolCandidate & {
  tickLower: number;
  tickUpper: number;
  /** false once a tick is hand-edited — recenterAutoRanges then leaves this pool alone. */
  autoRange: boolean;
};

/** Seed a candidate with the decimal-aware default range; the live tick re-centers it later. */
export function toSelected(p: PoolCandidate): SelectedPool {
  return { ...p, ...defaultTickRange(p.tickSpacing, p.decimals0, p.decimals1), autoRange: true };
}

export function toPoolKey(p: SelectedPool): PoolKey {
  return { currency0: p.currency0, currency1: p.currency1, fee: p.fee, tickSpacing: p.tickSpacing, hooks: ZERO };
}

export function toPoolConfig(p: SelectedPool): PoolConfig {
  return { key: toPoolKey(p), tickLower: p.tickLower, tickUpper: p.tickUpper };
}

/**
 * Add unless it is already there or the manager is full. Rejections return the SAME array reference,
 * so a click on a ninth pool re-renders nothing.
 */
export function addSelected(list: SelectedPool[], p: PoolCandidate): SelectedPool[] {
  if (list.length >= MAX_POOLS) return list;
  const k = poolCandidateKey(p);
  if (list.some((s) => poolCandidateKey(s) === k)) return list;
  return [...list, toSelected(p)];
}

export function removeSelected(list: SelectedPool[], key: string): SelectedPool[] {
  const next = list.filter((s) => poolCandidateKey(s) !== key);
  return next.length === list.length ? list : next;
}

/** Deselect if present (allowed even at the cap, so a full selection can still be swapped around). */
export function toggleSelected(list: SelectedPool[], p: PoolCandidate): SelectedPool[] {
  const k = poolCandidateKey(p);
  return list.some((s) => poolCandidateKey(s) === k) ? removeSelected(list, k) : addSelected(list, p);
}

/** Hand-editing a tick opts the pool out of auto re-centering — for that pool only. */
export function patchRange(
  list: SelectedPool[],
  key: string,
  field: "tickLower" | "tickUpper",
  value: number,
): SelectedPool[] {
  return list.map((s) => (poolCandidateKey(s) === key ? { ...s, [field]: value, autoRange: false } : s));
}
