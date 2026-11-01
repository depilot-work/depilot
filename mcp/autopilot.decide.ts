// The autopilot's decision table (task_193). Pure: no clock, no network, no chain — every input is a
// number the caller read, so each rule is one unit test and a dry-run log can be replayed against it.
//
// The goal is fees, and the two ways to lose them are opposite. Leaving a position out of range earns
// nothing; recentering it at every wobble pays gas and the balancing swap, and realises the loss the
// range took on the way out (LVR). So every action here needs three things at once: a condition that
// has HELD (dwell, repeated samples), a margin past the edge (hysteresis), and a gain that pays for the
// action several times over at the pool's own fee rate.

export type RecenterRules = {
  /** Minutes a position must stay out of range before it is touched. */
  dwellMin: number;
  /** How far past the edge, as a fraction of the range's width, the price must be. */
  hysteresisFrac: number;
  /** Hours after a recenter of this position before the next one. */
  cooldownHours: number;
  maxPerPositionPerDay: number;
  /** Days of fees at the pool's APR the recenter has to buy back... */
  horizonDays: number;
  /** ...as a multiple of its gas. */
  gasCoverMultiple: number;
  /** With no APR for the pool, the position must be worth this many times the gas. */
  noAprValueMultiple: number;
};

export type ReinvestRules = { feesOverGasMultiple: number; cooldownHours: number };

export type MoveRules = {
  /** Destination's fee APR over the current pool's, in percentage points, in EVERY sample. */
  minGainPts: number;
  /** Consecutive samples that must all show the gain (APR is a 24h figure; one day is noise). */
  samplesRequired: number;
  horizonDays: number;
  /** Gain over the horizon as a multiple of gas + swap fee + impact. */
  costCoverMultiple: number;
  /** Days after a move before the moved position (or its manager) moves again. */
  cooldownDays: number;
  /** Assumed price impact of the balancing swap, as a fraction of the value swapped. */
  impactFrac: number;
};

export type Decision<A extends string> =
  | { action: A; reason: string }
  | { action: "hold"; reason: string };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

// ---- recenter (Volatile) ----

export type RecenterInput = {
  tick: number;
  tickLower: number;
  tickUpper: number;
  valueUsd?: number;
  /** The pool's fee APR in percent; undefined when no source scored it. */
  aprPct?: number;
  gasUsd?: number;
  /** When this position was first seen out of range (ms), undefined while in range. */
  outSince?: number;
  /** Times (ms) of this position's earlier recenters. */
  recenters: number[];
  now: number;
};

/** Same rule as the contract and the app: in range when tickLower <= tick < tickUpper. */
export const inRangeTick = (tick: number, lower: number, upper: number) => tick >= lower && tick < upper;

/** Ticks past the nearer edge; 0 while in range. */
export function ticksOutside(tick: number, lower: number, upper: number): number {
  if (tick < lower) return lower - tick;
  if (tick >= upper) return tick - upper + 1;
  return 0;
}

export function decideRecenter(p: RecenterInput, r: RecenterRules): Decision<"recenter"> {
  if (inRangeTick(p.tick, p.tickLower, p.tickUpper)) return { action: "hold", reason: "in range" };
  const width = p.tickUpper - p.tickLower;
  const out = ticksOutside(p.tick, p.tickLower, p.tickUpper);
  if (out < r.hysteresisFrac * width) {
    return { action: "hold", reason: `out by ${out} ticks, under the ${Math.ceil(r.hysteresisFrac * width)}-tick margin` };
  }
  if (p.outSince === undefined) return { action: "hold", reason: "just left the range" };
  const outMin = (p.now - p.outSince) / 60_000;
  if (outMin < r.dwellMin) return { action: "hold", reason: `out of range ${Math.floor(outMin)} min, waiting ${r.dwellMin}` };
  const last = Math.max(0, ...p.recenters);
  if (p.now - last < r.cooldownHours * HOUR) {
    return { action: "hold", reason: `recentered ${((p.now - last) / HOUR).toFixed(1)} h ago, cooldown ${r.cooldownHours} h` };
  }
  const today = p.recenters.filter((t) => p.now - t < DAY).length;
  if (today >= r.maxPerPositionPerDay) return { action: "hold", reason: `${today} recenters in 24 h, the daily limit` };
  if (p.valueUsd === undefined || p.gasUsd === undefined) {
    return { action: "hold", reason: "position value or gas price unknown, cannot weigh the cost" };
  }
  if (p.aprPct === undefined || !(p.aprPct > 0)) {
    if (p.valueUsd < r.noAprValueMultiple * p.gasUsd) {
      return { action: "hold", reason: `pool not scored and ${usd(p.valueUsd)} is under ${r.noAprValueMultiple}× gas ${usd(p.gasUsd)}` };
    }
    return { action: "recenter", reason: `out of range ${Math.floor(outMin)} min by ${out} ticks; pool not scored, ${usd(p.valueUsd)} ≫ gas ${usd(p.gasUsd)}` };
  }
  const earn = (p.valueUsd * p.aprPct * r.horizonDays) / 36_500;
  if (earn < r.gasCoverMultiple * p.gasUsd) {
    return { action: "hold", reason: `${r.horizonDays} d of fees ${usd(earn)} at ${p.aprPct.toFixed(1)}% do not cover ${r.gasCoverMultiple}× gas ${usd(p.gasUsd)}` };
  }
  return {
    action: "recenter",
    reason: `out of range ${Math.floor(outMin)} min by ${out} ticks; ${r.horizonDays} d at ${p.aprPct.toFixed(1)}% ≈ ${usd(earn)} vs gas ${usd(p.gasUsd)}`,
  };
}

