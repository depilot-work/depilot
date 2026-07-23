import { encodeAbiParameters, formatUnits, keccak256, parseUnits, type Hex } from "viem";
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

// ---- Single-USD row sizing (mirrors Stable's buildAllocLeg, but priced) ----
// Volatile pairs aren't $1-par, so a USD budget is split into HALF-VALUE per side using live USD prices,
// then, if idle is short on one side, the other side is pre-swapped in-pool to fund it (the stable
// short-side heuristic, value-corrected). Returns null until a USD amount and both token prices are known.

// parseUnits needs a bounded decimal string.
function trimDec(s: string): string {
  const [i, f = ""] = s.split(".");
  return f ? `${i}.${f.slice(0, 6)}` : i;
}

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
  const need0 = parseUnits(trimDec((half / p.price0).toString()), p.dec0);
  const need1 = parseUnits(trimDec((half / p.price1).toString()), p.dec1);
  const lp0 = (need0 * 97n) / 100n; // LP at 97% to leave a settle buffer
  const lp1 = (need1 * 97n) / 100n;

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
  let preSwap: VolatileAllocInput["preSwap"];
  if (val1 + EPS < half && val0 > half + EPS) {
    // token1 short → swap surplus token0 into token1, covering the deficit (capped by the surplus).
    zeroForOne = true;
    swapUsd = Math.min(half - val1, val0 - half);
    swapAmountIn = parseUnits(trimDec((swapUsd / p.price0).toString()), p.dec0);
    preSwap = { zeroForOne, swapAmountIn };
  } else if (val0 + EPS < half && val1 > half + EPS) {
    // token0 short → swap surplus token1 into token0.
    zeroForOne = false;
    swapUsd = Math.min(half - val0, val1 - half);
    swapAmountIn = parseUnits(trimDec((swapUsd / p.price1).toString()), p.dec1);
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
  let used0: bigint;
  let used1: bigint;
  if (swapAmountIn === 0n) {
    used0 = lp0;
    used1 = lp1;
  } else if (zeroForOne) {
    used0 = swapAmountIn + lp0; // surplus side: swap input + its own LP
    used1 = p.idle1; // deficit side: all its idle is consumed (swap output covers the rest)
  } else {
    used1 = swapAmountIn + lp1;
    used0 = p.idle0;
  }
  return { leg, swapUsd, swapShort: swapUsd > 0 ? (zeroForOne ? p.sym1 : p.sym0) : "", used0, used1, lp0, lp1 };
}

// Client-side pre-check of VolatileLPManager's RangeMismatch rule: topping up an existing salt must
// reuse the SAME pool + range. True when the leg targets `pos`'s exact (pool, range).
export function rangeMatchesPosition(pos: PositionView, poolId: Hex, tickLower: number, tickUpper: number): boolean {
  return poolIdOf(pos.key).toLowerCase() === poolId.toLowerCase() && pos.tickLower === tickLower && pos.tickUpper === tickUpper;
}
