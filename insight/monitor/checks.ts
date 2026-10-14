import type { Address, Hex } from "viem";
import { sqrtPriceTick, spotOffsetBps, type OracleReference } from "@/lib/oracleReference";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";

/**
 * What the position monitor considers wrong, from one snapshot of one manager. Pure: no reads, no
 * clock, no state — whether a condition has lasted long enough to be worth a message is decided by
 * `alerts.ts`, and what the chain says is gathered by `collect.ts`.
 *
 * Every condition carries a stable `key`. The key is the identity of the problem across cycles, so it
 * names the thing that is wrong (a position, a manager, a chain) and never a number that moves with
 * the price: a key with the distance in it would read as a new problem every five minutes.
 */

export type Kind = "range" | "oracle" | "spot" | "idle" | "read" | "rpc" | "sequencer";

export type Condition = {
  key: string;
  kind: Kind;
  /** Seconds the condition must hold before it is reported. 0 ⇒ the first cycle that sees it. */
  dwellSec: number;
  /** One line, human, current — refreshed every cycle so a reminder carries today's numbers. */
  text: string;
};

export type TokenInfo = { symbol: string; decimals: number; usd?: number };

export type PositionSnap = {
  salt: Hex;
  /** The pool the position sits in. Oracle verdicts are about the pool, so they are keyed by it. */
  poolId: Hex;
  currency0: Address;
  currency1: Address;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  sqrtPriceX96: bigint;
  amount0: bigint;
  amount1: bigint;
  /** Undefined when the manager has no oracle wired — nothing an operator does is gated then. */
  ref?: OracleReference;
};

export type ManagerSnap = {
  chainId: number;
  chainName: string;
  manager: Address;
  product?: "stable" | "volatile";
  oracleWired: boolean;
  positions: readonly PositionSnap[];
  idle: readonly { currency: Address; balance: bigint }[];
};

export type CheckConfig = {
  rangeDwellSec: number;
  oracleDwellSec: number;
  idleDwellSec: number;
  idleMinUsd: number;
  /** Positions worth less than this are dust; a dust position out of range is not worth a message. */
  minPositionUsd: number;
};

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function tokenLabel(tokens: ReadonlyMap<string, TokenInfo>, c: string) {
  return tokens.get(c.toLowerCase())?.symbol ?? short(c);
}

/** USD value of a raw amount, or undefined when the token has no price — never a guessed zero. */
export function usdOf(tokens: ReadonlyMap<string, TokenInfo>, currency: string, raw: bigint): number | undefined {
  const t = tokens.get(currency.toLowerCase());
  if (!t || t.usd === undefined) return undefined;
  return (Number(raw) / 10 ** t.decimals) * t.usd;
}

export function positionUsd(tokens: ReadonlyMap<string, TokenInfo>, p: PositionSnap): number | undefined {
  const a = usdOf(tokens, p.currency0, p.amount0);
  const b = usdOf(tokens, p.currency1, p.amount1);
  return a === undefined || b === undefined ? undefined : a + b;
}

const fmtUsd = (v: number | undefined) => (v === undefined ? "оценки нет" : `≈ $${v < 100 ? v.toFixed(2) : Math.round(v).toLocaleString("en-US")}`);
const fmtPct = (bps: number) => `${(Math.abs(bps) / 100).toFixed(2)}%`;

/**
 * Where the price sits relative to the range: inside, or how far past which edge, in % of price.
 *
 * In or out is decided exactly, against the edges' own sqrt prices (the bigint TickMath port), the way
 * the pool decides it: active on [tickLower, tickUpper). A float tick would put a price sitting on an
 * edge on either side of it by rounding. The distance is only for the message, so a float is fine there.
 */
export function rangeVerdict(p: Pick<PositionSnap, "tickLower" | "tickUpper" | "sqrtPriceX96">):
  | { inRange: true }
  | { inRange: false; side: "below" | "above"; bps: number } {
  if (p.sqrtPriceX96 >= getSqrtRatioAtTick(p.tickLower) && p.sqrtPriceX96 < getSqrtRatioAtTick(p.tickUpper)) return { inRange: true };
  const t = sqrtPriceTick(p.sqrtPriceX96) ?? 0;
  return p.sqrtPriceX96 < getSqrtRatioAtTick(p.tickLower)
    ? { inRange: false, side: "below", bps: spotOffsetBps(t, p.tickLower) }
    : { inRange: false, side: "above", bps: spotOffsetBps(t, p.tickUpper) };
}

