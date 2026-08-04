import { encodeAbiParameters, formatUnits, keccak256, type Hex } from "viem";
import type { PoolKey, PositionView } from "@/lib/types";
import { poolIdOf, getSqrtRatioAtTick, getLiquidityForAmounts, swapPriceLimit } from "./allocate";
import { usdToUnits } from "./units";

// VolatileLPManager.allocate leg builder. Unlike Stable's AllocLeg (poolId-keyed, fixed pool range),
// a volatile leg carries a caller-chosen `salt`, a PER-CALL `tickLower`/`tickUpper`, and a `minAmountOut`
// floor on the optional balancing pre-swap. Reuses the shared TickMath toolkit for sizing.

export type VolatileAllocLeg = {
  poolId: Hex;
  salt: Hex;
  tickLower: number;
  tickUpper: number;
  zeroForOne: boolean;
  swapAmountIn: bigint;
  swapPriceLimit: bigint;
  minAmountOut: bigint;
  amount0Desired: bigint;
  amount1Desired: bigint;
  minLiquidity: bigint;
};

const Q96 = 1n << 96n;
const SALT_ABI = [{ type: "bytes32" }, { type: "int24" }, { type: "int24" }] as const;

// The LP sits at 97% of each target half, leaving 3% as a settle buffer. Named because the row's
// "can this side actually be funded?" test has to measure against the same number.
const LP_NUM = 97n;
const LP_DEN = 100n;
const LP_FACTOR = Number(LP_NUM) / Number(LP_DEN);

// Deterministic salt for a (pool, range): keccak256(abi.encode(poolId, tickLower, tickUpper)). Same
// pool+range → same salt, so an allocate at an existing (pool, range) tops up that position on-chain
// (matching VolatileLPManager._addLiquidityV's merge). Open a distinct position at the same range with
// an explicit override salt.
export function saltForRange(poolId: Hex, tickLower: number, tickUpper: number): Hex {
  return keccak256(encodeAbiParameters(SALT_ABI, [poolId, tickLower, tickUpper]));
}

// Approx exact-in swap output at the live price, minus the pool fee (spot; ignores price impact). Used
// only to floor `minAmountOut`, so under-estimating is the safe direction.
export function estimateSwapOut(sqrtPriceX96: bigint, zeroForOne: boolean, amountIn: bigint, feePips: number): bigint {
  if (amountIn <= 0n || sqrtPriceX96 <= 0n) return 0n;
  const afterFee = (amountIn * BigInt(1_000_000 - feePips)) / 1_000_000n;
  const priceX192 = sqrtPriceX96 * sqrtPriceX96; // token1-per-token0 (raw) · 2^192
  // zeroForOne: in token0 → out token1 = in · price ; else out token0 = in / price
  return zeroForOne ? (afterFee * priceX192) / (Q96 * Q96) : (afterFee * Q96 * Q96) / priceX192;
}

export type VolatileAllocInput = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint; // live pool price (StateView.getSlot0)
  amount0Desired: bigint;
  amount1Desired: bigint;
  slippageBps?: number; // minLiquidity/minAmountOut floor; default 50 bps
  salt?: Hex; // default saltForRange (top-up semantics); override to open a second same-range position
  preSwap?: { zeroForOne: boolean; swapAmountIn: bigint; minAmountOut?: bigint };
};

