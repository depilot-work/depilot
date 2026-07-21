import { encodeAbiParameters, keccak256, type Hex } from "viem";
import type { PoolKey, PositionView } from "@/lib/types";
import { poolIdOf, getSqrtRatioAtTick, getLiquidityForAmounts, swapPriceLimit } from "./allocate";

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

// Client-side pre-check of VolatileLPManager's RangeMismatch rule: topping up an existing salt must
// reuse the SAME pool + range. True when the leg targets `pos`'s exact (pool, range).
export function rangeMatchesPosition(pos: PositionView, poolId: Hex, tickLower: number, tickUpper: number): boolean {
  return poolIdOf(pos.key).toLowerCase() === poolId.toLowerCase() && pos.tickLower === tickLower && pos.tickUpper === tickUpper;
}
