import { encodeAbiParameters, formatUnits, keccak256, type Hex } from "viem";
import type { PoolKey, PositionView } from "@/lib/types";
import {
  poolIdOf,
  getSqrtRatioAtTick,
  getLiquidityForAmounts,
  getAmountsForLiquidity,
  rangeShare0,
  sqrtPriceAfterSwap,
} from "./allocate";
import { minLiquidityForPriceBand, swapPriceLimit } from "./priceBand";
import { usdToUnits } from "./units";
import { clampPreSwap, preSwapLimit } from "./spotGuard";
import { DEFAULT_SLIPPAGE_BPS } from "./constants";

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

export type PreSwapRequest = { zeroForOne: boolean; swapAmountIn: bigint; minAmountOut?: bigint };

export type PreSwapGuard = { zeroForOne: boolean; swapAmountIn: bigint; swapPriceLimit: bigint; minAmountOut: bigint };

/**
 * The guard fields a pre-swap carries on chain: `swapPriceLimit` from the live price and the slippage
 * figure (applied to √P, see priceBand.ts), and `minAmountOut` as the spot estimate less the same
 * figure unless the caller pins one. Zeroed when there is no swap. The volatile allocate leg and
 * recenter used to spell this block out word for word (the audit's M3); a Stable leg takes the limit
 * and has no `minAmountOut` field to put the rest in.
 */
export function guardPreSwap(p: {
  sqrtPriceX96: bigint;
  feePips: number;
  slippageBps: number;
  preSwap?: PreSwapRequest;
}): PreSwapGuard {
  if (!p.preSwap || p.preSwap.swapAmountIn <= 0n) return { zeroForOne: false, swapAmountIn: 0n, swapPriceLimit: 0n, minAmountOut: 0n };
  const { zeroForOne, swapAmountIn } = p.preSwap;
  const out = estimateSwapOut(p.sqrtPriceX96, zeroForOne, swapAmountIn, p.feePips);
  return {
    zeroForOne,
    swapAmountIn,
    swapPriceLimit: swapPriceLimit(p.sqrtPriceX96, zeroForOne, p.slippageBps),
    minAmountOut: p.preSwap.minAmountOut ?? (out * (10_000n - BigInt(p.slippageBps))) / 10_000n,
  };
}

/**
 * Where a pre-swap of `swapAmountIn` leaves the price, by the single-tick identity — net of the pool
 * fee, since the fee never reaches the curve. The spot price when there is no swap or no liquidity read.
 */
export function sqrtPriceAfterPreSwap(
  sqrtPriceX96: bigint,
  poolLiquidity: bigint | undefined,
  feePips: number,
  preSwap: { zeroForOne: boolean; swapAmountIn: bigint } | undefined,
): bigint {
  if (!preSwap || preSwap.swapAmountIn <= 0n || !poolLiquidity || poolLiquidity <= 0n || sqrtPriceX96 <= 0n) return sqrtPriceX96;
  const net = (preSwap.swapAmountIn * BigInt(1_000_000 - feePips)) / 1_000_000n;
  return sqrtPriceAfterSwap(sqrtPriceX96, poolLiquidity, preSwap.zeroForOne, net);
}

export type VolatileAllocInput = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint; // live pool price (StateView.getSlot0)
  amount0Desired: bigint;
  amount1Desired: bigint;
  slippageBps?: number; // price tolerance for the add, the swap limit and minAmountOut; default DEFAULT_SLIPPAGE_BPS
  salt?: Hex; // default saltForRange (top-up semantics); override to open a second same-range position
  preSwap?: PreSwapRequest;
  // The price the add is expected to see once the pre-swap has moved it. The contract sizes L at the
  // post-swap price, so amounts aimed there mint less at spot; the floor takes the lower of the two
  // estimates so a well-aimed leg is not refused for the aim.
  sqrtPriceAtAdd?: bigint;
  // The pool's active liquidity. Given and `sqrtPriceAtAdd` absent, the leg works the aim out itself
  // from its own pre-swap. Move and MCP allocate used to pass neither, so their floor was measured only
  // around spot while the swap took the price up to ~1.8× the tolerance away — and a move into a thin
  // pool reverted MinLiquidityNotMet on its own swap, with no outside trade at all (the audit's R3).
  poolLiquidity?: bigint;
};

