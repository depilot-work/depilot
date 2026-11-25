import { createHash } from "node:crypto";
import type { Address, Hex } from "viem";
import type { PoolKey } from "@/lib/types";
import { defaultRecenterRange } from "@/lib/planner/recenter";
import { rangeOffReference } from "@/lib/oracleReference";
import type { ResolvedStrategy, SignalName } from "./strategy.js";
import type { ManagerRec, PositionRec } from "./engine.store.js";

// Signals and candidates (task_202). Pure: every input is something the caller read — chain state,
// insight's prices and history, the engine's own state — so each rule is a unit test and a journal
// line can be replayed against it. engine.observe.ts gathers the inputs; engine.act.ts turns a
// candidate into a proposal through the MCP Writer (same planner, policy and oracle guard as a tool
// call); the executor and the MCP tools decide which candidate, if any, to send.
//
// The economics in one sentence: an action must buy back `gasCoverMultiple` times its cost — gas plus
// the pool fee on the balancing swap — within `paybackDays`, at the fee rate the position itself has
// been earning, rescaled for a change of width. Not the pool's APR: a pool's 24h APR is an average over
// every range in it, and a narrow range can earn many times it or nothing at all.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LN_TICK = Math.log(1.0001);
/** No fee rate known at all: the position must be worth this many times the cost of the action. */
export const NO_RATE_VALUE_MULTIPLE = 50;

// ---- volatility and width ----

/**
 * σ of the pool's log price per hour, from tick samples (`{t, tick}`, any spacing). Samples are reduced
 * to the last one in each hour; each step's log return is divided by √(hours between) so a missed hour
 * does not read as a jump. `hours` is how much time the samples cover — a width is not narrowed on
 * less than a day of them.
 */
export function hourlyVolatility(samples: readonly { t: number; tick: number }[], since: number): { sigma: number; hours: number; n: number } | undefined {
  const byHour = new Map<number, { t: number; tick: number }>();
  for (const s of samples) {
    if (s.t < since) continue;
    const h = Math.floor(s.t / HOUR);
    const cur = byHour.get(h);
    if (!cur || s.t > cur.t) byHour.set(h, s);
  }
  const pts = [...byHour.values()].sort((a, b) => a.t - b.t);
  if (pts.length < 3) return undefined;
  const r: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const dh = (pts[i].t - pts[i - 1].t) / HOUR;
    if (dh <= 0) continue;
    r.push(((pts[i].tick - pts[i - 1].tick) * LN_TICK) / Math.sqrt(dh));
  }
  if (r.length < 2) return undefined;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return { sigma: Math.sqrt(variance), hours: (pts[pts.length - 1].t - pts[0].t) / HOUR, n: pts.length };
}

/**
 * The width a position should have, in ticks: `2·sigmas·σ_h·√horizonHours` of log price, at least
 * `minSpacings` spacings, at most `maxPct` % from lower to upper edge, a multiple of two spacings (so it
 * centres on the reference). Undefined until the samples cover a day.
 */
export function targetWidthTicks(
  vol: { sigma: number; hours: number } | undefined,
  w: Record<string, number>,
  tickSpacing: number,
): number | undefined {
  if (!vol || vol.hours < 24) return undefined;
  const raw = (2 * w.sigmas * vol.sigma * Math.sqrt(w.horizonHours)) / LN_TICK;
  const max = Math.log(1 + w.maxPct / 100) / LN_TICK;
  const min = w.minSpacings * tickSpacing;
  const clamped = Math.max(min, Math.min(max, raw));
  const step = 2 * tickSpacing;
  return Math.max(step, Math.round(clamped / step) * step);
}

/** A range of `width` ticks centred on the reference (or the pool when there is none). */
export function rangeAround(curTick: number, refTick: number | undefined, width: number, tickSpacing: number) {
  return defaultRecenterRange(curTick, 0, width, tickSpacing, refTick);
}

export const inRange = (tick: number, lower: number, upper: number) => tick >= lower && tick < upper;
export function ticksOutside(tick: number, lower: number, upper: number) {
  if (tick < lower) return lower - tick;
  if (tick >= upper) return tick - upper + 1;
  return 0;
}

