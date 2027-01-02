import type { Address } from "viem";
import { MAX_POOLS, defaultTickRange, type PoolCandidate } from "@/lib/data/pools";
import type { Product } from "@/lib/product";
import { isValidPoolConfig, isValidPoolKey, type PoolConfig, type PoolKey } from "@/lib/types";

// The create wizard's pool selection, as pure data. The modal used to keep two disjoint selections —
// a Set of discovery keys and an array of manually-entered pools — and read only one of them
// depending on the open tab, which silently dropped the other. One list ends that, and it is the only
// shape in which "Selected (n/8)" and the on-chain cap can be honest.
//
// These live at module scope, not inside the component, because a helper defined in a component body
// that returns a fresh object opts that component out of the React Compiler (the constraint
// PositionCard, SplitBar and DivergingBars already pay for — see docs/audit-2026-08.md).

const ZERO: Address = "0x0000000000000000000000000000000000000000";

/**
 * Selection identity. Deliberately NOT `poolCandidateKey`, which stops at pair+fee: a PoolKey carries
 * tickSpacing too, so same-pair-same-fee-different-spacing are two real pools on v4. Without the
 * spacing here, a candidate whose spacing never resolved (gateway pools carry `0`) could not be
 * replaced by re-adding it from the Manual tab — the add would be rejected as a duplicate, silently,
 * and the wizard would sit unencodable with no way out.
 */
export const selectionKey = (p: { currency0: Address; currency1: Address; fee: number; tickSpacing: number }) =>
  `${p.currency0.toLowerCase()}-${p.currency1.toLowerCase()}-${p.fee}-${p.tickSpacing}`;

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
 * so a click past the cap re-renders nothing.
 */
export function addSelected(list: SelectedPool[], p: PoolCandidate): SelectedPool[] {
  if (list.length >= MAX_POOLS) return list;
  const k = selectionKey(p);
  if (list.some((s) => selectionKey(s) === k)) return list;
  return [...list, toSelected(p)];
}

export function removeSelected(list: SelectedPool[], key: string): SelectedPool[] {
  const next = list.filter((s) => selectionKey(s) !== key);
  return next.length === list.length ? list : next;
}

/** Deselect if present (allowed even at the cap, so a full selection can still be swapped around). */
export function toggleSelected(list: SelectedPool[], p: PoolCandidate): SelectedPool[] {
  const k = selectionKey(p);
  return list.some((s) => selectionKey(s) === k) ? removeSelected(list, k) : addSelected(list, p);
}

/**
 * Why this pool cannot be encoded, in the user's terms — `undefined` when it is fine.
 *
 * There are three separate reasons and they need three separate answers. The wizard used to state only
 * the first ("missing tick spacing, pick a different pool"), which was true while ranges were derived
 * automatically; now that Advanced can hand-edit a tick, that message would send someone to replace a
 * perfectly good pool because they typed a number off the spacing grid.
 */
export function poolIssue(p: SelectedPool, product: Product): string | undefined {
  if (!isValidPoolKey(toPoolKey(p))) return "Tick spacing is unknown for this pool — remove it and add it from the Manual tab.";
  if (product !== "stable") return undefined; // Volatile carries no range at creation
  if (isValidPoolConfig(toPoolConfig(p))) return undefined;
  if (p.tickLower >= p.tickUpper) return "The lower tick must be below the upper one.";
  return `Both ticks must be multiples of ${p.tickSpacing}.`;
}

/** Hand-editing a tick opts the pool out of auto re-centering — for that pool only. */
export function patchRange(
  list: SelectedPool[],
  key: string,
  field: "tickLower" | "tickUpper",
  value: number,
): SelectedPool[] {
  return list.map((s) => (selectionKey(s) === key ? { ...s, [field]: value, autoRange: false } : s));
}

/**
 * Whether the selection holds pools in native ETH AND pools in the chain's WETH (task_338).
 *
 * For Uniswap v4 the two are different currencies. A manager with both keeps them apart: capital that
 * reaches a WETH pool cannot enter an ETH pool (or back) except through a swap, because an operator
 * cannot wrap or unwrap — so a move between the two pays a pool fee, and idle in the "other" unit waits
 * for a swap. Not an error, but the one choice at creation that quietly costs later.
 */
export function mixesNativeAndWrapped(pools: readonly { currency0: Address; currency1: Address }[], weth: Address | undefined): boolean {
  if (!weth) return false;
  const w = weth.toLowerCase();
  const has = (pred: (c: string) => boolean) => pools.some((p) => pred(p.currency0.toLowerCase()) || pred(p.currency1.toLowerCase()));
  return has((c) => c === ZERO.toLowerCase()) && has((c) => c === w);
}
