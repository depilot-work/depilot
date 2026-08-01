import type { Address, Hex } from "viem";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";
import type { Flow } from "@/lib/tx/transfers";
import { aggregateRows, overspentTokens, spendList as spendListFor, type AllocRowBase } from "./rowAggregate";

// One volatile row's contribution to the batch, emitted by VolatileAllocRow once its leg is built.
// The shared shape plus `salt` — volatile allows multiple positions per pool, so the salt is needed
// for the duplicate-salt collision guard.
export type VolatileRowState = AllocRowBase<VolatileAllocLeg> & { salt: Hex };

export type VolatileAllocationPlan = {
  active: VolatileRowState[];
  legs: VolatileAllocLeg[];
  opens: number;
  topups: number;
  totalDeploy: number;
  totalSwap: number;
  consumed: Record<string, bigint>; // lowercased token addr -> total drawn from idle
  over: Address[]; // tokens whose consumption exceeds idle
  dupSalts: Hex[]; // salts targeted by >1 active leg (would collide in one batch)
  spendList: Flow[];
};

/**
 * Pure derivation of the volatile allocate batch from the current per-pool rows. Volatile has no
 * `allocateFrom`, so it is always the "auto" case: every token must fit its own idle (both pool sides
 * are drawn from idle, or a single side funds the pre-swap). Aggregates each token's consumption across
 * ALL rows and pools (shared buckets), and flags any salt targeted by more than one active leg — two
 * legs with the same salt in one `allocate()` call would double-add / collide on-chain.
 */
export function deriveVolatileAllocationPlan(args: {
  rows: Record<string, VolatileRowState>;
  tokens: readonly Address[]; // union of currency0+currency1 across all pools
  idle: Record<string, bigint>; // lowercased token addr -> idle balance
}): VolatileAllocationPlan {
  const { rows, tokens, idle } = args;
  const agg = aggregateRows(rows);
  const { active, consumed } = agg;

  const over = overspentTokens(tokens, consumed, idle);

  // Duplicate-salt guard: a salt used by two or more active legs.
  const saltCount = new Map<string, number>();
  active.forEach((r) => saltCount.set(r.salt.toLowerCase(), (saltCount.get(r.salt.toLowerCase()) ?? 0) + 1));
  const dupSalts = [
    ...new Map(active.filter((r) => (saltCount.get(r.salt.toLowerCase()) ?? 0) > 1).map((r) => [r.salt.toLowerCase(), r.salt])).values(),
  ];

  const spendList: Flow[] = spendListFor(tokens, consumed);

  return { ...agg, over, dupSalts, spendList };
}