// ---- inputs ----

export type PositionObs = {
  salt: Hex;
  poolId: Hex;
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  /** The pool's live tick. */
  tick: number;
  valueUsd?: number;
  feesUsd?: number;
  /** What this position has been earning (USD/day) over its current opening, from insight history. */
  feeUsdPerDay?: number;
  /** The pool's 24h fee APR (%), the fallback rate. */
  poolAprPct?: number;
  /** Oracle reference for this pool; `blocked` = no feed or a stale one (an operator cannot act). */
  ref?: { tick?: number; tickExact?: number; maxMidOffsetBps?: number; blocked?: string };
  vol?: { sigma: number; hours: number };
  rec: PositionRec;
};

export type IdleObs = { currency: Address; amount: bigint; decimals: number; symbol?: string; usd?: number };

export type ManagerObs = {
  chainId: number;
  manager: Address;
  type: "stable" | "volatile";
  label: string;
  positions: PositionObs[];
  idle: IdleObs[];
  /** USD cost of each operation at the current gas price. */
  opsUsd?: Partial<Record<"recenter" | "allocate" | "reinvest" | "claim" | "move", number>>;
  /**
   * Stable: the manager's configured pools that hold no position yet, each as a would-be position at the
   * pool's fixed range (salt = poolId, nothing in it). Only `idle_above` uses them — to open the first
   * position of a fresh manager, which otherwise sat idle forever (task_273 live run).
   */
  openable?: PositionObs[];
  /** Stable: the fixed range of each pool, by poolId. */
  stableRanges?: Record<string, { tickLower: number; tickUpper: number }>;
  rec: ManagerRec & { judgedAt?: number };
  now: number;
};

// ---- outputs ----

export type CandidateSpec =
  | { action: "recenter"; chainId: number; manager: Address; salt: Hex; tickLower: number; tickUpper: number }
  | { action: "reinvest" | "claim"; chainId: number; manager: Address; salt: Hex }
  | {
      action: "allocate_idle";
      chainId: number;
      manager: Address;
      /** The position the idle tops up (its range is reused). */
      salt: Hex;
      key: PoolKey;
      tickLower: number;
      tickUpper: number;
      amount0: string;
      amount1: string;
    };

export type Candidate = {
  /** Hash of the spec: the same proposal gets the same id from any process at any time. */
  id: string;
  spec: CandidateSpec;
  signal: SignalName;
  reason: string;
  costUsd?: number;
  gainUsdPerDay?: number;
  paybackDays?: number;
  /** Set when a rule hands this one to a brain (rules brain = hold). */
  judge?: SignalName;
};

export type Fired = { signal: SignalName; salt?: Hex; pool?: Hex; detail: string; mode: "rule" | "judge" };

export type Decision = {
  fired: Fired[];
  candidates: Candidate[];
  /** Why nothing was proposed where a signal fired. */
  holds: { salt?: Hex; signal: SignalName; reason: string }[];
  /** State the caller should persist (outSince bookkeeping). */
  positions: Record<string, Partial<PositionRec>>;
};

/** Key-order-independent JSON, so the id does not depend on how a spec was assembled. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? v.toLowerCase() : v);
}

export function candidateId(spec: CandidateSpec): string {
  return `c_${createHash("sha256").update(canonical(spec)).digest("hex").slice(0, 16)}`;
}

const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

/** Fee rate after a width change: concentrated liquidity earns ∝ 1/width while in range. */
function rateAfter(p: PositionObs, newWidth: number): number | undefined {
  const cur = p.tickUpper - p.tickLower;
  if (p.feeUsdPerDay !== undefined && p.feeUsdPerDay > 0) return (p.feeUsdPerDay * cur) / newWidth;
  if (p.poolAprPct !== undefined && p.poolAprPct > 0 && p.valueUsd !== undefined) return (p.valueUsd * p.poolAprPct) / 36_500;
  return undefined;
}

