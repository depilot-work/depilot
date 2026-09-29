import type { Address, Hex } from "viem";
import type { PositionView } from "@/lib/types";
import { poolIdOf, swapPriceLimit } from "./allocate";
import { COMPOSITION_DRIFT_BPS, poolFeeBps } from "./constants";
import { estimateSwapOut } from "./volatileAllocate";

// New-stack BaseLPManager.WithdrawToParams: pulls are keyed by POSITION `salt`, swaps by the configured
// POOL id (salt != poolId for Volatile; equal for Stable). `requestedCurrency` need not be a stable.
export type WithdrawStep = { salt: Hex; liquidityToPull: bigint };
export type WithdrawSwap = {
  poolId: Hex;
  zeroForOne: boolean;
  amountSpecified: bigint;
  sqrtPriceLimitX96: bigint;
};
export type WithdrawToParams = {
  recipient: Address;
  requestedCurrency: Address;
  amount: bigint;
  pulls: WithdrawStep[];
  swaps: WithdrawSwap[];
};

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// Convert the OTHER side's raw amount into requested-stable raw units at the pool's LIVE price
// (sqrtPriceX96), not $1 par — so the value reflects what the in-pool swap actually returns. Valuing at
// $1 par over-states the deliverable when the pool isn't exactly 1:1, causing AmountNotDelivered reverts.
// It is the spot swap estimate with no fee — selling the other side INTO S — so it is spelled as one;
// the fee is the haircut's business. The only difference is the 1:1 fallback when there is no price.
export function otherToStable(otherAmount: bigint, sqrtPriceX96: bigint, sIsCurrency0: boolean): bigint {
  if (sqrtPriceX96 <= 0n) return otherAmount; // no price source → 1:1 fallback
  return estimateSwapOut(sqrtPriceX96, !sIsCurrency0, otherAmount, 0);
}

// Swap price-limit guard for the freed other-side sale (bps off the live price). Default for withdraws.
export const WITHDRAW_SLIPPAGE_BPS = 25;

/**
 * The fee share of the haircut when the pool's own fee is smaller, or unknown. It used to be the whole
 * fee term — a flat 15 bps labelled a 0.3%-pool assumption, which is half a 0.3% fee and a sixth of a
 * 1% one (the audit's M4). Now each position is charged its own fee, and this stays as the floor so
 * that no pool — the 1–5 bps stable pools and dynamic-fee pools included — gets a thinner margin
 * than the one this path has shipped with.
 */
const HAIRCUT_FEE_FLOOR_BPS = 15;

// On top of the live-price valuation (otherToStable), the OTHER side is discounted by this haircut
// before sizing the pull, so that even a fully-drained position (where liquidity caps at L and there's
// no over-pull room) still delivers at least the requested amount after the freed side is swapped. The
// haircut must cover the worst executable swap loss: slippage limit + the pool's own fee, per key.
export function withdrawHaircutBps(slippageBps: number = WITHDRAW_SLIPPAGE_BPS, feePips?: number): number {
  const fee = feePips === undefined ? undefined : poolFeeBps(feePips);
  return slippageBps + Math.max(HAIRCUT_FEE_FLOOR_BPS, Math.ceil(fee ?? 0));
}
/** The haircut of a pool with no more than the floor fee — the figure a caller without a key shows. */
export const WITHDRAW_HAIRCUT_BPS = withdrawHaircutBps();

// Apply the swap haircut to an already-live-price-valued other side (in requested-stable raw units).
// Floored at zero: a 100% fee tier is a legal key, and a negative value would subtract from the rest.
export function haircutOther(otherInS: bigint, haircutBps: number = WITHDRAW_HAIRCUT_BPS): bigint {
  if (haircutBps >= 10_000) return 0n;
  return (otherInS * (10_000n - BigInt(haircutBps))) / 10_000n;
}

