// A shared rate budget for the log scans — a token bucket (requests/second) plus an in-flight cap.
//
// Why a rate cap and not a smaller concurrency cap: concurrency N at latency L issues N/L requests
// per second, and the measured p50 during the burst that motivated this was 11 ms. At that latency 18
// in flight is ~1600 req/s and even 3 in flight is ~270 req/s, against a provider ceiling of 50. A
// concurrency cap is not a rate cap. Worse, 429s are FAST rejections, so being throttled makes an
// unpaced loop re-fire sooner — that feedback loop is what turned a rate limit into a silently
// truncated scan (see tasks/task_047_log_scan_burst.md).
//
// Module scope on purpose: one budget governs every scan in the process, so three concurrent scans
// share one allowance instead of each getting its own. That means ONE INSTANCE PER BROWSER TAB and
// one per MCP process — N open tabs multiply the budget, and the backstop for that is the proxy-side
// limiter (task_046), not this file.
//
// Lives in src/lib/data/ rather than src/lib/server/ because it ships in the client bundle AND in the
// MCP esbuild bundle.

/** Requests per second. The knob to re-tune if 429s persist. */
const DEFAULT_RATE = 20;
/**
 * Tokens available instantly after an idle period. A short scan should still feel immediate, and
 * every existing unit test issues fewer calls than this.
 */
const DEFAULT_BURST = 8;
/**
 * Deliberately the same 6 the scanner already used, so the diff tells the truth: 6 was never the
 * problem — 6 *per scan* across three concurrent scans, with no rate cap at all, was.
 */
const DEFAULT_MAX_IN_FLIGHT = 6;

/** How long a penalty halves the rate for. */
const PENALTY_MS = 5_000;

export type RpcBudgetOptions = {
  /** Requests per second. `0` disables pacing and the in-flight cap entirely. */
  rate?: number;
  burst?: number;
  maxInFlight?: number;
};

export class RpcBudget {
  private readonly rate: number;
  private readonly burst: number;
  private readonly maxInFlight: number;

  private tokens: number;
  private lastRefill: number;
  private inFlight = 0;
  private penaltyUntil = 0;
  // A Set, and each waiter removes ITSELF before resolving. With a plain array a waiter already woken
  // by its token timer would still be sitting in the queue, and the next `release` would hand the
  // permit to that dead entry while a live waiter kept sleeping.
  private readonly waiters = new Set<() => void>();

  constructor(opts: RpcBudgetOptions = {}) {
    this.rate = opts.rate ?? DEFAULT_RATE;
    this.burst = opts.burst ?? DEFAULT_BURST;
    this.maxInFlight = opts.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
    this.tokens = this.burst;
    this.lastRefill = Date.now();
  }

  /** Whether pacing is on at all. `rate: 0` turns this into a pass-through. */
  private get enabled(): boolean {
    return this.rate > 0;
  }

  private currentRate(): number {
    return Date.now() < this.penaltyUntil ? this.rate / 2 : this.rate;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    if (elapsed <= 0) return;
    this.lastRefill = now;
    this.tokens = Math.min(this.burst, this.tokens + (elapsed / 1000) * this.currentRate());
  }