// Build one VolatileAllocLeg. `minLiquidity` is what the declared amounts still mint if the price moves
// by `slippageBps` from the live price or from the post-swap aim (see minLiquidityForPriceBand). When a
// balancing pre-swap is requested, `swapPriceLimit` and `minAmountOut` are derived from the live price
// and slippage (an explicit `minAmountOut` overrides the estimate).
export function planVolatileAllocLeg(p: VolatileAllocInput): VolatileAllocLeg {
  const poolId = poolIdOf(p.key);
  const slip = p.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  const sqrtA = getSqrtRatioAtTick(p.tickLower);
  const sqrtB = getSqrtRatioAtTick(p.tickUpper);
  const estAt = (sq: bigint) => getLiquidityForAmounts(sq, sqrtA, sqrtB, p.amount0Desired, p.amount1Desired);
  // The floor can only drop by adding the aim: it is the least over both bands, and the aim is where
  // the leg's own swap — already bounded by `swapPriceLimit` — takes the price.
  const atAdd = p.sqrtPriceAtAdd ?? sqrtPriceAfterPreSwap(p.sqrtPriceX96, p.poolLiquidity, p.key.fee, p.preSwap);
  const prices = atAdd && atAdd !== p.sqrtPriceX96 ? [p.sqrtPriceX96, atAdd] : [p.sqrtPriceX96];
  const minLiquidity = minLiquidityForPriceBand(estAt, prices, slip);
  const { zeroForOne, swapAmountIn, swapPriceLimit: priceLimit, minAmountOut } = guardPreSwap({
    sqrtPriceX96: p.sqrtPriceX96,
    feePips: p.key.fee,
    slippageBps: slip,
    preSwap: p.preSwap,
  });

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
// A USD budget is split between the two sides in the proportion the RANGE demands at the pool price
// (`rangeShare0`), not half/half — the add mints `min(L0, L1)`, so any other split strands the surplus
// side as idle (task_124). If idle is short on one side, the other side is pre-swapped in-pool to fund
// it, and since that swap moves the price the add will see, the proportion is re-aimed at the
// post-swap price. Returns null until a USD amount and both token prices are known.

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
  slippageBps?: number; // default DEFAULT_SLIPPAGE_BPS
  salt?: Hex;
  // The pool's active liquidity (StateView.getLiquidity). With it the row predicts where its own
  // pre-swap leaves the price and aims the deposit there; without it the aim is the spot price.
  poolLiquidity?: bigint;
  // The oracle's spot tolerance, for an OPERATOR's row only (the owner is not gated). An operator's add
  // is checked against the reference at the price its own pre-swap leaves, so a swap larger than the
  // pool can absorb within this bound reverts `SpotPriceOutOfBounds` — the same cap recenter applies
  // (task_133). Absent ⇒ only the swap's own price limit bounds it, which it does for everyone.
  spotToleranceBps?: number;
  // The oracle reference the spot bound is measured from (unrounded tick). With it the budget counts
  // where the pool already sits against it (the audit's R9); without it, the blind half-tolerance.
  spotReferenceTick?: number;
};

export type VolatileRowResult = {
  leg: VolatileAllocLeg;
  swapUsd: number; // USD value of the balancing pre-swap (0 when balanced)
  swapShort: string; // symbol the pre-swap produces
  used0: bigint; // total currency0 the leg consumes (LP side + pre-swap input if zeroForOne)
  used1: bigint;
  // What the position actually receives: the amounts of ONE liquidity figure at the price the add will
  // see, so L0 = L1 and nothing the planner shows is handed back to idle. Also the leg's amounts.
  lp0: bigint;
  lp1: bigint;
  lpUsd: number; // USD value of lp0 + lp1 at the feed prices — what the row reports as deployed
  share0: number; // value share of token0 the range demands at the add price
  // The pre-swap was cut to what its price limit (and, for an operator, the spot guard) tolerates, so
  // the row deploys less than asked and the short side stays short. Not an error — repeating the
  // allocate rebalances the rest.
  swapClamped: boolean;
};