/**
 * Margin held back from a position's WHOLE value, on top of the other-side haircut.
 *
 * The haircut covers the swap; nothing covered the plan going stale. `amount` is an exact figure the
 * contract must deliver, computed from one lens read, and by the time the transaction mines the pool
 * has moved and the position holds a different mix — less of the requested side when its price rose.
 * The haircut cannot absorb that: it discounts only the swapped half, so 40 bps of haircut is 20 bps
 * of the total, and a full drain (`liquidityToPull == L`) has no over-pull room besides.
 *
 * With exact-output legs the margin buys an exact tolerance:
 *
 *     delivered − amount = sAmount · (driftBps − d)
 *
 * **`d` is COMPOSITION drift, not price.** How much of the requested side rotated away — and a
 * concentrated position's composition is the leveraged quantity, moving several times faster than the
 * price that drives it (roughly 5× on a ±20% band, more as the band narrows). So 150 bps of tolerance
 * here is a fraction of a percent of price on a real volatile position, and less on a tight one. It is
 * sized against the incident this came from — a 1.4% rotation — not against any particular price move,
 * and it is not a claim that the plan survives a 1.5% price swing. It doesn't.
 *
 * What it costs is dust: what is held back stays in the manager, and what is over-delivered settles
 * straight back to it. What it does NOT cover is the other direction — the requested side growing and
 * the other side shrinking — which is bounded separately, by capping each swap at what its own freed
 * side can pay for.
 */
export const WITHDRAW_DRIFT_BPS = COMPOSITION_DRIFT_BPS;

/** Discount a deliverable value by the drift margin. */
export function dampenForDrift(valueInS: bigint, driftBps: number = WITHDRAW_DRIFT_BPS): bigint {
  return (valueInS * (10_000n - BigInt(driftBps))) / 10_000n;
}