// ---- reinvest (Stable) ----

export function decideReinvest(
  p: { feesUsd?: number; gasUsd?: number; lastAt?: number; now: number },
  r: ReinvestRules,
): Decision<"reinvest"> {
  if (p.feesUsd === undefined || p.gasUsd === undefined) return { action: "hold", reason: "fees or gas price unknown" };
  if (p.lastAt !== undefined && p.now - p.lastAt < r.cooldownHours * HOUR) {
    return { action: "hold", reason: `reinvested ${((p.now - p.lastAt) / HOUR).toFixed(1)} h ago` };
  }
  if (p.feesUsd < r.feesOverGasMultiple * p.gasUsd) {
    return { action: "hold", reason: `fees ${usd(p.feesUsd)} under ${r.feesOverGasMultiple}× gas ${usd(p.gasUsd)}` };
  }
  return { action: "reinvest", reason: `fees ${usd(p.feesUsd)} ≥ ${r.feesOverGasMultiple}× gas ${usd(p.gasUsd)}` };
}

// ---- move (Volatile) ----

export type AprSample = { t: number; aprs: Record<string, number> };

/** Two samples carry the very same numbers for every pool: the upstream did not move between them. */
export function sameAprs(a: AprSample["aprs"], b: AprSample["aprs"]): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}

/**
 * The gain of `toPoolId` over `fromPoolId` in each of the latest samples, newest first. A sample that
 * scored neither pool breaks the run: an unknown is not a confirmation. A sample whose APRs equal the
 * newer one's, bit for bit, is the same gateway snapshot read again (task_198: Arbitrum's ExploreStats
 * froze for five days and four equal samples confirmed two moves) and does not count a second time.
 */
export function gainRun(samples: readonly AprSample[], fromPoolId: string, toPoolId: string): number[] {
  const out: number[] = [];
  let newer: AprSample | undefined;
  for (const s of [...samples].sort((a, b) => b.t - a.t)) {
    if (newer && sameAprs(s.aprs, newer.aprs)) continue;
    newer = s;
    const from = s.aprs[fromPoolId.toLowerCase()];
    const to = s.aprs[toPoolId.toLowerCase()];
    if (from === undefined || to === undefined) break;
    out.push(to - from);
  }
  return out;
}

export type MoveInput = {
  fromPoolId: string;
  toPoolId: string;
  valueUsd?: number;
  gasUsd?: number;
  /** Fee of the pool the balancing swap runs in, in pips (the destination, or the bridge pool). */
  swapFeePips: number;
  samples: readonly AprSample[];
  /** Last move into or out of this position, and the manager's last move (ms). */
  positionMovedAt?: number;
  managerMovedAt?: number;
  now: number;
};

export function decideMove(p: MoveInput, r: MoveRules): Decision<"move"> {
  const cool = r.cooldownDays * DAY;
  if (p.positionMovedAt !== undefined && p.now - p.positionMovedAt < cool) {
    return { action: "hold", reason: `moved ${((p.now - p.positionMovedAt) / DAY).toFixed(1)} d ago, cooldown ${r.cooldownDays} d` };
  }
  if (p.managerMovedAt !== undefined && p.now - p.managerMovedAt < DAY) {
    return { action: "hold", reason: "this manager already moved a position in the last 24 h" };
  }
  const run = gainRun(p.samples, p.fromPoolId, p.toPoolId).slice(0, r.samplesRequired);
  if (run.length < r.samplesRequired) {
    // The newest samples repeat one snapshot: say so, it is a frozen upstream rather than a young run.
    const sorted = [...p.samples].sort((a, b) => b.t - a.t);
    let same = 1;
    while (same < sorted.length && sameAprs(sorted[same].aprs, sorted[0].aprs)) same++;
    if (same > 1) {
      return {
        action: "hold",
        reason: `gateway data from ${new Date(sorted[same - 1].t).toISOString()} or earlier: ${same} identical APR samples, ${run.length}/${r.samplesRequired} distinct`,
      };
    }
    return { action: "hold", reason: `${run.length}/${r.samplesRequired} APR samples for both pools so far` };
  }
  const weakest = Math.min(...run);
  if (weakest < r.minGainPts) {
    return { action: "hold", reason: `gain ${weakest.toFixed(1)} pts in one of the last ${r.samplesRequired} samples, under ${r.minGainPts}` };
  }
  if (p.valueUsd === undefined || p.gasUsd === undefined) return { action: "hold", reason: "position value or gas price unknown" };
  // About half the position is swapped to fit the destination's range; it pays the pool fee and impact.
  const cost = p.gasUsd + p.valueUsd * 0.5 * (p.swapFeePips / 1e6 + r.impactFrac);
  const gain = (p.valueUsd * weakest * r.horizonDays) / 36_500;
  if (gain < r.costCoverMultiple * cost) {
    return { action: "hold", reason: `+${weakest.toFixed(1)} pts buys ${usd(gain)} in ${r.horizonDays} d, under ${r.costCoverMultiple}× cost ${usd(cost)}` };
  }
  return { action: "move", reason: `+${weakest.toFixed(1)} pts held ${r.samplesRequired} samples; ${usd(gain)} in ${r.horizonDays} d vs cost ${usd(cost)}` };
}

// ---- budget guards ----

/** Ops of one manager in the last 24 h (ms timestamps). */
export const opsToday = (ops: readonly number[], now: number) => ops.filter((t) => now - t < DAY).length;

/** Gas spent on one chain in the last 24 h, in USD. */
export const gasUsdToday = (spends: readonly { t: number; usd: number }[], now: number) =>
  spends.filter((s) => now - s.t < DAY).reduce((a, s) => a + s.usd, 0);