// Build one VolatileAllocLeg. `minLiquidity` = estimated L at the live price × (1 − slippage). When a
// balancing pre-swap is requested, `swapPriceLimit` and `minAmountOut` are derived from the live price
// and slippage (an explicit `minAmountOut` overrides the estimate).
export function planVolatileAllocLeg(p: VolatileAllocInput): VolatileAllocLeg {
  const poolId = poolIdOf(p.key);
  const slip = p.slippageBps ?? 50;
  const sqrtA = getSqrtRatioAtTick(p.tickLower);
  const sqrtB = getSqrtRatioAtTick(p.tickUpper);
  const est = getLiquidityForAmounts(p.sqrtPriceX96, sqrtA, sqrtB, p.amount0Desired, p.amount1Desired);
  const minLiquidity = (est * (10_000n - BigInt(slip))) / 10_000n;

  let zeroForOne = false;
  let swapAmountIn = 0n;
  let priceLimit = 0n;
  let minAmountOut = 0n;
  if (p.preSwap && p.preSwap.swapAmountIn > 0n) {
    zeroForOne = p.preSwap.zeroForOne;
    swapAmountIn = p.preSwap.swapAmountIn;
    priceLimit = swapPriceLimit(p.sqrtPriceX96, zeroForOne, slip);
    const out = estimateSwapOut(p.sqrtPriceX96, zeroForOne, swapAmountIn, p.key.fee);
    minAmountOut = p.preSwap.minAmountOut ?? (out * (10_000n - BigInt(slip))) / 10_000n;
  }

  return {
    poolId,
    salt: p.salt ?? saltForRange(poolId, p.tickLower, p.tickUpper),
    tickLower: p.tickLower,
    tickUpper: p.tickUpper,
    zeroForOne,
    swapAmountIn,
    swapPriceLimit: priceLimit,
    minAmountOut,
    amount0Desired: p.amount0Desired,
    amount1Desired: p.amount1Desired,
    minLiquidity,
  };
}

// ---- Single-USD row sizing (mirrors Stable's buildAllocLeg, but priced) ----
// Volatile pairs aren't $1-par, so a USD budget is split into HALF-VALUE per side using live USD prices,
// then, if idle is short on one side, the other side is pre-swapped in-pool to fund it (the stable
// short-side heuristic, value-corrected). Returns null until a USD amount and both token prices are known.

export type VolatileRowInput = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint; // 0n when no price source (minLiquidity/limit then left 0)
  usd: number; // total USD to deploy into this pool
  dec0: number;
  dec1: number;
  sym0: string;
  sym1: string;
  price0?: number; // USD per whole token0 (undefined ⇒ can't size)
  price1?: number;
  // This row's SLICE of the manager's idle, not the whole balance. Pools share token buckets, so
  // handing every row the full idle makes each of them believe it owns all of it: two rows on the
  // same token both take the no-pre-swap branch, both draw their half, and the batch overspends —
  // which is exactly what the `over` guard used to catch after Optimize. `splitIdleAcrossRows`
  // (./idleBudget) hands out disjoint slices; a lone row still gets the entire balance.
  idle0: bigint;
  idle1: bigint;
  slippageBps?: number; // default 50
  salt?: Hex;
};

export type VolatileRowResult = {
  leg: VolatileAllocLeg;
  swapUsd: number; // USD value of the balancing pre-swap (0 when balanced)
  swapShort: string; // symbol the pre-swap produces
  used0: bigint; // total currency0 the leg consumes (LP side + pre-swap input if zeroForOne)
  used1: bigint;
  lp0: bigint;
  lp1: bigint;
};

