import type { Address } from "viem";
import type { RowIdleBudget } from "./idleBudget";
import { autoSwapFrom, stableDraw, type StableRowSizing } from "./allocateRow";

// Splitting the manager's idle across the rows of one Stable allocate batch (audit 2026-09 U7).
//
// Every AllocRow used to be handed the manager's WHOLE idle. Pools share token buckets, so each row
// decided its own pre-swap as if it were alone: USDC 60 / USDT 60 with $60 on USDC/USDT and $60 on
// USDT/DAI had the first row LP 29 USDT and the second swap 30 USDT into DAI on top of its own 29 —
// 88 USDT planned against 60, the batch blocked on "Planned amounts exceed idle" although funding the
// first row from USDC alone makes the whole batch fit.
//
// Volatile solves this with a max-flow over dollars (`splitIdleAcrossRows`), and the audit proposed
// reusing it at price 1. That model does not fit a Stable row. `buildAllocLeg` either deposits both
// sides from idle, or swaps ONE side's WHOLE need out of the other — it has no deficit-sized swap (the
// audit's M3). A flow slice that mixes the two tokens (say 40 USDC + 20 USDT for a $60 row) satisfies
// neither branch, so the row falls back to "no swap", draws 29 USDT out of a 20 USDT slice, and the
// batch blocks again — including on single-row cases that work today. And for a lone row with
// balanced idle the flow happily hands it one token only, turning a plain deposit into a pre-swap
// (fees, and a leg without a minLiquidity floor). So a Stable row's slice has to be one of three
// shapes, and the split chooses among them:
//
//   native  — both sides' whole need (need0, need1): the row deposits without a swap;
//   from 0  — currency0 only, enough for its LP share plus the swap: the row swaps 0 → 1;
//   from 1  — the mirror.
//
// It changes nothing that works today: when the rows' own decisions against the whole idle already
// fit, every row keeps the whole idle. Only a batch that would block is re-planned, picking the
// combination of shapes that fits with the fewest dollars swapped. When none fits, the rows again get
// the whole idle and the overspend guard refuses the batch, as before.

/** One row of the batch. `sizing` is absent for a row that will not emit a leg (no amount, out of range). */
export type StableBudgetRow = { rowId: string; c0: Address; c1: Address; sizing?: StableRowSizing };

type Shape = { used0: bigint; used1: bigint; slice0: bigint; slice1: bigint; swapUsd: number };

// Past this many filled rows the 3^N search is not worth it on every keystroke; the batch then keeps
// the old behaviour. A Stable manager configures a handful of pools, far below it.
const MAX_SEARCH_ROWS = 9;

function shapesOf(s: StableRowSizing): Shape[] {
  // Native reserves the whole need rather than the 97% it LPs: `autoSwapFrom` compares the slice with
  // the whole need, so a slice of the LP amount alone would read as "short" and trigger a swap.
  const out: Shape[] = [{ used0: s.need0, used1: s.need1, slice0: s.need0, slice1: s.need1, swapUsd: 0 }];
  if (s.swap0for1 > 0n) {
    const d = stableDraw(s, { zeroForOne: true, swapAmountIn: s.swap0for1 });
    out.push({ ...d, slice0: d.used0, slice1: 0n, swapUsd: Number(s.swap0for1) / 10 ** s.dec0 });
  }
  if (s.swap1for0 > 0n) {
    const d = stableDraw(s, { zeroForOne: false, swapAmountIn: s.swap1for0 });
    out.push({ ...d, slice0: 0n, slice1: d.used1, swapUsd: Number(s.swap1for0) / 10 ** s.dec1 });
  }
  return out;
}

