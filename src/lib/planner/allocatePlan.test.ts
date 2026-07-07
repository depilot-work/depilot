import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { deriveAllocationPlan, type RowState } from "@/lib/planner/allocatePlan";
import type { AllocLeg } from "@/lib/planner/allocate";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address; // 6dp stable
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address; // 6dp stable
const leg = {} as AllocLeg; // opaque here — the plan only passes it through

function row(p: Partial<RowState>): RowState {
  return { leg, deployUsd: 0, swapUsd: 0, topup: false, c0: A, c1: B, used0: 0n, used1: 0n, ...p };
}

describe("deriveAllocationPlan", () => {
  it("drops zero/negative rows and sums opens/topups + totals", () => {
    const rows = {
      p1: row({ deployUsd: 100, swapUsd: 5, used0: 100n, used1: 0n }),
      p2: row({ deployUsd: 50, topup: true, used0: 0n, used1: 50n }),
      p3: row({ deployUsd: 0 }), // ignored
    };
    const plan = deriveAllocationPlan({ rows, source: "auto", stables: [A, B], idle: { [A.toLowerCase()]: 1000n, [B.toLowerCase()]: 1000n } });
    expect(plan.active).toHaveLength(2);
    expect(plan.legs).toHaveLength(2);
    expect(plan.opens).toBe(1);
    expect(plan.topups).toBe(1);
    expect(plan.totalDeploy).toBe(150);
    expect(plan.totalSwap).toBe(5);
    expect(plan.over).toEqual([]);
  });

  it("auto mode flags every token whose consumption exceeds idle", () => {
    const rows = { p1: row({ deployUsd: 10, used0: 500n, used1: 500n }) };
    const idle = { [A.toLowerCase()]: 400n, [B.toLowerCase()]: 1000n };
    const plan = deriveAllocationPlan({ rows, source: "auto", stables: [A, B], idle });
    expect(plan.over).toEqual([A]); // A over (500>400), B fits (500<=1000)
    expect(plan.consumed[A.toLowerCase()]).toBe(500n);
    expect(plan.spendList.map((f) => f.token)).toEqual([A, B]);
    expect(plan.sourceUsed).toBe(0n);
  });

  it("single-source mode guards and lists only the source token", () => {
    const rows = { p1: row({ deployUsd: 10, used0: 300n, used1: 200n }) };
    const idle = { [A.toLowerCase()]: 250n, [B.toLowerCase()]: 0n };
    const plan = deriveAllocationPlan({ rows, source: A, stables: [A, B], idle });
    expect(plan.sourceUsed).toBe(300n);
    expect(plan.over).toEqual([A]); // 300 > 250
    expect(plan.spendList).toEqual([{ token: A, value: 300n }]);
  });

  it("single-source with source within idle → no over, spends the source", () => {
    const rows = { p1: row({ deployUsd: 10, used0: 100n, used1: 999n }) };
    const idle = { [A.toLowerCase()]: 250n };
    const plan = deriveAllocationPlan({ rows, source: A, stables: [A, B], idle });
    expect(plan.over).toEqual([]);
    expect(plan.spendList).toEqual([{ token: A, value: 100n }]);
  });
});