/** gain·paybackDays ≥ multiple·cost, or — with no rate — value ≥ 50·cost. */
function pays(
  gainPerDay: number | undefined,
  cost: number,
  valueUsd: number | undefined,
  e: Record<string, number>,
): { ok: boolean; why: string; paybackDays?: number } {
  if (gainPerDay === undefined) {
    if (valueUsd !== undefined && valueUsd >= NO_RATE_VALUE_MULTIPLE * cost) return { ok: true, why: `no fee rate known; ${usd(valueUsd)} ≥ ${NO_RATE_VALUE_MULTIPLE}× cost ${usd(cost)}` };
    return { ok: false, why: `no fee rate known and the position is not ${NO_RATE_VALUE_MULTIPLE}× the cost ${usd(cost)}` };
  }
  if (!(gainPerDay > 0)) return { ok: false, why: "earns nothing after it" };
  const paybackDays = (e.gasCoverMultiple * cost) / gainPerDay;
  const ok = paybackDays <= e.paybackDays;
  return {
    ok,
    paybackDays,
    why: `${usd(gainPerDay)}/day vs cost ${usd(cost)} → ${e.gasCoverMultiple}× back in ${paybackDays.toFixed(1)} d${ok ? "" : `, over ${e.paybackDays} d`}`,
  };
}

// ---- the rules ----

