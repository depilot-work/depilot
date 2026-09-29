import { describe, expect, it } from "vitest";
import { formatUnits, type Address, type Hex } from "viem";
import { poolIdOf } from "@/lib/planner/allocate";
import { splitIdleAcrossRows, type BudgetRow, type BudgetToken } from "@/lib/planner/idleBudget";
import { optimizeVolatileAllocate } from "@/lib/planner/optimizeVolatileAllocate";
import { weightsFor } from "@/lib/planner/waterfill";
import { buildVolatileAllocRow } from "@/lib/planner/volatileAllocate";
import { deriveVolatileAllocationPlan, type VolatileRowState } from "@/lib/planner/volatileAllocPlan";

// End-to-end guard for task_048: what Optimize fills must be a batch the manager can actually fund.
// The fixture is the live state of the Arbitrum volatile manager 0x6072…264b that reported the bug —
// four pools over three tokens, sub-dollar idle, an 8-decimal token. Before the fix this produced
// "Planned amounts exceed idle for ETH, WBTC": ETH over by 20.3% (every row sized against the whole
// idle) and WBTC over by 1_140_662× (exponential notation reaching parseUnits).

const ETH = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;
const WBTC = "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f" as Address;
const HOOKS = "0x0000000000000000000000000000000000000000" as Address;

const DEC: Record<string, number> = { [ETH.toLowerCase()]: 18, [USDC.toLowerCase()]: 6, [WBTC.toLowerCase()]: 8 };
const SYM: Record<string, string> = { [ETH.toLowerCase()]: "ETH", [USDC.toLowerCase()]: "USDC", [WBTC.toLowerCase()]: "WBTC" };
const PX: Record<string, number> = {
  [ETH.toLowerCase()]: 1858.6922079550557,
  [USDC.toLowerCase()]: 0.9999999999999999,
  [WBTC.toLowerCase()]: 63461.38355608214,
};

const idle: Record<string, bigint> = {
  [ETH.toLowerCase()]: 105660262193817n, // 0.00010566 ETH ≈ $0.196
  [USDC.toLowerCase()]: 513418n, // $0.513
  [WBTC.toLowerCase()]: 335n, // 0.00000335 WBTC ≈ $0.213
};

const POOLS = [
  { c0: ETH, c1: USDC, fee: 500, ts: 10, sqrt: 3416743727830677109878521n, liq: 135516532793711432n },
  { c0: WBTC, c1: USDC, fee: 500, ts: 10, sqrt: 1996966955932432000000000000000n, liq: 452693688638n },
  { c0: WBTC, c1: USDC, fee: 3000, ts: 60, sqrt: 1998352713304651697628933674860n, liq: 67149313821n },
  { c0: ETH, c1: USDC, fee: 3000, ts: 60, sqrt: 3415210806043331986160448n, liq: 282881855359824719n },
].map((p) => ({ ...p, key: { currency0: p.c0, currency1: p.c1, fee: p.fee, tickSpacing: p.ts, hooks: HOOKS } }));

/** The page's own pipeline: Optimize → per-row budget → row builder → the overspend guard. */
function runOptimizeAndPlan(fixture = { pools: POOLS, idle }) {
  const { pools: POOLS, idle } = fixture;
  const idleUsd: Record<string, number> = {};
  for (const [a, bal] of Object.entries(idle)) idleUsd[a] = Number(formatUnits(bal, DEC[a])) * PX[a];

  const optPools = POOLS.map((p) => {
    const id = poolIdOf(p.key) as Hex;
    const [a0, a1] = [p.c0.toLowerCase(), p.c1.toLowerCase()];
    return {
      poolId: id,
      rowId: `${id}:new`,
      currency0: p.c0,
      currency1: p.c1,
      liquidity: p.liq,
      inRange: true,
      // As the page passes them (task_148): depth, not raw L, across ETH/USDC and WBTC/USDC.
      dec0: DEC[a0],
      dec1: DEC[a1],
      price0: PX[a0],
      price1: PX[a1],
    };
  });
  const amounts = optimizeVolatileAllocate({ pools: optPools, idleUsd, hasLiquidity: true });

  const slots: BudgetRow[] = optPools.map((p) => ({ rowId: p.rowId, c0: p.currency0, c1: p.currency1 }));
  const budgetTokens: Record<string, BudgetToken> = {};
  for (const a of Object.keys(idle)) budgetTokens[a] = { decimals: DEC[a], price: PX[a] };
  const budgets = splitIdleAcrossRows({ rows: slots, amounts, idle, tokens: budgetTokens });

  const rows: Record<string, VolatileRowState> = {};
  POOLS.forEach((p, i) => {
    const rowId = optPools[i].rowId;
    const usd = Number(amounts[rowId] ?? 0);
    if (!usd) return;
    const b = budgets[rowId];
    const built = buildVolatileAllocRow({
      key: p.key,
      tickLower: -100000,
      tickUpper: 100000,
      sqrtPriceX96: p.sqrt,
      usd,
      dec0: DEC[p.c0.toLowerCase()],
      dec1: DEC[p.c1.toLowerCase()],
      sym0: SYM[p.c0.toLowerCase()],
      sym1: SYM[p.c1.toLowerCase()],
      price0: PX[p.c0.toLowerCase()],
      price1: PX[p.c1.toLowerCase()],
      idle0: b.idle0,
      idle1: b.idle1,
      slippageBps: 50,
    })!;
    rows[rowId] = {
      leg: built.leg,
      deployUsd: usd,
      swapUsd: built.swapUsd,
      topup: false,
      salt: built.leg.salt,
      c0: p.c0,
      c1: p.c1,
      used0: built.used0,
      used1: built.used1,
    };
  });

  const tokens = [ETH, USDC, WBTC];
  return { amounts, plan: deriveVolatileAllocationPlan({ rows, tokens, idle }) };
}

