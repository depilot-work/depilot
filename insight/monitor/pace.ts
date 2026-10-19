import type { MonitorClient } from "./collect.js";

/**
 * The monitor's RPC calls, spread out and counted (task_176).
 *
 * On 2026-10-18 the monitor's five-minute cycle landed in the same second as the site's `/api/health`
 * probe after a deploy restarted both, and the QuickNode key the two share answered 429 for 35 minutes:
 * the cycle was a one-second burst of ~75 calls, eight at a time. Nothing here was wrong per call; the
 * burst was. So every HTTP request this process makes goes through one gate per chain that holds at
 * most `concurrency` requests in flight and starts no two closer than `1000 / rps` ms apart. A cycle now takes
 * seconds instead of under one, which a five-minute loop does not notice and the shared key does.
 *
 * In-house rather than `p-limit`/`bottleneck`: it is twenty lines, the bundle is built with esbuild from
 * a package with four runtime dependencies, and what it has to do — one gate, two limits, no queues
 * between processes — does not need either library's surface.
 *
 * It also counts, because the incident was read from indirect evidence: the monitor's log said how long
 * a cycle took and nothing about how many calls it made or how many were refused. `calls` and `failed`
 * are logical calls (`counted`); `http` and `throttled` are real requests, retries included
 * (`pacedFetch`).
 */

export type PaceOptions = { concurrency: number; rps: number };

export type RpcCounter = { calls: number; failed: number; http: number; throttled: number };

export const newCounter = (): RpcCounter => ({ calls: 0, failed: 0, http: 0, throttled: 0 });

/** `42161 75 calls · 78 http · 3×429 · 0 failed` — the per-chain tail of the cycle line. */
export function formatCounter(chainId: number, c: RpcCounter): string {
  return `${chainId} ${c.calls} calls · ${c.http} http · ${c.throttled}×429 · ${c.failed} failed`;
}

export function gate(opts: PaceOptions, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const concurrency = Math.max(1, Math.floor(opts.concurrency));
  const spacing = opts.rps > 0 ? 1000 / opts.rps : 0;
  let active = 0;
  let nextStart = 0;
  const waiting: (() => void)[] = [];

  async function acquire() {
    if (active >= concurrency) await new Promise<void>((r) => waiting.push(r));
    else active++;
    // Reserve a start slot before sleeping, so callers that arrive together are spaced, not stacked.
    const now = Date.now();
    const at = Math.max(now, nextStart);
    nextStart = at + spacing;
    if (at > now) await sleep(at - now);
  }

  function release() {
    const next = waiting.shift();
    // The slot passes straight to the next waiter; `active` only drops when nobody is queued.
    if (next) next();
    else active--;
  }

  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/**
 * A `fetch` for viem's http transport that goes through the gate and counts what it sends.
 *
 * The gate sits here, under viem, rather than around the client: viem retries some failures itself, and
 * a gate around the client would let those retries go out inside an already-taken slot with no spacing —
 * the exact burst this is meant to stop. Down here every real HTTP request, retries included, waits its
 * turn.
 *
 * A 429 is retried HERE, because viem does not retry the 429s providers actually send. Its retry looks at
 * the JSON-RPC code first and the HTTP status only when there is none, and a rate-limited provider answers
 * HTTP 429 *with* a JSON-RPC body: `{"error":{"code":-32011,"message":"request limit reached"}}` from the
 * public Base RPC (measured 2026-10-19), QuickNode's -32007 alike. Neither code is on viem's list, so the
 * call failed on the first refusal. Each retry gives the slot back, sleeps at least one provider RPS
 * window (`Retry-After` when sent, capped), and queues through the gate again.
 */
export function pacedFetch(
  run: ReturnType<typeof gate>,
  counter: RpcCounter,
  fetchImpl: typeof fetch = fetch,
  opts: { retries?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): typeof fetch {
  const { retries = 2, baseDelayMs = 1000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = opts;
  return async (input, init) => {
    for (let attempt = 0; ; attempt++) {
      const res = await run(async () => {
        counter.http++;
        return fetchImpl(input, init);
      });
      if (res.status !== 429) return res;
      counter.throttled++;
      if (attempt >= retries || init?.signal?.aborted) return res;
      await res.body?.cancel().catch(() => undefined);
      const asked = Number(res.headers.get("retry-after"));
      const backoff = baseDelayMs * 2 ** attempt;
      await sleep(Math.min(5000, Math.max(backoff, Number.isFinite(asked) && asked > 0 ? asked * 1000 : 0)));
    }
  };
}

/** The same client, every logical call counted (and its failure, after viem's retries gave up). */
export function counted(client: MonitorClient, counter: RpcCounter): MonitorClient {
  const wrap =
    <A extends unknown[], R>(f: (...a: A) => Promise<R>) =>
    async (...a: A) => {
      counter.calls++;
      try {
        return await f(...a);
      } catch (e) {
        counter.failed++;
        throw e;
      }
    };
  return {
    getBlockNumber: wrap(() => client.getBlockNumber()),
    getBlock: wrap(() => client.getBlock()),
    getLogs: wrap((args: unknown) => client.getLogs(args)),
    readContract: wrap((args: unknown) => client.readContract(args)),
  };
}

/**
 * Delay before the next cycle, in ms.
 *
 * The first cycle waits a random 0..`startJitterSec`: a deploy recreates this container, the site and
 * lp-insight in the same second, and without a random start the cycle keeps whatever phase that second
 * gives it against the synthetic's probe — for as long as the process lives. Every later cycle waits the
 * interval minus what the cycle took, times a random factor in [1 − jitter, 1 + jitter], so even an
 * unlucky phase drifts off within a few cycles instead of repeating every five minutes.
 */
export function firstDelayMs(startJitterSec: number, random: () => number = Math.random): number {
  return Math.floor(Math.max(0, startJitterSec) * 1000 * random());
}

export function nextDelayMs(intervalSec: number, elapsedMs: number, jitter: number, random: () => number = Math.random): number {
  const j = Math.min(Math.max(jitter, 0), 0.5);
  const target = intervalSec * 1000 * (1 + j * (2 * random() - 1));
  return Math.max(10_000, Math.round(target - elapsedMs));
}
