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

export type LogClient = {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: unknown): Promise<unknown[]>;
};

export type RangeQuery = (fromBlock: bigint, toBlock: bigint) => Promise<unknown[]>;

export type ScanOptions = {
  from?: bigint;
  latest: bigint;
  chunk?: bigint;
  /** Spans in flight at once. Enough to keep a long history fast, few enough not to trip a per-second rate limit. */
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
    return { logs: await query(from, latest), truncated: false };
  }

  if (opts.tryFullRange) {
    try {
      return { logs: await query(from, latest), truncated: false };
    } catch {
      // Range-limited provider — fall through to chunking.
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
      return await query(lo, hi);
    } catch {
      try {
        return await query(lo, hi);
      } catch {
        return undefined;
      }
    }
  };

  const logs: unknown[] = [];
  for (let i = 0; i < ranges.length; i += concurrency) {
    const batch = await Promise.all(ranges.slice(i, i + concurrency).map(runSpan));
    for (const spanLogs of batch) {
      if (spanLogs === undefined) truncated = true;
      else logs.push(...spanLogs);
    }
  }
  return { logs, truncated };
}
