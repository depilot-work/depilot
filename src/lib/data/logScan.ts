// Shared `eth_getLogs` range scanner.
//
// Three call sites need the same thing — walk a block range that is wider than what a
// range-limited RPC will serve in one query — and until now each had its own copy. They drifted:
// managers.ts learned (the hard way, on Base) to run the spans concurrently and to survive a
// transient span failure, while operators.ts kept the original sequential loop that aborts the
// whole scan on the first error. One hiccup there blanks the operator list. This module is the
// hardened version, with the differences the callers actually need expressed as options.
//
// Ordering is part of the contract: callers fold logs chronologically (operators.ts keeps the last
// OperatorSet per address), so spans are emitted in block order even though they run concurrently.
//
// Every request this module issues goes through the shared `rpcBudget`, so three concurrent scans
// share one allowance rather than each getting its own. Before that, one "Load history" click issued
// 183 requests, 95 of them inside a single second, and 57 came back 429 — which this scanner then
// absorbed as skipped spans and a `truncated` flag, i.e. a silently incomplete render.

import { isRateLimited, rpcBudget } from "@/lib/data/rpcBudget";

export type LogClient = {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: unknown): Promise<unknown[]>;
};

export type RangeQuery = (fromBlock: bigint, toBlock: bigint) => Promise<unknown[]>;

export type ScanOptions = {
  from?: bigint;
  latest: bigint;
  chunk?: bigint;
  /**
   * How many spans of THIS scan are queued against the shared budget at once.
   *
   * A fairness knob, not a safety one — the rate limit lives in `rpcBudget`. (It used to be
   * described as "few enough not to trip a per-second rate limit", which is precisely the belief the
   * measurement disproved: at an 11 ms p50, six in flight is ~545 req/s.) Bounding it still matters
   * so a scan with hundreds of spans cannot starve a concurrent one behind it.
   */
  concurrency?: number;
  /** Hard cap on spans. Past it the scan stops and reports `truncated`. */
  maxChunks?: number;
  /**
   * Try one full-range query before chunking. Worth it where the query is topic-filtered and most
   * providers will serve it; not worth it on a wide unfiltered scan, where a range-limited RPC
   * rejects it every time and the failure surfaces as an /api/rpc 500 in the console.
   */
  tryFullRange?: boolean;
};

export type ScanResult = {
  logs: unknown[];
  /** Some of the range was not read — a span failed twice, or `maxChunks` was hit. */
  truncated: boolean;
};

const DEFAULT_CHUNK = 10_000n;
const DEFAULT_CONCURRENCY = 6;

export async function scanLogRange(query: RangeQuery, opts: ScanOptions): Promise<ScanResult> {
  const from = opts.from ?? 0n;
  const { latest } = opts;
  const chunk = opts.chunk ?? DEFAULT_CHUNK;
  const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY;

  // Small range (a freshly-deployed chain, or a short-lived position): one query covers it.
  if (latest <= from || latest - from <= chunk) {
    return { logs: await rpcBudget.run(() => query(from, latest)), truncated: false };
  }

  if (opts.tryFullRange) {
    try {
      return { logs: await rpcBudget.run(() => query(from, latest)), truncated: false };
    } catch (e) {
      // Range-limited provider — fall through to chunking. This is the request that earns a 413 on
      // Base and Arbitrum, so it is budgeted like any other and its rejection counts as push-back.
      if (isRateLimited(e)) rpcBudget.penalize();
    }
  }

  const ranges: Array<[bigint, bigint]> = [];
  for (let lo = from; lo <= latest; lo += chunk) {
    ranges.push([lo, lo + chunk - 1n > latest ? latest : lo + chunk - 1n]);
  }

  let truncated = false;
  if (opts.maxChunks !== undefined && ranges.length > opts.maxChunks) {
    ranges.length = opts.maxChunks;
    truncated = true;
  }

  // Retry once for a transient hiccup, then skip the span. Losing one span is a gap in the result;
  // throwing loses the whole scan, which is how an empty manager list happened on Base.
  const runSpan = async ([lo, hi]: [bigint, bigint]): Promise<unknown[] | undefined> => {
    try {
      return await rpcBudget.run(() => query(lo, hi));
    } catch (e) {
      // The retry used to fire with NO delay, straight back into the wall that had just rejected it —
      // and a 429 is a fast rejection, so being throttled made the loop re-fire sooner. Penalise
      // first, then wait, and hold the wait OUTSIDE both `run` calls: sleeping while holding a permit
      // would idle a slot of a budget whose whole job is to keep slots moving.
      if (isRateLimited(e)) rpcBudget.penalize();
      await sleep(RETRY_DELAY_MS + Math.random() * RETRY_JITTER_MS);
      try {
        return await rpcBudget.run(() => query(lo, hi));
      } catch (e2) {
        if (isRateLimited(e2)) rpcBudget.penalize();
        return undefined;
      }
    }
  };

  // `map` is index-keyed, so spans come back in block order however they complete — the ordering the
  // callers' folds depend on, now guaranteed by construction rather than by serialised batches.
  const spans = await rpcBudget.map(ranges, runSpan, concurrency);

  const logs: unknown[] = [];
  for (const spanLogs of spans) {
    if (spanLogs === undefined) truncated = true;
    else logs.push(...spanLogs);
  }
  return { logs, truncated };
}

const RETRY_DELAY_MS = 250;
const RETRY_JITTER_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
