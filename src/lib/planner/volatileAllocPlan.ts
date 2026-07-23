import type { Address, Hex } from "viem";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";
import type { Flow } from "@/lib/tx/transfers";

// One volatile row's contribution to the batch, emitted by VolatileAllocRow once its leg is built.
// Mirrors Stable's RowState (src/lib/planner/allocatePlan.ts) plus `salt` — volatile allows multiple
// positions per pool, so the salt is needed for the duplicate-salt collision guard.
export type VolatileRowState = {
  leg: VolatileAllocLeg;
  deployUsd: number;
  swapUsd: number;
  topup: boolean;
  salt: Hex;
  c0: Address;
  c1: Address;
  used0: bigint;
  used1: bigint;
};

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
  const active = Object.values(rows).filter((r) => r.deployUsd > 0);
  const legs = active.map((r) => r.leg);
  const opens = active.filter((r) => !r.topup).length;
  const topups = active.filter((r) => r.topup).length;
  const totalDeploy = active.reduce((s, r) => s + r.deployUsd, 0);
  const totalSwap = active.reduce((s, r) => s + r.swapUsd, 0);

  const consumed: Record<string, bigint> = {};
  active.forEach((r) => {
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    consumed[a0] = (consumed[a0] ?? 0n) + r.used0;
    consumed[a1] = (consumed[a1] ?? 0n) + r.used1;
  });

  const over = tokens.filter((a) => (consumed[a.toLowerCase()] ?? 0n) > (idle[a.toLowerCase()] ?? 0n));

  // Duplicate-salt guard: a salt used by two or more active legs.
  const saltCount = new Map<string, number>();
  active.forEach((r) => saltCount.set(r.salt.toLowerCase(), (saltCount.get(r.salt.toLowerCase()) ?? 0) + 1));
  const dupSalts = [
    ...new Map(active.filter((r) => (saltCount.get(r.salt.toLowerCase()) ?? 0) > 1).map((r) => [r.salt.toLowerCase(), r.salt])).values(),
  ];

  const spendList: Flow[] = tokens
    .filter((a) => (consumed[a.toLowerCase()] ?? 0n) > 0n)
    .map((a) => ({ token: a, value: consumed[a.toLowerCase()] }));

  return { active, legs, opens, topups, totalDeploy, totalSwap, consumed, over, dupSalts, spendList };
}