// Withdraw `amount` of `requestedStable` from POSITIONS via withdrawTo (idle is NOT a source for
// withdrawTo — the contract's delta check counts only freed liquidity + swaps; idle is moved separately
// via the escape hatch). Balanced multi-position: per position pull liquidity worth the target value and
// swap the freed OTHER side into the requested stable (so no other-side dust is left in idle). Largest
// positions first. Value is reckoned in requested-stable raw units: requested side at $1 par + the
// other side converted at the live pool price (otherToStable) then discounted by the swap haircut —
// i.e. the deliverable-after-swap value.
export function planWithdrawPositions(args: {
  positions: readonly PositionView[];
  requestedStable: Address;
  amount: bigint;
  recipient: Address;
  slippageBps?: number; // swap price-limit guard; default WITHDRAW_SLIPPAGE_BPS
  haircutBps?: number; // discount applied to the other side; default: slippage + each position's own fee
  driftBps?: number; // margin held back from the whole value for staleness; default WITHDRAW_DRIFT_BPS
}): { params?: WithdrawToParams; error?: string } {
  const { positions, requestedStable, amount, recipient } = args;
  if (amount <= 0n) return { error: "Enter an amount." };
  // The OTHER side is valued at a haircut before sizing the pull. That haircut IS the safety margin
  // (replacing the old over-pull buffer): for a fully-drained position liquidity caps at L with no
  // over-pull room, but because we counted the other side at (1 − haircut), the realized swap (loss ≤
  // haircut) still clears the requested amount — no AmountNotDelivered revert. The small over-delivery
  // settles back to the manager as dust. (For a full exit with zero dust, use "Withdraw all".)
  const slip = args.slippageBps ?? WITHDRAW_SLIPPAGE_BPS;
  const drift = args.driftBps ?? WITHDRAW_DRIFT_BPS;
  const req = requestedStable.toLowerCase();

  type P = {
    salt: Hex;
    poolId: Hex; // configured pool id (== salt for Stable; distinct for Volatile) — used for the swap leg
    L: bigint;
    sAmount: bigint;
    otherAmount: bigint;
    sIs0: boolean; // the requested currency is this pool's currency0
    otherZeroForOne: boolean; // selling the OTHER side into the requested stable
    sqrtP: bigint;
    haircut: number; // this pool's: the swap runs at its fee
    valueInS: bigint; // sAmount + other side at live price, haircut-discounted (deliverable value)
  };
  const ps: P[] = [];
  for (const p of positions) {
    if (p.liquidity <= 0n) continue;
    const sIs0 = p.key.currency0.toLowerCase() === req;
    const sIs1 = p.key.currency1.toLowerCase() === req;
    if (!sIs0 && !sIs1) continue;
    const sAmount = sIs0 ? p.amount0 : p.amount1;
    const otherAmount = sIs0 ? p.amount1 : p.amount0;
    const haircut = args.haircutBps ?? withdrawHaircutBps(slip, p.key.fee);
    const otherInS = haircutOther(otherToStable(otherAmount, p.sqrtPriceX96, sIs0), haircut);
    // The drift margin applies to the WHOLE value, not just the swapped side: when the pool moves the
    // requested side of the position shrinks too, and that is what `amount` is denominated in.
    const valueInS = dampenForDrift(sAmount + otherInS, drift);
    ps.push({ salt: p.salt, poolId: poolIdOf(p.key), L: p.liquidity, sAmount, otherAmount, sIs0, otherZeroForOne: !sIs0, sqrtP: p.sqrtPriceX96, haircut, valueInS });
  }
  if (ps.length === 0) return { error: "No open position holds this stable." };
  ps.sort((a, b) => (a.valueInS < b.valueInS ? 1 : a.valueInS > b.valueInS ? -1 : 0));

  let remaining = amount;
  const pulls: WithdrawStep[] = [];
  const swaps: WithdrawSwap[] = [];
  for (const p of ps) {
    if (remaining <= 0n) break;
    if (p.valueInS <= 0n) continue;
    const take = remaining < p.valueInS ? remaining : p.valueInS;
    // No over-pull multiply: the haircut baked into valueInS is the margin. liq = ceil(take·L/valueInS),
    // which is exactly L when take == valueInS (full drain) and < L for a partial pull.
    let liq = ceilDiv(take * p.L, p.valueInS);
    if (liq > p.L) liq = p.L;
    if (liq === 0n) liq = 1n;
    pulls.push({ salt: p.salt, liquidityToPull: liq });
    // Buy the shortfall, don't sell the snapshot. An exact-INPUT leg sized to the other side this read
    // saw (`-freedOther`) sells exactly that much and no more: when the pool moves and the position
    // frees a little extra of the other side, the extra sits unsold and settles to idle as dust — and
    // it is precisely the balance that would have covered the requested side shrinking by the same
    // move. A real withdraw reverted on that, 51 bps of the request stranded in 2 387 units of USDC.
    // Exact OUTPUT (`amountSpecified > 0`, the form the manager's own comment prefers) instead buys
    // the requested currency this position still owes and spends whatever that costs, so drift in the
    // freed amounts stops mattering and the surplus dusts. The price limit still bounds the cost.
    // Size the buy against a requested side assumed to have shrunk by the drift margin, not against
    // the one this read saw. Dampening `amount` alone buys nothing here: a full drain cannot pull
    // more, so a smaller `take` shrinks this purchase one-for-one and the delivered total tracks it
    // down. Overbuying is what actually creates tolerance — `delivered − take = freedS·(drift − d)` —
    // and dampening is what makes the overbuy affordable out of the freed other side.
    const freedS = (p.sAmount * liq) / p.L; // amounts are linear in L at fixed price
    const freedSAssumed = dampenForDrift(freedS, drift);
    let needFromSwap = take > freedSAssumed ? take - freedSAssumed : 0n;
    // …but never more than the position's own freed other side can pay for. The margin above is
    // one-directional: it assumes value rotates OUT of the requested side. When the pool moves the
    // other way the requested side grows and the other side shrinks — faster than the price does,
    // since a concentrated position's composition is the leveraged quantity — and a buy fixed in
    // calldata then costs more of the other currency than `_pullLiquidity` freed. The manager does
    // not fail loudly there: `_settleManaged` nets the shortfall out of idle (the audit note at
    // BaseLPManager.sol:250 names that silence H-6), so the withdrawal would quietly convert idle at
    // a fee, or revert on the settle transfer when idle is short. Cap the buy at what the freed side
    // affords, haircut and margin included; the amount margin covers the delivery.
    const freedOther = (p.otherAmount * liq) / p.L;
    const affordable = dampenForDrift(haircutOther(otherToStable(freedOther, p.sqrtP, p.sIs0), p.haircut), drift);
    if (needFromSwap > affordable) needFromSwap = affordable;
    if (needFromSwap > 0n) {
      // Stays at `slip`. A previous pass widened it to `slip + drift` on the argument that the limit
      // is set off the PLAN-TIME price, so adverse movement eats it before the margin is ever spent —
      // true, but the cure was worse: `slip + drift` is 175 bps of sqrt, ~3.5% of price, and because
      // `AmountNotDelivered` only checks the swap's OUTPUT, a swap executed at the limit still
      // delivers `amount` while the extra cost comes silently out of the freed side and then idle.
      // That is a 3.5% sandwich window guarded by nothing. A crossed limit reverts the whole
      // withdrawal, which is a loud, free, retryable failure — the right side to fail on.
      const limit = p.sqrtP ? swapPriceLimit(p.sqrtP, p.otherZeroForOne, slip) : 0n;
      swaps.push({ poolId: p.poolId, zeroForOne: p.otherZeroForOne, amountSpecified: needFromSwap, sqrtPriceLimitX96: limit });
    }
    remaining -= take;
  }
  if (remaining > 0n) return { error: "Amount exceeds the withdrawable position value." };
  return { params: { recipient, requestedCurrency: requestedStable, amount, pulls, swaps } };
}

