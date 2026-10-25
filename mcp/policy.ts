import type { Address } from "viem";
import type { ChainConfig, ManagerEntry } from "./config.js";
import { findManager } from "./config.js";

// A guard failure the agent should see and correct (not a server crash). `reason` is machine-readable.
export class PolicyError extends Error {
  constructor(
    public reason: string,
    message: string,
  ) {
    super(message);
    this.name = "PolicyError";
  }
}

// Default-deny guard between the LLM and gas. The contract already bounds WHAT an operator can do
// (allocate/recenter/claim/reinvest, guarded swaps); this bounds HOW MUCH and HOW OFTEN, on limits the
// operator owns — the model cannot argue past them because they're checked on typed values, not prose.
/**
 * Where the ops/hour window lives. Without one it is this guard's own memory, which resets with the
 * process; the engine store (task_200) keeps it on disk, so the MCP server and the `run` executor —
 * and every timer-started run — count against the same hour.
 */
export interface OpWindow {
  count(since: number): number;
  record(t: number): void;
}

function memoryWindow(): OpWindow {
  let ts: number[] = [];
  return {
    count: (since) => (ts = ts.filter((t) => t >= since)).length,
    record: (t) => void ts.push(t),
  };
}

export class PolicyGuard {
  private readonly window: OpWindow;

  constructor(
    private cfg: ChainConfig,
    window?: OpWindow,
  ) {
    this.window = window ?? memoryWindow();
  }

  // Manager must be explicitly whitelisted in mcp.config.json.
  requireManager(address: string): ManagerEntry {
    const m = findManager(this.cfg, address);
    if (!m) throw new PolicyError("manager_not_whitelisted", `Manager ${address} is not whitelisted for chain ${this.cfg.chainId} in the config.`);
    return m;
  }

  // Each chain runtime only ever handles its own chain; this catches a stale intent from another one.
  requireChain(chainId: number): void {
    if (chainId !== this.cfg.chainId) {
      throw new PolicyError("wrong_chain", `That intent belongs to chain ${chainId}, not ${this.cfg.chainId}.`);
    }
  }

  requireLegCount(n: number): void {
    if (n < 1) throw new PolicyError("no_legs", "At least one leg is required.");
    if (n > this.cfg.policy.maxLegsPerCall) {
      throw new PolicyError("too_many_legs", `Max ${this.cfg.policy.maxLegsPerCall} legs per call (got ${n}).`);
    }
  }

  // Per-token base-unit cap. `amounts` is the total each token would spend in this tx (LP desired +
  // any pre-swap input). No-op for tokens without a configured cap.
  requireAmountsWithinCap(amounts: Map<string, bigint>): void {
    const caps = this.cfg.policy.maxAmountPerTx;
    for (const [token, amount] of amounts) {
      const cap = caps[token.toLowerCase()];
      if (cap !== undefined && amount > BigInt(cap)) {
        throw new PolicyError(
          "amount_exceeds_cap",
          `Token ${token} amount ${amount} exceeds cap ${cap} (base units) for a single tx.`,
        );
      }
    }
  }

  // Rolling 1-hour rate limit across ALL executed writes.
  requireRateLimit(nowMs: number): void {
    if (this.window.count(nowMs - 3_600_000) >= this.cfg.policy.maxOpsPerHour) {
      throw new PolicyError(
        "rate_limited",
        `Rate limit: ${this.cfg.policy.maxOpsPerHour} ops/hour reached. Try again later.`,
      );
    }
  }

  recordOp(nowMs: number): void {
    this.window.record(nowMs);
  }

  requireExecuteEnabled(): void {
    if (!this.cfg.execute) {
      throw new PolicyError("execute_disabled", `Execution is disabled for chain ${this.cfg.chainId} (set "execute": true for it in the config).`);
    }
  }
}

/**
 * Per-token total that one transaction puts in motion: the amounts committed to positions plus the
 * pre-swap input on the side being sold.
 *
 * What `maxAmountPerTx` bounds is **how much moves in one transaction**, not how much leaves the
 * manager — an operator has no path outward at all, so a cap on outflow would bound a number that is
 * always zero. What is worth bounding is exposure: how much of the owner's capital a single operator
 * call can pick up and put down somewhere else.
 *
 * Until this took a general shape, only allocate reported a spend, so the cap did not bite on any
 * other operation — including recenter, which moves the entire principal of a position.
 */
export function sumSpendByToken(
  legs: {
    currency0: Address;
    currency1: Address;
    amount0: bigint;
    amount1: bigint;
    zeroForOne: boolean;
    swapAmountIn: bigint;
  }[],
): Map<string, bigint> {
  const spend = new Map<string, bigint>();
  const add = (t: Address, v: bigint) => spend.set(t.toLowerCase(), (spend.get(t.toLowerCase()) ?? 0n) + v);
  for (const l of legs) {
    add(l.currency0, l.amount0 + (l.zeroForOne ? l.swapAmountIn : 0n));
    add(l.currency1, l.amount1 + (!l.zeroForOne ? l.swapAmountIn : 0n));
  }
  return spend;
}

/**
 * Per-token maximum over several measures of one transaction. Used where the same capital is visible
 * in two shapes — a move frees principal in the source pool's currencies and adds it in the
 * destination's — and each shape names tokens the other does not. A sum would count the carried side
 * twice; picking one measure would drop the other's tokens, and a cap on a token that only one of them
 * names would silently not apply.
 */
export function maxSpendByToken(...measures: Map<string, bigint>[]): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const m of measures) {
    for (const [token, v] of m) {
      const k = token.toLowerCase();
      const prev = out.get(k);
      if (prev === undefined || v > prev) out.set(k, v);
    }
  }
  return out;
}