describe("volatile Optimize produces a fundable batch", () => {
  it("fills every pool without overspending any token", () => {
    const { amounts, plan } = runOptimizeAndPlan();
    expect(Object.keys(amounts).length).toBe(4);
    expect(plan.over).toEqual([]);
    expect(plan.legs.length).toBe(4);
  });

  it("keeps each token's draw inside idle", () => {
    const { plan } = runOptimizeAndPlan();
    for (const [token, amount] of Object.entries(idle)) {
      expect(plan.consumed[token] ?? 0n).toBeLessThanOrEqual(amount);
    }
  });

  it("sizes the 8-decimal leg in base units, not 10^7 of them", () => {
    const { plan } = runOptimizeAndPlan();
    // Pre-fix this was 382122285 against an idle of 335.
    expect(plan.consumed[WBTC.toLowerCase()]).toBeLessThan(1000n);
  });

  // task_048 left this open: on raw L the ETH pools took 99.9998% of the weight only because
  // ETH(18)/USDC(6) L reads ~10⁶× WBTC(8)/USDC(6) L. In USD depth (L·√(p0·p1/10^(d0+d1))) the WBTC
  // 0.05% pool is deeper than ETH 0.05%, and the two WBTC pools carry ~42% between them.
  it("weighs ETH/USDC and WBTC/USDC by USD depth, not raw L", () => {
    const opt = POOLS.map((p) => ({
      currency0: p.c0,
      currency1: p.c1,
      liquidity: p.liq,
      dec0: DEC[p.c0.toLowerCase()],
      dec1: DEC[p.c1.toLowerCase()],
      price0: PX[p.c0.toLowerCase()],
      price1: PX[p.c1.toLowerCase()],
    }));
    const raw = weightsFor(opt.map(({ currency0, currency1, liquidity }) => ({ currency0, currency1, liquidity })), true);
    expect(raw[1] + raw[2]).toBeLessThan(1e-5);
    const w = weightsFor(opt, true);
    expect(w[1] + w[2]).toBeGreaterThan(0.4);
    expect(w[1]).toBeGreaterThan(w[0]);
    expect(w.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
  });

  // Review regression: the greedy split that preceded the max-flow one stranded an exclusive bucket
  // here — it divided the shared USDC before noticing the WBTC row could cover its own share from
  // WBTC alone, and the ETH row came up short. Two pools, no ETH-heavy tail to hide it.
  it("funds both rows when one pool has an exclusive bucket the other cannot use", () => {
    const twoPools = [POOLS[1], POOLS[3]]; // WBTC/USDC 0.05% + ETH/USDC 0.3%
    const { plan } = runOptimizeAndPlan({
      pools: twoPools,
      idle: {
        [ETH.toLowerCase()]: 26_900_000_000_000_000n, // ≈ $50
        [USDC.toLowerCase()]: 100_000_000n, // $100
        [WBTC.toLowerCase()]: 157_600n, // ≈ $100
      },
    });
    expect(plan.over).toEqual([]);
    expect(plan.legs.length).toBe(2);
  });
});
