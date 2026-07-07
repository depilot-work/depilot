import type { Address } from "viem";
import type { AllocLeg } from "@/lib/planner/allocate";
import type { Flow } from "@/lib/tx/transfers";

// One pool row's contribution to the batch, emitted by AllocRow once its leg is built.
export type RowState = {
  leg: AllocLeg;
  deployUsd: number;
  swapUsd: number;
  topup: boolean;
  c0: Address;
  c1: Address;
  used0: bigint;
  used1: bigint;
};

export type AllocationPlan = {
  active: RowState[];
  legs: AllocLeg[];
  opens: number;
  topups: number;
  totalDeploy: number;
  totalSwap: number;
  consumed: Record<string, bigint>;
  sourceUsed: bigint;
  over: Address[];
  spendList: Flow[];
};

/**
 * Pure derivation of the batch from the current per-pool rows. Aggregates each token's consumption
 * and compares it to idle so the UI can block over-spend before it reverts on-chain.
 *
 * - auto: every managed stable must fit its idle (both pool sides drawn from idle).
 * - single-source: only `source` is drawn from idle (the other side comes from the in-pool swap),
 *   so only the source token is guarded / listed as spent.
 */
export function deriveAllocationPlan(args: {
  rows: Record<string, RowState>;
  source: Address | "auto";
  stables: readonly Address[];
  idle: Record<string, bigint>;
}): AllocationPlan {
  const { rows, source, stables, idle } = args;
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

  const sourceUsed = source === "auto" ? 0n : consumed[source.toLowerCase()] ?? 0n;
  const over =
    source === "auto"
      ? stables.filter((a) => (consumed[a.toLowerCase()] ?? 0n) > (idle[a.toLowerCase()] ?? 0n))
      : sourceUsed > (idle[source.toLowerCase()] ?? 0n)
        ? [source]
        : [];

  const spendList: Flow[] =
    source === "auto"
      ? stables
          .filter((a) => (consumed[a.toLowerCase()] ?? 0n) > 0n)
          .map((a) => ({ token: a, value: consumed[a.toLowerCase()] }))
      : sourceUsed > 0n
        ? [{ token: source, value: sourceUsed }]
        : [];

  return { active, legs, opens, topups, totalDeploy, totalSwap, consumed, sourceUsed, over, spendList };
}