// Close ALL positions, delivering the `requestedStable`'s full position-side to `recipient` (no swaps);
// every other freed side settles to idle (then swept separately). For the "Withdraw all" action.
export function planCloseAll(args: {
  positions: readonly PositionView[];
  requestedStable: Address;
  recipient: Address;
  driftBps?: number;
}): { params?: WithdrawToParams; error?: string } {
  const { positions, requestedStable, recipient } = args;
  const req = requestedStable.toLowerCase();
  const pulls: WithdrawStep[] = [];
  let side = 0n;
  for (const p of positions) {
    if (p.liquidity <= 0n) continue;
    pulls.push({ salt: p.salt, liquidityToPull: p.liquidity });
    if (p.key.currency0.toLowerCase() === req) side += p.amount0;
    else if (p.key.currency1.toLowerCase() === req) side += p.amount1;
  }
  if (pulls.length === 0) return { error: "No open positions to close." };
  if (side === 0n) return { error: "No position holds the requested stable." };
  // Deliver a shade under the requested side this read saw, not all of it. There are no swaps here to
  // make up a shortfall and `liquidityToPull == liquidity` leaves no over-pull room, so `amount` is
  // exact against a figure that stops being true the moment the pool moves — the same
  // AmountNotDelivered the sized withdraw died on.
  //
  // What is held back does NOT come back in the same click, and the button's copy says so. The sweep
  // that follows a close-all is built from the same stale read and dampened for the same reason, so
  // the margin stays as idle on the manager until the next withdrawal. Sweeping it would mean naming a
  // figure nobody can know until the close has already mined, and that transfer reverting after a
  // successful close is a worse outcome than a remainder the user can see and collect.
  const amount = dampenForDrift(side, args.driftBps);
  if (amount === 0n) return { error: "Position value is too small to withdraw." };
  return { params: { recipient, requestedCurrency: requestedStable, amount, pulls, swaps: [] } };
}

// Deliverable value (in requested-stable raw units) of the given positions: the requested side at $1
// par + the other side converted at the live pool price (otherToStable) then discounted by the withdraw
// haircut. Mirrors planWithdrawPositions' valuation so Available / MAX reflect what can truly be withdrawn.
export function valueInRequested(positions: readonly PositionView[], requested: Address | undefined): bigint {
  if (!requested) return 0n;
  const req = requested.toLowerCase();
  let v = 0n;
  for (const p of positions) {
    const sIs0 = p.key.currency0.toLowerCase() === req;
    const sAmt = sIs0 ? p.amount0 : p.amount1;
    const otherAmt = sIs0 ? p.amount1 : p.amount0;
    // Same drift margin the planner sizes with, or MAX would offer an amount the plan then refuses.
    // …and the same per-pool haircut.
    v += dampenForDrift(sAmt + haircutOther(otherToStable(otherAmt, p.sqrtPriceX96, sIs0), withdrawHaircutBps(undefined, p.key.fee)));
  }
  return v;
}
