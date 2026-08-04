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
// So every row gets a DISJOINT slice up front, and the slice has to be WORTH what the row deploys: a
// row funded below its own USD figure cannot reach usd/2 per side, its pre-swap is capped by what the
// surplus side holds, it mints under `minLiquidity`, and the transaction reverts — trading a blocked
// button for a failed tx.
//
// Which token pays for which row is then a flow problem, not an ordering heuristic. Every greedy rule
// strands a bucket on some shape: draining the scarcest bucket first, for instance, splits a shared
// stablecoin between two rows and only afterwards discovers that one of them had an exclusive bucket
// that could have covered its own share — leaving the other short while the exclusive one sits idle.
// So this runs an actual max-flow (tokens → rows, integer micro-dollars), which funds every row that
// CAN be funded and, when the batch asks for more than the manager holds, maximises what is funded and
// leaves the rest visibly short for the overspend guard to refuse.

/** One row the batch will render: its state key and the pool pair it draws from. */
export type BudgetRow = { rowId: string; c0: Address; c1: Address };

/**
 * A row's disjoint share of idle in the row builder's `idle0`/`idle1` shape, plus the ceiling the MAX
 * button offers: the slice PLUS whatever no row has claimed. Sizing must use the slice (it is what the
 * batch can actually fund); a MAX ceiling of the slice alone would be the amount already typed.
 */
export type RowIdleBudget = { idle0: bigint; idle1: bigint; max0: bigint; max1: bigint };

/** What the split needs to reason about a token in USD. `price` absent ⇒ value unknown. */
export type BudgetToken = { decimals: number; price?: number };

// Micro-dollars. The flow has to be integral to terminate, and a millionth of a dollar is finer than
// any token's base unit is worth at the scales a manager holds.
const USD_SCALE = 1e6;

function usdOf(amounts: Record<string, string>, rowId: string): number {
  const usd = Number(amounts[rowId]);
  return Number.isFinite(usd) && usd > 0 ? usd : 0;
}

/**
 * Max-flow from token supplies to row demands over the edges "this row draws this token".
 *
 * Textbook Edmonds–Karp on a graph of at most (#tokens + #rows + 2) nodes — a handful either way, so
 * the dense matrix and the BFS are both trivially small. Returns the flow per (row, token) edge, which
 * is the row's slice of that token in micro-dollars.
 */
function maxFlow(
  rows: readonly BudgetRow[],
  tokenIds: readonly string[],
  supply: readonly number[], // per token
  demand: readonly number[], // per row
): number[][] {
  const T = tokenIds.length;
  const R = rows.length;
  const S = T + R; // source
  const K = T + R + 1; // sink
  const N = T + R + 2;

  // cap[from][to]; token i is node i, row j is node T + j.
  const cap: number[][] = Array.from({ length: N }, () => new Array<number>(N).fill(0));
  const total = supply.reduce((s, v) => s + v, 0);
  tokenIds.forEach((_, i) => (cap[S][i] = supply[i]));
  rows.forEach((r, j) => {
    cap[T + j][K] = demand[j];
    for (const t of [r.c0.toLowerCase(), r.c1.toLowerCase()]) {
      const i = tokenIds.indexOf(t);
      if (i >= 0) cap[i][T + j] = total; // unbounded in practice: the ends are what bind
    }
  });

  for (;;) {
    // BFS for a shortest augmenting path.
    const prev = new Array<number>(N).fill(-1);
    prev[S] = S;
    const queue = [S];
    for (let head = 0; head < queue.length && prev[K] < 0; head++) {
      const u = queue[head];
      for (let v = 0; v < N; v++) {
        if (prev[v] < 0 && cap[u][v] > 0) {
          prev[v] = u;
          queue.push(v);
        }
      }
    }
    if (prev[K] < 0) break;

    let bottleneck = Infinity;
    for (let v = K; v !== S; v = prev[v]) bottleneck = Math.min(bottleneck, cap[prev[v]][v]);
    for (let v = K; v !== S; v = prev[v]) {
      cap[prev[v]][v] -= bottleneck;
      cap[v][prev[v]] += bottleneck;
    }
  }

  // Flow on a token→row edge is the reverse residual that accumulated on it.
  return rows.map((_, j) => tokenIds.map((_, i) => cap[T + j][i]));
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
 * their real need, which is what the overspend guard is for. Callers must pass only rows that will
 * actually produce a leg: an amount left behind on a row the page no longer renders (out of range, or
 * a pool whose price hasn't loaded) would otherwise reserve idle nothing is going to spend.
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
  const tokenIds = [...new Set(filled.flatMap((r) => [r.c0.toLowerCase(), r.c1.toLowerCase()]))];

  const flow = filled.length
    ? maxFlow(
        filled,
        tokenIds,
        tokenIds.map((t) => Math.floor(idleUsdOf(t) * USD_SCALE)),
        filled.map((r) => Math.round(usdOf(amounts, r.rowId) * USD_SCALE)),
      )
    : [];

  // Micro-dollar flows back to base units. Proportional in bigint against the token's own idle rather
  // than re-derived from the price, so rounding can only ever hand out less than there is.
  const claimed: Record<string, bigint> = {};
  const unitsFor = (t: string, microUsd: number): bigint => {
    if (microUsd <= 0) return 0n;
    const total = idleUsdOf(t) * USD_SCALE;
    const balance = idle[t] ?? 0n;
    if (total <= 0 || balance <= 0n) return 0n;
    if (microUsd >= total) return balance;
    const num = BigInt(Math.floor((microUsd / total) * 1e12));
    return (balance * num) / 1_000_000_000_000n;
  };

  const slices = new Map<string, { idle0: bigint; idle1: bigint }>();
  filled.forEach((r, j) => {
    const at = (t: string) => unitsFor(t, flow[j][tokenIds.indexOf(t)] ?? 0);
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    const s = { idle0: at(a0), idle1: at(a1) };
    slices.set(r.rowId, s);
    claimed[a0] = (claimed[a0] ?? 0n) + s.idle0;
    claimed[a1] = (claimed[a1] ?? 0n) + s.idle1;
  });

  const residual = (t: string): bigint => {
    const left = (idle[t] ?? 0n) - (claimed[t] ?? 0n);
    return left > 0n ? left : 0n;
  };

  const out: Record<string, RowIdleBudget> = {};
  for (const r of rows) {
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    // A row without a slice — no amount typed, or one typed a render before its leg was emitted —
    // sizes against the residual. It draws nothing while it has no amount, and the frame in which it
    // has an amount but no slice yet must not read as "you have nothing", or the batch flashes an
    // overspend that isn't there.
    const s = slices.get(r.rowId);
    out[r.rowId] = {
      idle0: s?.idle0 ?? residual(a0),
      idle1: s?.idle1 ?? residual(a1),
      max0: (s?.idle0 ?? 0n) + residual(a0),
      max1: (s?.idle1 ?? 0n) + residual(a1),
    };
  }
  return out;
}
