import type { Address } from "viem";
import type { AllocLeg } from "@/lib/planner/allocate";
import type { Flow } from "@/lib/tx/transfers";
import { aggregateRows, overspentTokens, spendList as spendListFor, type AllocRowBase } from "./rowAggregate";

// One pool row's contribution to the batch, emitted by AllocRow once its leg is built.
export type RowState = AllocRowBase<AllocLeg>;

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
  const agg = aggregateRows(rows);
  const { consumed } = agg;

  const sourceUsed = source === "auto" ? 0n : (consumed[source.toLowerCase()] ?? 0n);
  const over =
    source === "auto"
      ? overspentTokens(stables, consumed, idle)
      : sourceUsed > (idle[source.toLowerCase()] ?? 0n)
        ? [source]
        : [];

  const spendList: Flow[] =
    source === "auto"
      ? spendListFor(stables, consumed)
      : sourceUsed > 0n
        ? [{ token: source, value: sourceUsed }]
        : [];

  return { ...agg, sourceUsed, over, spendList };
}