export function buildVolatileAllocRow(p: VolatileRowInput): VolatileRowResult | null {
  if (p.usd <= 0 || !p.price0 || !p.price1) return null;
  const price0 = p.price0;
  const price1 = p.price1;
  const sqrtA = getSqrtRatioAtTick(p.tickLower);
  const sqrtB = getSqrtRatioAtTick(p.tickUpper);
  // No live price ⇒ nothing to shape against; half/half is the least-wrong guess (and the leg then
  // carries no minLiquidity floor either).
  const shareAt = (sq: bigint) => (sq > 0n ? rangeShare0(sq, sqrtA, sqrtB) : 0.5);

  const val0 = price0 * Number(formatUnits(p.idle0, p.dec0));
  const val1 = price1 * Number(formatUnits(p.idle1, p.dec1));
  const EPS = 1e-9;
  // The swap arrives net of the pool fee, so the short side is credited with what it will RECEIVE —
  // on a 1% pool, counting the gross input here would clear the check by more than minLiquidity's
  // whole tolerance.
  const swapNet = (usd: number) => usd * (1 - p.key.fee / 1e6);

  // Balancing pre-swap for a given proportion. Value each idle side (USD) against its target. When one
  // side has less than its target and the other has a surplus, swap the surplus side's excess into the
  // short side — NOT only when a side is fully empty. This is what lets MAX (deploy ~all idle value)
  // work for a mixed idle balance (e.g. mostly USDC with a little ETH), where each side alone is short.
  //
  // The swap is capped by what the surplus side actually holds, so a row whose two sides are worth
  // less than `usd` stays short. Measured against the LP need rather than the full target: the 3%
  // settle buffer is there to absorb exactly this, and a slice can only ever hit its target to within
  // one base unit of the token (a microdollar for a 6-decimal one), which is rounding, not a shortfall.
  const balance = (share0: number) => {
    const t0 = p.usd * share0;
    const t1 = p.usd - t0;
    if (val1 + EPS < t1 && val0 > t0 + EPS) {
      // token1 short → swap surplus token0 into token1, covering the deficit (capped by the surplus).
      const swapUsd = Math.min(t1 - val1, val0 - t0);
      return {
        t0,
        t1,
        zeroForOne: true,
        swapUsd,
        swapAmountIn: usdToUnits(swapUsd, price0, p.dec0),
        underfunded: val1 + swapNet(swapUsd) + EPS < LP_FACTOR * t1,
      };
    }
    if (val0 + EPS < t0 && val1 > t1 + EPS) {
      // token0 short → swap surplus token1 into token0.
      const swapUsd = Math.min(t0 - val0, val1 - t1);
      return {
        t0,
        t1,
        zeroForOne: false,
        swapUsd,
        swapAmountIn: usdToUnits(swapUsd, price1, p.dec1),
        underfunded: val0 + swapNet(swapUsd) + EPS < LP_FACTOR * t0,
      };
    }
    return { t0, t1, zeroForOne: false, swapUsd: 0, swapAmountIn: 0n, underfunded: false };
  };

  // The contract sizes L at the price AFTER the pre-swap, and the swap always pushes toward the side it
  // buys — which raises that side's share, the wrong way. Re-aim a few times at the predicted post-swap
  // price; the swap is small against the pool, so this settles in one or two passes.
  let sqrtAdd = p.sqrtPriceX96;
  let bal = balance(shareAt(sqrtAdd));
  const liq = p.poolLiquidity ?? 0n;
  for (let i = 0; i < 3 && liq > 0n && p.sqrtPriceX96 > 0n; i++) {
    const next = sqrtPriceAfterPreSwap(p.sqrtPriceX96, liq, p.key.fee, bal);
    if (next === sqrtAdd) break;
    sqrtAdd = next;
    bal = balance(shareAt(sqrtAdd));
  }
  let { swapAmountIn, swapUsd, underfunded } = bal;
  const { zeroForOne } = bal;

  // The swap is bounded by its own price limit for everyone, and an operator's also by what the
  // oracle's spot guard tolerates after it (see spotToleranceBps). The owner used to be bounded by
  // nothing: in a thin pool the balancing swap moved the price 170-340 bps against a ~100 bps limit and
  // every such allocate reverted SwapSlippage (the audit's R4). Cut it, re-aim at the price the smaller
  // swap leaves, and let the short side's LP shrink to what it will actually hold — sizing it from the
  // uncut swap would mint under minLiquidity.
  const limit =
    swapAmountIn > 0n
      ? preSwapLimit({
          liquidity: liq,
          sqrtPriceX96: p.sqrtPriceX96,
          zeroForOne,
          priceLimitBps: p.slippageBps ?? DEFAULT_SLIPPAGE_BPS,
          spotToleranceBps: p.spotToleranceBps,
          spotReferenceTick: p.spotReferenceTick,
        })
      : undefined;
  const clamp = clampPreSwap(swapAmountIn, limit);
  if (clamp.clamped) {
    swapAmountIn = clamp.swapAmountIn;
    const [inPrice, inDec] = zeroForOne ? [price0, p.dec0] : [price1, p.dec1];
    swapUsd = inPrice * Number(formatUnits(swapAmountIn, inDec));
    underfunded = true;
    sqrtAdd = sqrtPriceAfterPreSwap(p.sqrtPriceX96, liq, p.key.fee, { zeroForOne, swapAmountIn });
  }
  const share0 = shareAt(sqrtAdd);

  // LP at 97% of each target to leave a settle buffer, then both sides re-derived from ONE liquidity
  // figure at the add price. The feed price and the pool price never agree exactly (0.6% on the
  // transaction behind task_124), so the two targets imply slightly different L; taking the smaller
  // keeps every side inside its slice, and the amounts the leg carries are the ones the pool takes.
  let cap0 = (usdToUnits(bal.t0, price0, p.dec0) * LP_NUM) / LP_DEN;
  let cap1 = (usdToUnits(bal.t1, price1, p.dec1) * LP_NUM) / LP_DEN;
  if (clamp.clamped) {
    // The short side holds its own idle plus what the cut swap delivers, and no more.
    const held = (val: number, price: number, dec: number) => (usdToUnits(val + swapNet(swapUsd), price, dec) * LP_NUM) / LP_DEN;
    if (zeroForOne) cap1 = cap1 < held(val1, price1, p.dec1) ? cap1 : held(val1, price1, p.dec1);
    else cap0 = cap0 < held(val0, price0, p.dec0) ? cap0 : held(val0, price0, p.dec0);
  }
  let lp0 = cap0;
  let lp1 = cap1;
  if (sqrtAdd > 0n) {
    const L = getLiquidityForAmounts(sqrtAdd, sqrtA, sqrtB, cap0, cap1);
    ({ amount0: lp0, amount1: lp1 } = getAmountsForLiquidity(sqrtAdd, sqrtA, sqrtB, L));
  }
  const preSwap: VolatileAllocInput["preSwap"] = swapAmountIn > 0n ? { zeroForOne, swapAmountIn } : undefined;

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
    sqrtPriceAtAdd: sqrtAdd,
  });
  // Idle consumed per side. No swap: each side pays its own LP (both sides held their target). With a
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
  const lpUsd = price0 * Number(formatUnits(lp0, p.dec0)) + price1 * Number(formatUnits(lp1, p.dec1));
  return {
    leg,
    swapUsd,
    swapShort: swapUsd > 0 ? (zeroForOne ? p.sym1 : p.sym0) : "",
    used0,
    used1,
    lp0,
    lp1,
    lpUsd,
    share0,
    swapClamped: clamp.clamped,
  };
}

