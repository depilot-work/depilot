import { encodeAbiParameters, keccak256, type Hex } from "viem";
import type { PoolKey, PositionView } from "@/lib/types";
import { minLiquidityForPriceBand, swapPriceLimit } from "./priceBand";
import { DEFAULT_STABLE_FLOOR_BPS } from "./constants";

// Client-side liquidity math, ported from Uniswap v4 TickMath + LiquidityAmounts, so the
// allocate form can size `minLiquidity` (the on-chain slippage floor) from the user's desired
// amounts and the live pool price. amount{0,1}Desired bound the spend; owed <= desired.

const Q96 = 1n << 96n;
const MAX_UINT256 = (1n << 256n) - 1n;

// PoolId = keccak256(abi.encode(PoolKey)) — must match V4's `key.toId()`.
const POOLKEY_ABI = [
  {
    type: "tuple",
    components: [
      { name: "currency0", type: "address" },
      { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickSpacing", type: "int24" },
      { name: "hooks", type: "address" },
    ],
  },
] as const;

export function poolIdOf(key: PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(POOLKEY_ABI, [
      {
        currency0: key.currency0,
        currency1: key.currency1,
        fee: key.fee,
        tickSpacing: key.tickSpacing,
        hooks: key.hooks,
      },
    ]),
  );
}