export function buildVolatileAllocRow(p: VolatileRowInput): VolatileRowResult | null {
  if (p.usd <= 0 || !p.price0 || !p.price1) return null;
  const half = p.usd / 2;
  const need0 = usdToUnits(half, p.price0, p.dec0);
  const need1 = usdToUnits(half, p.price1, p.dec1);
  const lp0 = (need0 * LP_NUM) / LP_DEN; // LP at 97% to leave a settle buffer
  const lp1 = (need1 * LP_NUM) / LP_DEN;

  // Balancing pre-swap. Value each idle side (USD) against the target half. When one side has less than
  // half and the other has a surplus, swap the surplus side's excess into the short side to rebalance —
  // NOT only when a side is fully empty. This is what lets MAX (deploy ~all idle value) work for a mixed
  // idle balance (e.g. mostly USDC with a little ETH), where each side alone is short of the half.
  const val0 = p.price0 * Number(formatUnits(p.idle0, p.dec0));
  const val1 = p.price1 * Number(formatUnits(p.idle1, p.dec1));
  const EPS = 1e-9;

  let zeroForOne = false;
  let swapAmountIn = 0n;
  let swapUsd = 0;
  // The swap is capped by what the surplus side actually holds, so a row whose two sides are worth
  // less than `usd` stays short. Measured against the LP need rather than the full half: the 3%
  // settle buffer is there to absorb exactly this, and a slice can only ever hit its target to within
  // one base unit of the token (a microdollar for a 6-decimal one), which is rounding, not a shortfall.
  // The swap arrives net of the pool fee, so the short side is credited with what it will RECEIVE —
  // on a 1% pool, counting the gross input here would clear the check by more than minLiquidity's
  // whole tolerance.
  const swapNet = (usd: number) => usd * (1 - p.key.fee / 1e6);
  let underfunded = false;
  let preSwap: VolatileAllocInput["preSwap"];
  if (val1 + EPS < half && val0 > half + EPS) {
    // token1 short → swap surplus token0 into token1, covering the deficit (capped by the surplus).
    zeroForOne = true;
    swapUsd = Math.min(half - val1, val0 - half);
    underfunded = val1 + swapNet(swapUsd) + EPS < LP_FACTOR * half;
    swapAmountIn = usdToUnits(swapUsd, p.price0, p.dec0);
    preSwap = { zeroForOne, swapAmountIn };
  } else if (val0 + EPS < half && val1 > half + EPS) {
    // token0 short → swap surplus token1 into token0.
    zeroForOne = false;
    swapUsd = Math.min(half - val0, val1 - half);
    underfunded = val0 + swapNet(swapUsd) + EPS < LP_FACTOR * half;
    swapAmountIn = usdToUnits(swapUsd, p.price1, p.dec1);
    preSwap = { zeroForOne, swapAmountIn };
  }

  const leg = planVolatileAllocLeg({
    key: p.key,
    tickLower: p.tickLower,
    tickUpper: p.tickUpper,
    sqrtPriceX96: p.sqrtPriceX96,
    amount0Desired: lp0,
    amount1Desired: lp1,
    slippageBps: p.slippageBps,
    salt: p.salt,
    preSwap,
  });
  // Idle consumed per side. No swap: each side pays its own LP (both sides had ≥ half). With a
  // rebalancing swap, the SURPLUS side pays its LP plus the swap input, and the DEFICIT side contributes
  // all of its idle (the swap output tops it up to the LP need).
  //
  // Unless the capped swap leaves the deficit side short of its LP need. Then the leg mints under
  // `minLiquidity` and the transaction reverts — so book the honest need instead of "all of idle" and
  // let the batch's overspend guard say so before the wallet does.
  let used0: bigint;
  let used1: bigint;
  if (swapAmountIn === 0n) {
    used0 = lp0;
    used1 = lp1;
  } else if (zeroForOne) {
    used0 = swapAmountIn + lp0; // surplus side: swap input + its own LP
    used1 = underfunded ? lp1 : p.idle1; // deficit side: all its idle (swap output covers the rest)
  } else {
    used1 = swapAmountIn + lp1;
    used0 = underfunded ? lp0 : p.idle0;
  }
  return { leg, swapUsd, swapShort: swapUsd > 0 ? (zeroForOne ? p.sym1 : p.sym0) : "", used0, used1, lp0, lp1 };
}

// Client-side pre-check of VolatileLPManager's RangeMismatch rule: topping up an existing salt must
// reuse the SAME pool + range. True when the leg targets `pos`'s exact (pool, range).
export function rangeMatchesPosition(pos: PositionView, poolId: Hex, tickLower: number, tickUpper: number): boolean {
  return poolIdOf(pos.key).toLowerCase() === poolId.toLowerCase() && pos.tickLower === tickLower && pos.tickUpper === tickUpper;
}

/**
 * The open position an "open new" row at this (pool, range) would land on top of, if any.
 *
 * The manager decides open-vs-top-up by salt alone, and an open-new row derives its salt from the
 * range — so a range that already has a position normally tops it up with no help from the UI. That
 * breaks after a `recenter`, which repoints a position's range while keeping its ORIGINAL salt: the
 * position then occupies a range whose derived salt belongs to nobody, and allocating there opens a
 * second position on the same band. One position split in two costs gas on every later operation and
 * splits its fee history for good.
 *
 * Matching on pool + range instead of on the salt is what closes that: the caller adopts the returned
 * position's salt, and the row becomes a genuine top-up. The first match wins — two open positions on
 * one range is the state this exists to stop creating, and when it already exists (see task_049) the
 * batch can only address one of them anyway.
 */
export function positionOnRange(
  positions: readonly PositionView[] | undefined,
  poolId: Hex,
  tickLower: number,
  tickUpper: number,
): PositionView | undefined {
  return positions?.find((p) => p.liquidity > 0n && rangeMatchesPosition(p, poolId, tickLower, tickUpper));
}