// Client-side pre-check of VolatileLPManager's RangeMismatch rule: topping up an existing salt must
// reuse the SAME pool + range. True when the leg targets `pos`'s exact (pool, range).
export function rangeMatchesPosition(pos: PositionView, poolId: Hex, tickLower: number, tickUpper: number): boolean {
  return poolIdOf(pos.key).toLowerCase() === poolId.toLowerCase() && pos.tickLower === tickLower && pos.tickUpper === tickUpper;
}

/**
 * How much two tick ranges are the same band: |intersection| / |union|. 0 when disjoint, 1 when equal.
 */
export function rangeOverlap(aLower: number, aUpper: number, bLower: number, bUpper: number): number {
  const inter = Math.min(aUpper, bUpper) - Math.max(aLower, bLower);
  if (inter <= 0) return 0;
  const union = Math.max(aUpper, bUpper) - Math.min(aLower, bLower);
  return union > 0 ? inter / union : 0;
}

// Two bands this alike are the same position in every sense that matters — the difference is the
// seed centre having moved by a tick spacing, not a change of strategy. Well clear of a genuinely
// different width: on ETH/USDC 0.3% the manager's ±4530 and ±6000 bands overlap 0.76.
const SAME_BAND = 0.9;

/**
 * The open position an "open new" row at this (pool, range) should top up instead of sitting beside.
 *
 * The manager decides open-vs-top-up by salt alone, and an open-new row derives its salt from the
 * range — so a range that already has a position normally tops it up with no help from the UI. That
 * breaks after a `recenter`, which repoints a position's range while keeping its ORIGINAL salt: the
 * position then occupies a range whose derived salt belongs to nobody, and allocating there opens a
 * second position on the same band. One position split in two costs gas on every later operation and
 * splits its fee history for good.
 *
 * How close counts depends on how the range was arrived at:
 *
 * - `exact` — the operator typed these ticks in Advanced. Honour them; only an exact match adopts.
 * - `consolidate` — the caller has no range control at all (Lite mode). A second band in one pool
 *   cannot be an intention there, because there is no way to express one, so the live position wins
 *   whatever the overlap. Needs `tick`: "live" means the position contains the current price, since a
 *   top-up of an out-of-range position cannot be two-sided and a fresh centred band is the right
 *   answer. This is the case a real allocate got wrong — a ±4530 position against a ±6000 seed
 *   overlaps 0.755, under the threshold, and a near-duplicate was opened beside it.
 * - otherwise — an auto-seeded band with a range control available. It is not a request for those
 *   exact ticks (`rangeAroundTick` centres on `round(tick/spacing) · spacing`, so a fraction of a
 *   percent of price slides the band a whole spacing and exact matching would open a 99%-overlapping
 *   twin), but a genuinely different width is a genuinely different position. {@link SAME_BAND}.
 *
 * The caller must take the returned position's ticks as well as its salt — the manager reverts
 * `RangeMismatch` on a top-up that moves the range.
 */