// TickMath.getSqrtRatioAtTick — exact bigint port.
export function getSqrtRatioAtTick(tick: number): bigint {
  const absTick = BigInt(tick < 0 ? -tick : tick);
  let ratio =
    (absTick & 0x1n) !== 0n
      ? 0xfffcb933bd6fad37aa2d162d1a594001n
      : 0x100000000000000000000000000000000n;
  const m = (bit: bigint, c: bigint) => {
    if ((absTick & bit) !== 0n) ratio = (ratio * c) >> 128n;
  };
  m(0x2n, 0xfff97272373d413259a46990580e213an);
  m(0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn);
  m(0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n);
  m(0x10n, 0xffcb9843d60f6159c9db58835c926644n);
  m(0x20n, 0xff973b41fa98c081472e6896dfb254c0n);
  m(0x40n, 0xff2ea16466c96a3843ec78b326b52861n);
  m(0x80n, 0xfe5dee046a99a2a811c461f1969c3053n);
  m(0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n);
  m(0x200n, 0xf987a7253ac413176f2b074cf7815e54n);
  m(0x400n, 0xf3392b0822b70005940c7a398e4b70f3n);
  m(0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n);
  m(0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n);
  m(0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n);
  m(0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n);
  m(0x8000n, 0x31be135f97d08fd981231505542fcfa6n);
  m(0x10000n, 0x09aa508b5b7a84e1c677de54f3e99bc9n);
  m(0x20000n, 0x005d6af8dedb81196699c329225ee604n);
  m(0x40000n, 0x002216e584f5fa1ea926041bedfe98n);
  m(0x80000n, 0x0048a170391f7dc42444e8fa2n);

  if (tick > 0) ratio = MAX_UINT256 / ratio;
  // sqrtPriceX96 = ratio >> 32, rounding up.
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

const MAX_TICK = 887272;

/**
 * TickMath.getTickAtSqrtPrice: the greatest tick whose sqrt ratio is ≤ `sqrtPriceX96` — what the pool
 * itself stores as `slot0.tick`. The float `log₁.₀₀₀₁` alone lands one tick low on about half of the
 * exact tick boundaries (the audit's M9), so it only seeds the search and the exact bigint
 * `getSqrtRatioAtTick` settles it; the seed is never more than a tick off, so this is two or three
 * evaluations, not a bisection. Callers guard `sqrtPriceX96 > 0`.
 */
export function getTickAtSqrtRatio(sqrtPriceX96: bigint): number {
  const seed = Math.floor((2 * Math.log(Number(sqrtPriceX96) / 2 ** 96)) / Math.log(1.0001));
  let t = Number.isFinite(seed) ? Math.max(-MAX_TICK, Math.min(MAX_TICK, seed)) : 0;
  while (t > -MAX_TICK && getSqrtRatioAtTick(t) > sqrtPriceX96) t--;
  while (t < MAX_TICK && getSqrtRatioAtTick(t + 1) <= sqrtPriceX96) t++;
  return t;
}

function getLiquidityForAmount0(sqrtA: bigint, sqrtB: bigint, amount0: bigint): bigint {
  if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
  if (sqrtB === sqrtA) return 0n;
  const intermediate = (sqrtA * sqrtB) / Q96;
  return (amount0 * intermediate) / (sqrtB - sqrtA);
}

function getLiquidityForAmount1(sqrtA: bigint, sqrtB: bigint, amount1: bigint): bigint {
  if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
  if (sqrtB === sqrtA) return 0n;
  return (amount1 * Q96) / (sqrtB - sqrtA);
}

// LiquidityAmounts.getLiquidityForAmounts.
export function getLiquidityForAmounts(
  sqrtP: bigint,
  sqrtA: bigint,
  sqrtB: bigint,
  amount0: bigint,
  amount1: bigint,
): bigint {
  if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
  if (sqrtP <= sqrtA) return getLiquidityForAmount0(sqrtA, sqrtB, amount0);
  if (sqrtP < sqrtB) {
    const l0 = getLiquidityForAmount0(sqrtP, sqrtB, amount0);
    const l1 = getLiquidityForAmount1(sqrtA, sqrtP, amount1);
    return l0 < l1 ? l0 : l1;
  }
  return getLiquidityForAmount1(sqrtA, sqrtB, amount1);
}

// LiquidityAmounts.getAmountsForLiquidity — what a position of liquidity `L` at [sqrtA, sqrtB] holds
// at price sqrtP. Rounds down, like the library: this is what the leg deploys, never more.
export function getAmountsForLiquidity(
  sqrtP: bigint,
  sqrtA: bigint,
  sqrtB: bigint,
  L: bigint,
): { amount0: bigint; amount1: bigint } {
  if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
  const amount0For = (lo: bigint, hi: bigint) => (lo >= hi ? 0n : (L * Q96 * (hi - lo)) / hi / lo);
  const amount1For = (lo: bigint, hi: bigint) => (lo >= hi ? 0n : (L * (hi - lo)) / Q96);
  if (sqrtP <= sqrtA) return { amount0: amount0For(sqrtA, sqrtB), amount1: 0n };
  if (sqrtP < sqrtB) return { amount0: amount0For(sqrtP, sqrtB), amount1: amount1For(sqrtA, sqrtP) };
  return { amount0: 0n, amount1: amount1For(sqrtA, sqrtB) };
}

/**
 * The share of a deposit's VALUE that has to be token0 for the range [sqrtA, sqrtB] at price sqrtP,
 * measured at that same pool price. 1 below the range (all token0), 0 above it (all token1).
 *
 * A two-sided add takes `min(L0, L1)`, so a deposit split in any other proportion mints on the scarce
 * side and hands the surplus of the other back to idle. Half/half is right at exactly one point — the
 * range's geometric middle; at $1872 in a $1550–$2006 band it is 27/73, and a 50/50 split put a third
 * of the budget into LP and left the rest as an unasked-for spot position (task_124).
 *
 * Per unit of liquidity: amount0 = (b − p)/(p·b), amount1 = p − a (sqrt prices), and token0 is worth
 * p² token1, so value0 : value1 = (b − p)·p/b : (p − a). Floats are plenty — this is a ratio that
 * sizes USD figures, and the leg's amounts are re-derived in bigint from one L afterwards.
 */
export function rangeShare0(sqrtP: bigint, sqrtA: bigint, sqrtB: bigint): number {
  if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
  if (sqrtP <= sqrtA) return 1;
  if (sqrtP >= sqrtB) return 0;
  const p = Number(sqrtP) / 2 ** 96;
  const a = Number(sqrtA) / 2 ** 96;
  const b = Number(sqrtB) / 2 ** 96;
  const v0 = ((b - p) * p) / b;
  const v1 = p - a;
  // Rounded to 1e-9: float noise leaves the middle of a symmetric band at 0.4999999999998, and the
  // floor in `usdToUnits` then shaves a base unit off a figure that is exactly half.
  return Math.round((v0 / (v0 + v1)) * 1e9) / 1e9;
}

/**
 * Where an exact-in swap of `amountInNet` (already net of the pool fee) leaves the price, assuming
 * the whole swap fills inside the active tick at liquidity `L`. Tick crossings are ignored, so this
 * is an estimate — good for the pre-swaps a row plans, which are small against the pool, and used
 * only to aim the deposit's proportion at the price the add will actually see. Mirrors SqrtPriceMath's
 * getNextSqrtPriceFromInput.
 */
export function sqrtPriceAfterSwap(sqrtP: bigint, L: bigint, zeroForOne: boolean, amountInNet: bigint): bigint {
  if (L <= 0n || amountInNet <= 0n || sqrtP <= 0n) return sqrtP;
  if (zeroForOne) {
    // token0 in, price down: √P' = L·√P / (L + Δx·√P/Q96)
    const num = L * Q96 * sqrtP;
    return num / (L * Q96 + amountInNet * sqrtP);
  }
  // token1 in, price up: √P' = √P + Δy·Q96/L
  return sqrtP + (amountInNet * Q96) / L;
}

export type AllocLeg = {
  poolId: Hex;
  zeroForOne: boolean;
  swapAmountIn: bigint;
  swapPriceLimit: bigint;
  amount0Desired: bigint;
  amount1Desired: bigint;
  minLiquidity: bigint;
};

export type PlanInput = {
  key: PoolKey;
  // The range the position will be opened at. Optional because a caller may not have read the stable
  // manager's fixed range (`rangeOf` / `UniLens.stableRanges`; the dApp reads it only off an open
  // position, see planner/rangeGuard.ts): with no range there is nothing to estimate the minted
  // liquidity against, so the floor below is left at zero rather than derived from a guessed range.
  tickLower?: number;
  tickUpper?: number;
  sqrtPriceX96: bigint; // live pool price (StateView.getSlot0, or the lens's PoolInfo)
  amount0Desired: bigint;
  amount1Desired: bigint;
  // Price tolerance of the floor: L at the live price ± this many bps of price. Its own figure, not the
  // swap slippage — see DEFAULT_STABLE_FLOOR_BPS (the default) for why it has to be much tighter.
  floorBps?: number;
};

// Estimated liquidity for the desired amounts at the live price. Undefined range ⇒ 0n: the amount of
// liquidity a deposit mints depends entirely on where the bounds sit relative to the price, so
// without them there is no estimate to make. Note this used to be reached *accidentally* — the range
// arrived as 0/0, making sqrtA === sqrtB, and getLiquidityForAmount0/1 return 0n on equal bounds.
export function estimateLiquidity(p: PlanInput): bigint {
  if (p.tickLower === undefined || p.tickUpper === undefined) return 0n;
  const sqrtA = getSqrtRatioAtTick(p.tickLower);
  const sqrtB = getSqrtRatioAtTick(p.tickUpper);
  return getLiquidityForAmounts(p.sqrtPriceX96, sqrtA, sqrtB, p.amount0Desired, p.amount1Desired);
}

// The swap limit lives with the other two readings of the slippage figure (priceBand.ts, the audit's M2);
// re-exported because half the planner already imports it from here.
export { swapPriceLimit };

// Build a no-pre-swap AllocLeg with minLiquidity sized from slippage. Pre-swap fields are left
// zero; Advanced mode can set zeroForOne/swapAmountIn/swapPriceLimit on the returned leg.
// With an unknown range `est` is 0n and so is the floor — the leg then carries no slippage
// protection at all, which the row states explicitly rather than leaving the user to assume.
//
// The floor is what the amounts still mint `slippageBps` of PRICE either side of the live price — the
// same band the volatile leg has had since task_133. It used to be "L × (1 − slippage)", and a stable
// band is narrow enough that L is levered ~100× on price: on ±100 ticks one tick of drift cost ~1 % of L,
// so every top-up and reinvest into a known range reverted MinLiquidityNotMet on routine USDC/USDT
// noise (the audit's R2). The band is `floorBps`, not the swap slippage: for the owner this floor is
// the add's only price guard, and 50 bps of price was room for a sandwich (DEFAULT_STABLE_FLOOR_BPS).
export function planAllocLeg(p: PlanInput): AllocLeg {
  const bps = p.floorBps ?? DEFAULT_STABLE_FLOOR_BPS;
  const minLiquidity = minLiquidityForPriceBand((sq) => estimateLiquidity({ ...p, sqrtPriceX96: sq }), [p.sqrtPriceX96], bps);
  return {
    poolId: poolIdOf(p.key),
    zeroForOne: false,
    swapAmountIn: 0n,
    swapPriceLimit: 0n,
    amount0Desired: p.amount0Desired,
    amount1Desired: p.amount1Desired,
    minLiquidity,
  };
}

// Build a no-pre-swap reinvest leg for a position's accrued fees. `reinvest` compounds the fees minus
// the protocol cut, sized on-chain from the realized deltas; the leg's amount{0,1}Desired are ignored
// on-chain but feed `planAllocLeg`'s `minLiquidity` floor — so we estimate from the net (post-cut)
// fee amounts at the live price. Pre-swap fields stay zero (no rebalancing swap).
export function planReinvestLeg(
  p: Pick<PositionView, "key" | "tickLower" | "tickUpper" | "sqrtPriceX96" | "fees0" | "fees1">,
  protocolFeeBps: number,
  floorBps = DEFAULT_STABLE_FLOOR_BPS,
): AllocLeg {
  const cut = 10_000n - BigInt(protocolFeeBps);
  return planAllocLeg({
    key: p.key,
    tickLower: p.tickLower,
    tickUpper: p.tickUpper,
    sqrtPriceX96: p.sqrtPriceX96,
    amount0Desired: (p.fees0 * cut) / 10_000n,
    amount1Desired: (p.fees1 * cut) / 10_000n,
    floorBps,
  });
}
