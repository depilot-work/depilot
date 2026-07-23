import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { deriveVolatileAllocationPlan, type VolatileRowState } from "@/lib/planner/volatileAllocPlan";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const C = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const S1 = ("0x" + "11".repeat(32)) as Hex;
const S2 = ("0x" + "22".repeat(32)) as Hex;
const leg = {} as VolatileAllocLeg; // opaque — the plan only passes it through

function row(p: Partial<VolatileRowState>): VolatileRowState {
  return { leg, deployUsd: 0, swapUsd: 0, topup: false, salt: S1, c0: A, c1: B, used0: 0n, used1: 0n, ...p };
}

describe("deriveVolatileAllocationPlan", () => {
  it("drops zero rows and sums opens/topups + totals", () => {
    const rows = {
      r1: row({ salt: S1, deployUsd: 100, swapUsd: 5, used0: 100n, used1: 0n }),
      r2: row({ salt: S2, deployUsd: 50, topup: true, used0: 0n, used1: 50n }),
      r3: row({ deployUsd: 0 }), // ignored
    };
    const plan = deriveVolatileAllocationPlan({ rows, tokens: [A, B], idle: { [A.toLowerCase()]: 1000n, [B.toLowerCase()]: 1000n } });
    expect(plan.active).toHaveLength(2);
    expect(plan.legs).toHaveLength(2);
    expect(plan.opens).toBe(1);
    expect(plan.topups).toBe(1);
    expect(plan.totalDeploy).toBe(150);
    expect(plan.totalSwap).toBe(5);
    expect(plan.over).toEqual([]);
    expect(plan.dupSalts).toEqual([]);
  });

  it("aggregates a shared token bucket across pools and flags over-spend", () => {
    // Two pools both draw from A (USDC): 300 + 300 = 600 > idle 500.
    const rows = {
      r1: row({ salt: S1, deployUsd: 10, c0: A, c1: B, used0: 300n, used1: 0n }),
      r2: row({ salt: S2, deployUsd: 10, c0: A, c1: C, used0: 300n, used1: 0n }),
    };
    const idle = { [A.toLowerCase()]: 500n, [B.toLowerCase()]: 1000n, [C.toLowerCase()]: 1000n };
    const plan = deriveVolatileAllocationPlan({ rows, tokens: [A, B, C], idle });
    expect(plan.consumed[A.toLowerCase()]).toBe(600n);
    expect(plan.over).toEqual([A]);
    expect(plan.spendList).toEqual([{ token: A, value: 600n }]);
  });

  it("flags duplicate salts targeted by more than one active leg", () => {
    const rows = {
      r1: row({ salt: S1, deployUsd: 10, used0: 1n }),
      r2: row({ salt: S1, deployUsd: 10, used1: 1n }), // same salt → collision
      r3: row({ salt: S2, deployUsd: 10, used0: 1n }),
    };
    const plan = deriveVolatileAllocationPlan({ rows, tokens: [A, B], idle: { [A.toLowerCase()]: 1000n, [B.toLowerCase()]: 1000n } });
    expect(plan.dupSalts).toEqual([S1]);
  });
});
