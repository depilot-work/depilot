import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { PoolKey } from "@/lib/types";
import { buildAllocLeg, stableRowSizing } from "./allocateRow";
import { splitStableIdle, type StableBudgetRow } from "./stableIdleBudget";
import type { RowIdleBudget } from "./idleBudget";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const USDT = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" as Address;
const DAI = "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1" as Address;
const DEC: Record<string, number> = { [USDC]: 6, [USDT]: 6, [DAI]: 18 };
const Q96 = 1n << 96n;

const units = (t: Address, n: number) => BigInt(n) * 10n ** BigInt(DEC[t]);

type Pool = { id: string; c0: Address; c1: Address };
// The critic's shape from the audit: two pools sharing USDT.
const A: Pool = { id: "A", c0: USDC, c1: USDT };
const B: Pool = { id: "B", c0: USDT, c1: DAI };

// No range known → the row splits half/half, which keeps the arithmetic readable.
const rowOf = (p: Pool, usd: number): StableBudgetRow => ({
  rowId: p.id,
  c0: p.c0,
  c1: p.c1,
  sizing: usd > 0 ? stableRowSizing({ usd, share0: 0.5, dec0: DEC[p.c0], dec1: DEC[p.c1] }) : undefined,
});

// Build every row the way AllocRow does, from the idle it is handed, and total what the batch draws —
// the same sum the page's overspend guard checks.
function batch(pools: [Pool, number][], idle: Record<string, bigint>, budgets?: Record<string, RowIdleBudget>) {
  const drawn: Record<string, bigint> = {};
  const legs = pools.map(([p, usd]) => {
    const key: PoolKey = { currency0: p.c0, currency1: p.c1, fee: 100, tickSpacing: 1, hooks: ZERO };
    const r = buildAllocLeg({
      key,
      sqrtPriceX96: Q96,
      usd,
      dec0: DEC[p.c0],
      dec1: DEC[p.c1],
      sym0: "",
      sym1: "",
      idle0: budgets ? budgets[p.id].idle0 : (idle[p.c0] ?? 0n),
      idle1: budgets ? budgets[p.id].idle1 : (idle[p.c1] ?? 0n),
    })!;
    drawn[p.c0] = (drawn[p.c0] ?? 0n) + r.used0;
    drawn[p.c1] = (drawn[p.c1] ?? 0n) + r.used1;
    return r;
  });
  const fits = Object.entries(drawn).every(([t, v]) => v <= (idle[t] ?? 0n));
  return { legs, drawn, fits };
}

describe("splitStableIdle", () => {
  it("funds two pools sharing a token that the whole idle blocked (audit U7)", () => {
    const idle = { [USDC]: units(USDC, 60), [USDT]: units(USDT, 60), [DAI]: 0n };
    const pools: [Pool, number][] = [
      [A, 60],
      [B, 60],
    ];
    // Before: each row sees all 60 USDT — A deposits 29.1 of it, B swaps 30 into DAI on top of its own
    // 29.1, and the batch asks for ~88 USDT.
    const before = batch(pools, idle);
    expect(before.fits).toBe(false);
    expect(before.drawn[USDT]).toBeGreaterThan(idle[USDT]);

    const budgets = splitStableIdle({ rows: pools.map(([p, u]) => rowOf(p, u)), idle });
    const after = batch(pools, idle, budgets);
    expect(after.fits).toBe(true);
    // A is paid from USDC alone (swapping into USDT), B from USDT alone (swapping into DAI).
    expect(after.legs[0].leg.zeroForOne).toBe(true);
    expect(after.legs[0].used1).toBe(0n);
    expect(after.legs[1].leg.zeroForOne).toBe(true);
    expect(after.legs[1].used1).toBe(0n);
  });

  it("leaves a batch that already fits exactly as the rows planned it", () => {
    const idle = { [USDC]: units(USDC, 100), [USDT]: units(USDT, 100) };
    const b = splitStableIdle({ rows: [rowOf(A, 60)], idle });
    // The whole idle, so the row deposits both sides without a pre-swap (no fee, and a swap leg
    // would also drop its minLiquidity floor).
    expect(b.A.idle0).toBe(idle[USDC]);
    expect(b.A.idle1).toBe(idle[USDT]);
    const r = batch([[A, 60]], idle, b);
    expect(r.legs[0].leg.swapAmountIn).toBe(0n);
  });

  it("keeps a lone row's own swap on lopsided idle instead of handing it a mixed slice", () => {
    // 20 USDT + 100 USDC for $60 on USDT/USDC: the row swaps USDC into USDT today. A dollar-flow slice
    // of 20 USDT + 40 USDC would satisfy neither branch of the row and block this batch.
    const P: Pool = { id: "P", c0: USDT, c1: USDC };
    const idle = { [USDT]: units(USDT, 20), [USDC]: units(USDC, 100) };
    const b = splitStableIdle({ rows: [rowOf(P, 60)], idle });
    const r = batch([[P, 60]], idle, b);
    expect(r.fits).toBe(true);
    expect(r.legs[0].leg.zeroForOne).toBe(false); // USDC (currency1) → USDT
  });

  it("prefers the arrangement that swaps the fewest dollars", () => {
    // A $40 on USDC/USDT and B $40 on USDT/DAI with 60 USDC, 30 USDT, 20 DAI. The rows alone overdraw
    // USDT (each deposits ~19.4 of it), so search: B can stay native on
    // 20 USDT + 20 DAI while A swaps its USDT half out of USDC — one $20 swap, not two.
    const idle = { [USDC]: units(USDC, 60), [USDT]: units(USDT, 30), [DAI]: units(DAI, 20) };
    const pools: [Pool, number][] = [
      [A, 40],
      [B, 40],
    ];
    expect(batch(pools, idle).fits).toBe(false);
    const b = splitStableIdle({ rows: pools.map(([p, u]) => rowOf(p, u)), idle });
    const r = batch(pools, idle, b);
    expect(r.fits).toBe(true);
    expect(r.legs[0].swapUsd).toBe(20);
    expect(r.legs[1].swapUsd).toBe(0);
  });

  it("falls back to the whole idle when nothing fits, so the overspend guard still refuses", () => {
    const idle = { [USDC]: units(USDC, 10), [USDT]: units(USDT, 10), [DAI]: 0n };
    const pools: [Pool, number][] = [
      [A, 60],
      [B, 60],
    ];
    const b = splitStableIdle({ rows: pools.map(([p, u]) => rowOf(p, u)), idle });
    expect(b.A.idle0).toBe(idle[USDC]);
    expect(b.B.idle0).toBe(idle[USDT]);
    expect(batch(pools, idle, b).fits).toBe(false);
  });

  it("offers a row without an amount the remainder, and MAX the row's own draw plus it", () => {
    const idle = { [USDC]: units(USDC, 60), [USDT]: units(USDT, 60), [DAI]: 0n };
    const b = splitStableIdle({ rows: [rowOf(A, 60), rowOf(B, 0)], idle });
    // A fits alone on the whole idle (29.1 + 29.1), so B sees what A leaves.
    const draw = stableRowSizing({ usd: 60, share0: 0.5, dec0: 6, dec1: 6 }).lp1;
    expect(b.B.idle0).toBe(idle[USDT] - draw);
    expect(b.B.idle1).toBe(0n);
    expect(b.A.max0).toBe(idle[USDC]);
    expect(b.A.max1).toBe(idle[USDT]);
  });
});