export function splitStableIdle(args: {
  rows: readonly StableBudgetRow[];
  idle: Record<string, bigint>; // lowercased token address -> idle balance
}): Record<string, RowIdleBudget> {
  const { rows, idle } = args;
  const idleOf = (t: string) => idle[t] ?? 0n;
  const filled = rows.filter((r): r is StableBudgetRow & { sizing: StableRowSizing } => !!r.sizing);
  const pair = (r: StableBudgetRow) => [r.c0.toLowerCase(), r.c1.toLowerCase()] as const;

  const budgetsFrom = (
    used: Map<string, [bigint, bigint]>,
    sliceOf: (r: StableBudgetRow, a0: string, a1: string) => [bigint, bigint],
  ): Record<string, RowIdleBudget> => {
    const claimed: Record<string, bigint> = {};
    for (const r of filled) {
      const [a0, a1] = pair(r);
      const [u0, u1] = used.get(r.rowId)!;
      claimed[a0] = (claimed[a0] ?? 0n) + u0;
      claimed[a1] = (claimed[a1] ?? 0n) + u1;
    }
    const residual = (t: string) => {
      const left = idleOf(t) - (claimed[t] ?? 0n);
      return left > 0n ? left : 0n;
    };
    const out: Record<string, RowIdleBudget> = {};
    for (const r of rows) {
      const [a0, a1] = pair(r);
      const own = used.get(r.rowId) ?? [0n, 0n];
      // A row without an amount sizes against what the others left, so MAX on it offers what is
      // genuinely still there; a filled row's MAX is its own draw plus that same remainder.
      const [s0, s1] = r.sizing ? sliceOf(r, a0, a1) : [residual(a0), residual(a1)];
      out[r.rowId] = { idle0: s0, idle1: s1, max0: own[0] + residual(a0), max1: own[1] + residual(a1) };
    }
    return out;
  };

  // 1. The rows' own decisions against the whole idle — exactly what each row did before this split.
  const natural = new Map<string, [bigint, bigint]>();
  const total: Record<string, bigint> = {};
  for (const r of filled) {
    const [a0, a1] = pair(r);
    const from = autoSwapFrom(r.sizing, idleOf(a0), idleOf(a1));
    const swap =
      from === 0
        ? { zeroForOne: true, swapAmountIn: r.sizing.swap0for1 }
        : from === 1
          ? { zeroForOne: false, swapAmountIn: r.sizing.swap1for0 }
          : undefined;
    const d = stableDraw(r.sizing, swap);
    natural.set(r.rowId, [d.used0, d.used1]);
    total[a0] = (total[a0] ?? 0n) + d.used0;
    total[a1] = (total[a1] ?? 0n) + d.used1;
  }
  const wholeIdle = (_r: StableBudgetRow, a0: string, a1: string): [bigint, bigint] => [idleOf(a0), idleOf(a1)];
  const fits = Object.entries(total).every(([t, v]) => v <= idleOf(t));
  if (fits || filled.length > MAX_SEARCH_ROWS) return budgetsFrom(natural, wholeIdle);

  // 2. It would block: search the shapes for a combination that fits, fewest dollars swapped first.
  const shapes = filled.map((r) => shapesOf(r.sizing));
  const left: Record<string, bigint> = {};
  for (const r of filled) for (const t of pair(r)) left[t] = idleOf(t);
  const pick: number[] = new Array<number>(filled.length).fill(0);
  let best: number[] | undefined;
  let bestCost = Infinity;
  const search = (j: number, cost: number) => {
    if (cost >= bestCost) return;
    if (j === filled.length) {
      best = [...pick];
      bestCost = cost;
      return;
    }
    const [a0, a1] = pair(filled[j]);
    shapes[j].forEach((sh, k) => {
      // A pool of two identical currencies cannot exist, so a0 !== a1 and the two checks are separate.
      if (sh.used0 > left[a0] || sh.used1 > left[a1]) return;
      left[a0] -= sh.used0;
      left[a1] -= sh.used1;
      pick[j] = k;
      search(j + 1, cost + sh.swapUsd);
      left[a0] += sh.used0;
      left[a1] += sh.used1;
    });
  };
  search(0, 0);
  if (!best) return budgetsFrom(natural, wholeIdle);

  const chosen = new Map<string, Shape>();
  filled.forEach((r, j) => chosen.set(r.rowId, shapes[j][best![j]]));
  const used = new Map<string, [bigint, bigint]>();
  chosen.forEach((sh, id) => used.set(id, [sh.used0, sh.used1]));
  return budgetsFrom(used, (r) => {
    const sh = chosen.get(r.rowId)!;
    return [sh.slice0, sh.slice1];
  });
}
