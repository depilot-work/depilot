import type { Address } from "viem";

// Splitting the manager's idle across the rows of one allocate batch.
//
// `buildVolatileAllocRow` is a single-pool model: it compares the row's target half against the idle
// it is given, and pre-swaps the surplus side into the short one when they don't balance. That is
// correct for one row and wrong for a batch — pools share token buckets, so N rows each handed the
// FULL idle each conclude they can fund their own half, and the batch draws N times the balance.
// (Volatile Optimize hit this on every multi-pool manager: `fillSingleSided` hands a leftover token
// to a pool expecting the row to fund it single-sided, the row sees enough of the partner token in
// the global idle, takes the no-swap branch, and draws a bucket another row already spent. The page
// then blocked on its own plan: "Planned amounts exceed idle for …".)
//
// So every row gets a DISJOINT slice up front. Two properties make the slices usable, not merely
// disjoint:
//
//   * A slice must be worth what the row deploys. A row funded with less than its own USD figure
//     cannot reach usd/2 per side: its pre-swap is capped by what the surplus side actually holds, it
//     mints under `minLiquidity`, and the transaction reverts — trading a blocked button for a failed
//     tx. So tokens are handed out in USD and capped at each row's REMAINING need.
//   * Scarce tokens go first. Allocating the abundant token pro-rata first leaves the scarce one
//     unable to top the row up to its figure; draining the scarcest bucket first lets the abundant
//     one fill whatever is left, which lands every slice exactly on the row's USD when the batch is
//     fundable at all. (Optimize relies on this: its `fillSingleSided` phase deliberately hands a pool
//     more USD than the scarce side can cover, expecting the row's pre-swap to bridge the gap.)
//
// Given that, in each branch of the row builder `used ≤ slice`, so `Σ used ≤ idle` by construction.

/** One row the batch will render: its state key and the pool pair it draws from. */
export type BudgetRow = { rowId: string; c0: Address; c1: Address };

/** A row's disjoint share of idle, in the row builder's `idle0`/`idle1` shape. */
export type RowIdleBudget = { idle0: bigint; idle1: bigint };

/** What the split needs to reason about a token in USD. `price` absent ⇒ value unknown. */
export type BudgetToken = { decimals: number; price?: number };

const EPS = 1e-12;

function usdOf(amounts: Record<string, string>, rowId: string): number {
  const usd = Number(amounts[rowId]);
  return Number.isFinite(usd) && usd > 0 ? usd : 0;
}

/**
 * Divide each token's idle among the rows that draw it, so that each filled row's slice is worth what
 * that row deploys.
 *
 * Rows with no amount yet are not starved: they all receive the untouched **residual** (idle minus
 * what the filled rows claim), so MAX on an empty row offers what is genuinely still available rather
 * than a share of a balance another row has already spent. Two empty rows both seeing the residual is
 * intentional — whichever the user fills first re-runs the split for the other.
 *
 * When the batch asks for more than the manager holds, slices simply come up short and the rows book
 * their real need, which is what the overspend guard is for. Pure in `amounts` (user/Optimize input),
 * never in the rows derived from it, so a row's sizing can't feed back into the budget it is sized
 * against.
 */
export function splitIdleAcrossRows(args: {
  rows: readonly BudgetRow[];
  amounts: Record<string, string>; // rowId -> USD string
  idle: Record<string, bigint>; // lowercased token address -> idle balance
  tokens: Record<string, BudgetToken>; // lowercased token address -> decimals + USD price
}): Record<string, RowIdleBudget> {
  const { rows, amounts, idle, tokens } = args;

  const meta = (t: string): BudgetToken => tokens[t] ?? { decimals: 18 };
  const idleUsdOf = (t: string): number => {
    const { decimals, price } = meta(t);
    if (!price || price <= 0) return 0;
    return (Number(idle[t] ?? 0n) / 10 ** decimals) * price;
  };

  const filled = rows.filter((r) => usdOf(amounts, r.rowId) > 0);
  const remaining: Record<string, number> = {};
  filled.forEach((r) => (remaining[r.rowId] = usdOf(amounts, r.rowId)));

  const touching = (t: string) => filled.filter((r) => r.c0.toLowerCase() === t || r.c1.toLowerCase() === t);

  // Every token any filled row draws, scarcest first: least idle value per dollar of demand.
  const drawn = [...new Set(filled.flatMap((r) => [r.c0.toLowerCase(), r.c1.toLowerCase()]))];
  const scarcity = (t: string) => {
    const demand = touching(t).reduce((s, r) => s + remaining[r.rowId], 0);
    return demand > 0 ? idleUsdOf(t) / demand : Infinity;
  };
  const order = drawn.map((t) => ({ t, s: scarcity(t) })).sort((a, b) => a.s - b.s);

  // Hand each token out in USD, proportional to what its rows still need and never more than that.
  const sliceUsd: Record<string, Record<string, number>> = {};
  filled.forEach((r) => (sliceUsd[r.rowId] = {}));
  for (const { t } of order) {
    const rowsT = touching(t).filter((r) => remaining[r.rowId] > EPS);
    const totalRemaining = rowsT.reduce((s, r) => s + remaining[r.rowId], 0);
    if (totalRemaining <= EPS) continue;
    // scale ≤ 1 ⇒ nobody is handed more than it still needs, so one pass is enough.
    const scale = Math.min(1, idleUsdOf(t) / totalRemaining);
    if (!(scale > 0)) continue;
    for (const r of rowsT) {
      const give = remaining[r.rowId] * scale;
      sliceUsd[r.rowId][t] = give;
      remaining[r.rowId] -= give;
    }
  }

  // USD slices back to base units. Proportional in bigint against the token's own idle rather than
  // re-derived from the price, so rounding can only ever hand out less than there is.
  const out: Record<string, RowIdleBudget> = {};
  const claimed: Record<string, bigint> = {};
  const unitsFor = (t: string, rowId: string): bigint => {
    const usd = sliceUsd[rowId]?.[t] ?? 0;
    if (usd <= 0) return 0n;
    const total = idleUsdOf(t);
    const balance = idle[t] ?? 0n;
    if (total <= 0 || balance <= 0n) return 0n;
    if (usd >= total) return balance;
    // Scale through integers: `usdToUnits` on a ratio would reintroduce a float division of bigints.
    const num = BigInt(Math.floor((usd / total) * 1e12));
    return (balance * num) / 1_000_000_000_000n;
  };
  for (const r of filled) {
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    const b: RowIdleBudget = { idle0: unitsFor(a0, r.rowId), idle1: unitsFor(a1, r.rowId) };
    out[r.rowId] = b;
    claimed[a0] = (claimed[a0] ?? 0n) + b.idle0;
    claimed[a1] = (claimed[a1] ?? 0n) + b.idle1;
  }

  const residual = (t: string): bigint => {
    const left = (idle[t] ?? 0n) - (claimed[t] ?? 0n);
    return left > 0n ? left : 0n;
  };
  for (const r of rows) {
    if (out[r.rowId]) continue;
    out[r.rowId] = { idle0: residual(r.c0.toLowerCase()), idle1: residual(r.c1.toLowerCase()) };
  }

  return out;
}
