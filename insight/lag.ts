// The index-lag verdict `/healthz` prints per chain, as a pure function so it can be tested without
// a server, a database or an RPC.
//
// `stale` has three values on purpose: true (behind budget), false (within budget), null (cannot be
// measured). Until task_109 a chain whose RPC client was missing came out as `head_block: null,
// lag_blocks: null, stale: false` — `Number(undefined)` is NaN, `Math.max(0, NaN)` is NaN, and
// `NaN > budget` is false, so "unknown" read as "healthy". The watchdog would have called an
// unmeasurable chain fine.

export type LagVerdict = {
  head_block: number | null;
  lag_blocks: number | null;
  budget_blocks: number | null;
  stale: boolean | null;
};

/** A block number read from a client, or `undefined` when there was no client or no answer. */
export function headBlock(n: bigint | number | undefined): number | undefined {
  if (n === undefined || n === null) return undefined;
  const v = Number(n);
  return Number.isFinite(v) ? v : undefined;
}

export function lagVerdict(cursor: number | undefined, head: number | undefined, budget: number | undefined): LagVerdict {
  // Clamped at zero, because the index legitimately runs AHEAD of this number: the sink is handed a
  // block by Substreams before our own RPC will admit to having it, so `head - cursor` comes out at
  // -1 or -2 several times a minute. A negative "how far behind" is not information anyone downstream
  // wants to parse — it says the head source is the one lagging — and it breaks any consumer that
  // reserves a sentinel for "no value". Both raw numbers stay in the row, so the inversion is still
  // visible to anyone who cares.
  const raw = cursor !== undefined && head !== undefined ? head - cursor : undefined;
  // But only a little ahead. A head further below the index than the whole budget is not the index
  // being early — it is the head source being wrong (a node resyncing from genesis answered 0 on
  // 2026-11-11, task_246). Then the lag cannot be measured: null, like a missing client. head_block
  // keeps the number so the cause is visible.
  if (raw !== undefined && budget !== undefined && raw < -budget) {
    return { head_block: head ?? null, lag_blocks: null, budget_blocks: budget, stale: null };
  }
  const lag = raw === undefined ? undefined : Math.max(0, raw);
  return {
    head_block: head ?? null,
    lag_blocks: lag ?? null,
    budget_blocks: budget ?? null,
    stale: lag === undefined || budget === undefined ? null : lag > budget,
  };
}