export function positionOnRange(
  positions: readonly PositionView[] | undefined,
  poolId: Hex,
  tickLower: number,
  tickUpper: number,
  opts: { exact?: boolean; consolidate?: boolean; tick?: number } = {},
): PositionView | undefined {
  const open = positions?.filter((p) => p.liquidity > 0n && poolIdOf(p.key).toLowerCase() === poolId.toLowerCase()) ?? [];
  const exact = open.find((p) => p.tickLower === tickLower && p.tickUpper === tickUpper);
  if (exact || opts.exact) return exact;
  const floor = opts.consolidate ? 0 : SAME_BAND;
  const eligible =
    opts.consolidate && opts.tick !== undefined
      ? open.filter((p) => opts.tick! >= p.tickLower && opts.tick! < p.tickUpper)
      : opts.consolidate
        ? [] // consolidating without a live price would adopt a position the row cannot top up
        : open;
  return eligible.reduce<{ p?: PositionView; o: number }>((best, p) => {
    const o = rangeOverlap(p.tickLower, p.tickUpper, tickLower, tickUpper);
    return o > 0 && o >= floor && o > best.o ? { p, o } : best;
  }, { o: 0 }).p;
}

/**
 * A salt free to open a NEW position at this range — normally `saltForRange`, which is what makes an
 * allocate into an occupied band merge with what is there.
 *
 * It is not always free. `recenter` keeps a position's salt and moves its range, so `saltForRange(R)`
 * can be live at some other range R′ — and the manager answers a top-up that moves the range with
 * `RangeMismatch`, reverting the whole batch, every other pool's leg included. (Callers reach this
 * only when {@link positionOnRange} found nothing, so a collision here always means a different
 * range.) Re-derive until the salt is unclaimed: the operator asked to open at this range, and a
 * stale hash collision is no reason to refuse.
 */
export function freeSaltForRange(
  positions: readonly PositionView[] | undefined,
  poolId: Hex,
  tickLower: number,
  tickUpper: number,
): Hex {
  const taken = new Set((positions ?? []).filter((p) => p.liquidity > 0n).map((p) => p.salt.toLowerCase()));
  let salt = saltForRange(poolId, tickLower, tickUpper);
  // Bounded for form's sake — one rehash has already left every live salt behind.
  for (let i = 0; taken.has(salt.toLowerCase()) && i < 32; i++) {
    salt = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [salt, BigInt(i)]));
  }
  return salt;
}