export function decide(m: ManagerObs, s: ResolvedStrategy): Decision {
  const out: Decision = { fired: [], candidates: [], holds: [], positions: {} };
  const sig = s.signals;
  const e = { gasCoverMultiple: 2, paybackDays: 3, cooldownHours: 4, ...s.economics };
  const now = m.now;
  const recenterSoon = new Set<string>();
  const blockedPools = new Set<string>();

  const push = (c: Omit<Candidate, "id">) => out.candidates.push({ ...c, id: candidateId(c.spec) });
  const hold = (signal: SignalName, reason: string, salt?: Hex) => out.holds.push({ signal, reason, salt });
  const fire = (signal: SignalName, detail: string, salt?: Hex, pool?: Hex) => out.fired.push({ signal, salt, pool, detail, mode: sig[signal]?.mode ?? "rule" });

  for (const p of m.positions) {
    const key = p.salt.toLowerCase();
    const isIn = inRange(p.tick, p.tickLower, p.tickUpper);
    // outSince bookkeeping happens whatever the strategy enables: it is what a dwell is measured from.
    const outSince = isIn ? undefined : (p.rec.outSince ?? now);
    out.positions[key] = { outSince };

    if (p.ref?.blocked) {
      // Once per pool: every position in it is blocked for the same reason.
      if (sig.oracle_stale && !blockedPools.has(p.poolId)) fire("oracle_stale", `pool ${p.poolId.slice(0, 10)}: ${p.ref.blocked}`, undefined, p.poolId);
      blockedPools.add(p.poolId);
      continue; // an operator can do nothing in this pool until the feed answers
    }

    const width = p.tickUpper - p.tickLower;
    const target = s.actions.has("recenter") && m.type === "volatile" ? targetWidthTicks(p.vol, s.width, p.key.tickSpacing) : undefined;
    const lastRecenter = Math.max(0, ...p.rec.recenters);
    const cooling = now - lastRecenter < e.cooldownHours * HOUR;
    const swapFee = (p.valueUsd ?? 0) * 0.5 * (p.key.fee / 1e6);
    const recenterCost = (m.opsUsd?.recenter ?? NaN) + swapFee;

    const recenterTo = (newWidth: number) => {
      const r = rangeAround(p.tick, p.ref?.tick, newWidth, p.key.tickSpacing);
      return { action: "recenter" as const, chainId: m.chainId, manager: m.manager, salt: p.salt, tickLower: r.lower, tickUpper: r.upper };
    };

    // out_of_range
    if (sig.out_of_range && s.actions.has("recenter") && m.type === "volatile" && !isIn) {
      const prm = sig.out_of_range.params;
      const past = ticksOutside(p.tick, p.tickLower, p.tickUpper);
      const outMin = (now - (outSince ?? now)) / 60_000;
      if (past < prm.hysteresisFrac * width) hold("out_of_range", `out by ${past} ticks, inside the ${Math.ceil(prm.hysteresisFrac * width)}-tick margin`, p.salt);
      else if (outMin < prm.dwellMin) hold("out_of_range", `out ${Math.floor(outMin)} min of ${prm.dwellMin}`, p.salt);
      else {
        fire("out_of_range", `out ${Math.floor(outMin)} min by ${past} ticks`, p.salt);
        const newWidth = target ?? width;
        const churn = p.rec.recenters.filter((t) => now - t < DAY).length;
        const pay = pays(rateAfter(p, newWidth), recenterCost, p.valueUsd, e);
        if (cooling) hold("out_of_range", `recentered ${((now - lastRecenter) / HOUR).toFixed(1)} h ago, cooldown ${e.cooldownHours} h`, p.salt);
        else if (!Number.isFinite(recenterCost)) hold("out_of_range", "gas price unknown, cannot weigh the cost", p.salt);
        else if (!pay.ok) hold("out_of_range", pay.why, p.salt);
        else {
          const churning = sig.recenter_churn && churn >= sig.recenter_churn.params.perDay;
          if (churning) fire("recenter_churn", `${churn} recenters in 24 h`, p.salt);
          recenterSoon.add(key);
          push({
            spec: recenterTo(newWidth),
            signal: "out_of_range",
            reason: `out of range ${Math.floor(outMin)} min by ${past} ticks; width ${width} → ${newWidth}${target ? " (volatility)" : " (kept)"}; ${pay.why}`,
            costUsd: recenterCost,
            gainUsdPerDay: rateAfter(p, newWidth),
            paybackDays: pay.paybackDays,
            ...(churning ? { judge: "recenter_churn" as const } : {}),
          });
        }
      }
    }

    // width_off_target: in range, much wider than the volatility asks for → narrower range earns more.
    // Too narrow is not acted on by itself: it is widened at its next recenter, which uses the target.
    if (sig.width_off_target && s.actions.has("recenter") && m.type === "volatile" && isIn && target !== undefined) {
      const ratio = width / target;
      if (ratio > sig.width_off_target.params.ratioAbove) {
        fire("width_off_target", `width ${width} is ${ratio.toFixed(1)}× the target ${target}`, p.salt);
        const before = p.feeUsdPerDay;
        const after = rateAfter(p, target);
        const gain = before !== undefined && after !== undefined ? after - before : undefined;
        const pay = pays(gain, recenterCost, undefined, e);
        if (cooling) hold("width_off_target", `cooldown ${e.cooldownHours} h`, p.salt);
        else if (!Number.isFinite(recenterCost)) hold("width_off_target", "gas price unknown", p.salt);
        else if (gain === undefined) hold("width_off_target", "no fee history for this position yet, cannot price a narrower range", p.salt);
        else if (!pay.ok) hold("width_off_target", pay.why, p.salt);
        else {
          recenterSoon.add(key);
          push({
            spec: recenterTo(target),
            signal: "width_off_target",
            reason: `narrow ${width} → ${target} ticks (${ratio.toFixed(1)}× too wide); ${pay.why}`,
            costUsd: recenterCost,
            gainUsdPerDay: gain,
            paybackDays: pay.paybackDays,
          });
        }
      }
    }

    // fees_over_gas → reinvest
    if (sig.fees_over_gas && s.actions.has("reinvest") && p.feesUsd !== undefined) {
      const gas = m.opsUsd?.reinvest;
      const mult = sig.fees_over_gas.params.multiple;
      const recent = p.rec.reinvestAt !== undefined && now - p.rec.reinvestAt < e.cooldownHours * HOUR;
      if (gas === undefined) continue;
      if (p.feesUsd >= mult * gas) {
        fire("fees_over_gas", `fees ${usd(p.feesUsd)} ≥ ${mult}× gas ${usd(gas)}`, p.salt);
        if (recent) hold("fees_over_gas", `reinvested ${((now - p.rec.reinvestAt!) / HOUR).toFixed(1)} h ago`, p.salt);
        else push({ spec: { action: "reinvest", chainId: m.chainId, manager: m.manager, salt: p.salt }, signal: "fees_over_gas", reason: `fees ${usd(p.feesUsd)} ≥ ${mult}× gas ${usd(gas)}`, costUsd: gas });
      }
    }
  }

  // idle_above → allocate_idle, onto one position that is in range, on the reference and not about to
  // be recentered (an operator's top-up is measured like any add; operator_position_off_reference).
  if (sig.idle_above && s.actions.has("allocate_idle")) {
    const idleUsd = m.idle.reduce((a, i) => a + (i.usd ?? 0), 0);
    const min = sig.idle_above.params.minUsd;
    if (idleUsd > min) {
      fire("idle_above", `${usd(idleUsd)} idle`);
      const has = (c: Address) => m.idle.find((i) => i.currency.toLowerCase() === c.toLowerCase() && i.amount > 0n);
      const fits = [...m.positions, ...(m.type === "stable" ? (m.openable ?? []) : [])]
        .filter((p) => !p.ref?.blocked && !recenterSoon.has(p.salt.toLowerCase()))
        .filter((p) => inRange(p.tick, p.tickLower, p.tickUpper))
        .filter((p) => m.type === "stable" || (p.ref !== undefined && rangeOffReference(p.tickLower, p.tickUpper, p.ref) === undefined))
        .filter((p) => has(p.key.currency0) || has(p.key.currency1))
        .map((p) => {
          const usdIn = (has(p.key.currency0)?.usd ?? 0) + (has(p.key.currency1)?.usd ?? 0);
          const perDollar = p.feeUsdPerDay && p.valueUsd ? p.feeUsdPerDay / p.valueUsd : p.poolAprPct !== undefined ? p.poolAprPct / 36_500 : undefined;
          return { p, usdIn, perDollar };
        })
        .sort((a, b) => (b.perDollar ?? 0) * b.usdIn - (a.perDollar ?? 0) * a.usdIn);
      const best = fits[0];
      const recent = m.rec && best && best.p.rec.allocatedAt !== undefined && now - best.p.rec.allocatedAt < e.cooldownHours * HOUR;
      if (!best) hold("idle_above", m.type === "stable" ? "no pool in range and on the reference trades the idle tokens" : "no position in range and on the reference trades the idle tokens");
      else if (recent) hold("idle_above", `allocated ${((now - best.p.rec.allocatedAt!) / HOUR).toFixed(1)} h ago`, best.p.salt);
      else {
        const cost = (m.opsUsd?.allocate ?? NaN) + best.usdIn * 0.5 * (best.p.key.fee / 1e6);
        const gain = best.perDollar !== undefined ? best.perDollar * best.usdIn : undefined;
        const pay = pays(gain, cost, best.usdIn, e);
        if (!Number.isFinite(cost)) hold("idle_above", "gas price unknown");
        else if (!pay.ok) hold("idle_above", pay.why, best.p.salt);
        else
          push({
            spec: {
              action: "allocate_idle",
              chainId: m.chainId,
              manager: m.manager,
              salt: best.p.salt,
              key: best.p.key,
              tickLower: best.p.tickLower,
              tickUpper: best.p.tickUpper,
              amount0: (has(best.p.key.currency0)?.amount ?? 0n).toString(),
              amount1: (has(best.p.key.currency1)?.amount ?? 0n).toString(),
            },
            signal: "idle_above",
            reason: `${usd(best.usdIn)} idle into ${best.p.valueUsd === 0 ? "a first position in " : ""}${best.p.salt.slice(0, 10)}; ${pay.why}`,
            costUsd: cost,
            gainUsdPerDay: gain,
            paybackDays: pay.paybackDays,
          });
      }
    }
  }

  // heartbeat: a periodic look by the brain. Under the rules brain it is the daily summary.
  if (sig.heartbeat && now - (m.rec.judgedAt ?? 0) >= sig.heartbeat.params.hours * HOUR) {
    fire("heartbeat", `${sig.heartbeat.params.hours} h since the last look`);
  }
  return out;
}
