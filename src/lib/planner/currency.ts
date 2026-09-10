import type { Address } from "viem";
import type { PoolKey } from "@/lib/types";

// Currency identity across pool keys.
//
// A v4 `PoolKey` orders its two currencies by address, so the same token can be currency0 in one pool
// and currency1 in another. Any planner that carries amounts from one pool to another has to re-label
// them by address; carrying them by slot silently retypes wei of one token as raw units of a different
// one, and the arithmetic downstream stays self-consistent while being entirely wrong.
//
// Addresses arrive from three places — the lens, the chain config and the user — with no agreement on
// case, so every comparison is case-insensitive.

export const sameCurrency = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();

/** Which slot `c` occupies in `key`, or undefined when the pool does not trade it. */
export function slotOf(key: PoolKey, c: Address): 0 | 1 | undefined {
  if (sameCurrency(key.currency0, c)) return 0;
  if (sameCurrency(key.currency1, c)) return 1;
  return undefined;
}

/** Whether two pools trade at least one currency in common. */
export function sharesCurrency(a: PoolKey, b: PoolKey): boolean {
  return slotOf(b, a.currency0) !== undefined || slotOf(b, a.currency1) !== undefined;
}