export function evaluateManager(m: ManagerSnap, tokens: ReadonlyMap<string, TokenInfo>, cfg: CheckConfig): Condition[] {
  const out: Condition[] = [];
  const who = `${m.chainName} · ${m.product ?? "manager"} ${short(m.manager)}`;
  const base = `${m.chainId}:${m.manager.toLowerCase()}`;
  const pools = new Map<string, { c: Condition; n: number }>();
  const perPool = (key: string, kind: Kind, text: string) => {
    const had = pools.get(key);
    if (had) had.n++;
    else pools.set(key, { c: { key, kind, dwellSec: cfg.oracleDwellSec, text }, n: 1 });
  };

  for (const p of m.positions) {
    // A position with no liquidity is a record of one that was closed; nothing in it can drift.
    if (p.liquidity === 0n) continue;
    const pair = `${tokenLabel(tokens, p.currency0)}/${tokenLabel(tokens, p.currency1)}`;
    const usd = positionUsd(tokens, p);
    const dust = usd !== undefined && usd < cfg.minPositionUsd;
    const key = `${base}:${p.salt.toLowerCase()}`;

    const r = rangeVerdict(p);
    if (!r.inRange && !dust) {
      out.push({
        key: `${key}:range`,
        kind: "range",
        dwellSec: cfg.rangeDwellSec,
        text: `${who} · ${pair} — вне диапазона: цена на ${fmtPct(r.bps)} ${r.side === "below" ? "ниже нижней" : "выше верхней"} границы, позиция не зарабатывает (${fmtUsd(usd)})`,
      });
    }

    // Oracle checks only where they decide something: an operator acts through the oracle, so for a
    // manager with none wired there is no operator path to be blocked. Dust is skipped for the same
    // reason as above. These verdicts belong to the POOL — every position in it is blocked the same
    // way — so they are collected per pool and reported once, with the count (a manager with seven
    // positions in ARB/USDC produced seven identical lines in the first live run).
    if (!m.oracleWired || !p.ref || dust) continue;
    const blockers = [
      ...p.ref.missing.map((c) => `нет фида ${tokenLabel(tokens, c)}`),
      ...p.ref.stale.map((c) => `фид ${tokenLabel(tokens, c)} просрочен`),
    ];
    const poolKey = `${base}:${p.poolId.toLowerCase()}`;
    if (blockers.length) {
      perPool(`${poolKey}:oracle`, "oracle", `${who} · ${pair} — оператор заблокирован: ${blockers.join(", ")}`);
      continue;
    }
    const spot = sqrtPriceTick(p.sqrtPriceX96);
    const bound = p.ref.maxSpotDeviationBps;
    if (spot !== undefined && p.ref.tickExact !== undefined && bound !== undefined && bound > 0) {
      const off = spotOffsetBps(spot, p.ref.tickExact);
      if (Math.abs(off) > bound) {
        perPool(`${poolKey}:spot`, "spot", `${who} · ${pair} — пул ушёл от оракула на ${fmtPct(off)} (лимит ${fmtPct(bound)}): операторские add/recenter ревертят`);
      }
    }
  }

  for (const { c, n } of pools.values()) out.push(n > 1 ? { ...c, text: `${c.text} (позиций: ${n})` } : c);

  // Idle is judged per manager, in USD, and only on what can be priced: an unpriced token cannot push
  // the total over the threshold, which errs toward silence rather than toward a number made up.
  const idleUsd = m.idle.reduce((s, i) => s + (usdOf(tokens, i.currency, i.balance) ?? 0), 0);
  if (idleUsd >= cfg.idleMinUsd) {
    const parts = m.idle
      .map((i) => ({ i, v: usdOf(tokens, i.currency, i.balance) }))
      .filter((x) => (x.v ?? 0) >= 1)
      .sort((a, b) => (b.v ?? 0) - (a.v ?? 0))
      .map((x) => `${tokenLabel(tokens, x.i.currency)} ${fmtUsd(x.v)}`);
    out.push({
      key: `${base}:idle`,
      kind: "idle",
      dwellSec: cfg.idleDwellSec,
      text: `${who} — не размещено ${fmtUsd(idleUsd)} (${parts.join(", ")})`,
    });
  }

  return out;
}