  /**
   * Run ONE leaf RPC call under the budget.
   *
   * Only ever wrap a leaf call — `budget.run(() => client.getLogs(...))` — never a function that
   * itself calls `run`. Nesting is the only way to deadlock a bounded budget, and by inspection no
   * such call site exists: `logScan` wraps its three issue points and nothing else, and the two
   * fan-outs in `positionHistory` go through `map`, whose callbacks must not call `run` either.
   *
   * There is NO acquire timeout, deliberately. Timing out would drop a span and set `truncated`,
   * which is exactly the silent-incompleteness bug this exists to fix. The hang backstop belongs in
   * the transport (the proxy's AbortSignal.timeout), not here.
   */
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (!this.enabled) return task();
    await this.acquire();
    try {
      return await task();
    } finally {
      // In `finally` so a rejection releases exactly like a resolution — the permit must not leak on
      // the failure path, which is the common path when a provider is throttling us.
      this.release();
    }
  }

  /**
   * Ordered, concurrency-limited map.
   *
   * An index-keyed worker pool rather than `Promise.all` over slices, so results come back in INPUT
   * order regardless of completion order. That is stronger than the previous batch loop's guarantee,
   * which held only because batches were serialised, and callers depend on it: `operators.ts` folds
   * last-wins over chronological spans.
   *
   * `localLimit` bounds how many of one caller's items are in the shared queue at a time, so a scan
   * with hundreds of spans cannot starve a concurrent one behind it.
   *
   * **`map` itself takes NO permit.** It is a worker pool and nothing else; the pacing comes from the
   * `run` its callback makes around the leaf RPC call. That is what keeps the deadlock rule a single
   * sentence — `run` must never be called inside `run` — and it is why `logScan` can pass a callback
   * that calls `run` without hanging. A `map` that acquired per item would make every such callback a
   * nested acquire, i.e. a deadlock on a bounded budget.
   */
  async map<T, R>(items: readonly T[], fn: (item: T, index: number) => Promise<R>, localLimit?: number): Promise<R[]> {
    const out = new Array<R>(items.length);
    const workers = Math.max(1, Math.min(localLimit ?? this.maxInFlight, items.length));
    let next = 0;

    const worker = async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i], i);
      }
    };

    await Promise.all(Array.from({ length: workers }, worker));
    return out;
  }

  /**
   * The provider pushed back: spend the bucket and halve the rate for a cooldown.
   *
   * This is what makes the default a hypothesis rather than a guess — the process finds the real
   * ceiling on its own. A measured peak BELOW the configured rate is the observable signal that this
   * fired.
   */
  penalize(): void {
    this.tokens = 0;
    this.penaltyUntil = Date.now() + PENALTY_MS;
  }

  /** For tests and for reasoning about a live session. */
  stats(): { inFlight: number; tokens: number; waiting: number; penalized: boolean } {
    return {
      inFlight: this.inFlight,
      tokens: this.tokens,
      waiting: this.waiters.size,
      penalized: Date.now() < this.penaltyUntil,
    };
  }

  private async acquire(): Promise<void> {
    for (;;) {
      this.refill();
      if (this.inFlight < this.maxInFlight && this.tokens >= 1) {
        this.tokens -= 1;
        this.inFlight += 1;
        return;
      }
      // Either the in-flight cap is full (wait for a release) or the bucket is empty (wait for the
      // next token to accrue). Whichever unblocks first wins the race; the loop re-checks both.
      await this.waitForCapacity();
    }
  }

  private waitForCapacity(): Promise<void> {
    const needToken = this.tokens < 1;
    return new Promise<void>((resolve) => {
      const finish = () => {
        if (!this.waiters.delete(finish)) return; // already woken
        resolve();
      };
      this.waiters.add(finish);
      if (needToken) {
        // Sleep exactly as long as one token takes to accrue at the CURRENT rate, so a penalty
        // lengthens the wait instead of spinning on a bucket that is still empty.
        const ms = Math.max(1, Math.ceil((1000 * (1 - this.tokens)) / this.currentRate()));
        setTimeout(finish, ms);
      }
    });
  }

  private release(): void {
    this.inFlight -= 1;
    for (const waiter of this.waiters) {
      waiter();
      return;
    }
  }
}

/**
 * Is this the provider telling us to slow down?
 *
 * 429 is the obvious one; 413 is what a range-limited provider answers when a span is too wide, and
 * it arrives in the same bursts. Both mean "issue fewer requests", which is all `penalize` does.
 */
export function isRateLimited(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; code?: unknown; message?: unknown; details?: unknown };
  if (e.status === 429 || e.status === 413 || e.code === 429 || e.code === 413) return true;
  const text = `${typeof e.message === "string" ? e.message : ""} ${typeof e.details === "string" ? e.details : ""}`.toLowerCase();
  return text.includes("too many requests") || text.includes("rate limit") || text.includes("429") || text.includes("413");
}

/**
 * One env knob, for MCP and for tests: an operator may point MCP at a local node with no limit or at
 * a free tier well below the default, and the unit suites want pacing off entirely (they test scan
 * SEMANTICS, not rate). `0` disables pacing.
 *
 * The COMPUTED KEY is what keeps this out of the client bundle: Next inlines `process.env.NAME` by
 * static string replacement, and this never spells the name out. In a real browser `process.env` does
 * not exist either, so the browser always takes the default.
 *
 * Deliberately NOT additionally guarded on `typeof window === "undefined"`: the unit suites run under
 * jsdom, where `window` exists, and that guard would silently ignore the RPC_BUDGET_RPS=0 the test
 * setup relies on — leaving every scan test paced at 20/s for no benefit.
 */
function configuredRate(): number | undefined {
  const key = ["RPC", "BUDGET", "RPS"].join("_");
  const raw = typeof process !== "undefined" ? process.env?.[key] : undefined;
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The process-wide budget every scan shares. */
export const rpcBudget = new RpcBudget({ rate: configuredRate() });
