import type { Hex } from "viem";
import type { ManagerPool, PoolKey, PositionView } from "@/lib/types";
import { estimateSwapOut, planVolatileAllocLeg, type PreSwapRequest, type VolatileAllocLeg } from "./volatileAllocate";
import { getLiquidityForAmounts, getSqrtRatioAtTick } from "./allocate";
import { recenterPreSwap } from "./recenter";
import { sharesCurrency, slotOf } from "./currency";
import { COMPOSITION_DRIFT_BPS, DEFAULT_SLIPPAGE_BPS } from "./constants";

// VolatileLPManager.moveLiquidity param builder: free a position in one pool and re-deploy it in
// another, in one transaction.
//
// `recenter` already does free → swap → re-add atomically, but only inside one pool. This is the same
// shape across two, and the difference that matters for the planner is where the numbers come from:
// recenter re-adds from the freed deltas the contract itself measures, while a move goes through the
// ordinary allocate path, which sizes the add from `amount*Desired` supplied by the caller. So the
// caller has to predict what the position will free — and then be a little conservative about it.
//
// Predicting it means re-labelling it. The two pools are two different pairs, so "what the position
// frees" and "what the add may spend" are amounts of different tokens, and the crossing has to be made
// by address — see `freedForDestination`.

export type MoveParams = {
  fromSalt: Hex;
  liquidity: bigint;
  add: VolatileAllocLeg;
  /** Freed principal the destination pool does not trade, in the SOURCE pool's slots. */
  idle0: bigint;
  idle1: bigint;
  /**
   * The auto-balancing swap was cut to what the destination absorbs within the swap's price limit (and,
   * for an operator, the spot bound), so the new position is only partly rebalanced. Never set for a
   * caller-supplied `preSwap`, which is taken as given.
   */
  swapClamped: boolean;
};

export type MoveSource = Pick<PositionView, "salt" | "key" | "liquidity" | "amount0" | "amount1">;

export type MoveDestination = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  /** Live price of the DESTINATION pool: the pre-swap executes there, not in the source pool. */
  sqrtPriceX96: bigint;
  /** Override the deterministic (pool, range) salt to open a second position at the same range. */
  salt?: Hex;
  /** Active liquidity of the DESTINATION pool — bounds the balancing pre-swap. Absent ⇒ unbounded. */
  liquidity?: bigint;
  /** Oracle spot tolerance, for an OPERATOR move only. Absent ⇒ the owner's swap, which is not gated. */
  spotToleranceBps?: number;
  /** The reference that bound is measured from, so the budget counts where the pool already sits (R9). */
  spotReferenceTick?: number;
};

/**
 * The freed principal, re-labelled by the destination pool's slots.
 *
 * A `PoolKey` orders its currencies by address, so a token sitting in slot 1 of the source can be slot 0
 * of the destination — or absent from it. Carrying the amounts across by slot instead of by address is
 * what turned a move of 0.0011 ETH into a declared 5.6 million WBTC: the ratio still matched the
 * destination's price, so nothing downstream noticed, and the unlock died settling a currency the
 * manager holds none of.
 *
 * A currency the destination does not trade contributes nothing to the add. It is not lost: the unlock
 * leaves it as a positive delta, `_settleManaged` takes it onto the manager's balance, and the next
 * allocate (or an idle swap) picks it up. It is returned as `idle*` so the caller can say so.
 */
export function freedForDestination(
  source: PoolKey,
  freed0: bigint,
  freed1: bigint,
  dest: PoolKey,
): { amount0: bigint; amount1: bigint; idle0: bigint; idle1: bigint } {
  const slots = [slotOf(dest, source.currency0), slotOf(dest, source.currency1)] as const;
  const freed = [freed0, freed1] as const;
  let amount0 = 0n;
  let amount1 = 0n;
  for (let i = 0; i < 2; i++) {
    if (slots[i] === 0) amount0 += freed[i];
    else if (slots[i] === 1) amount1 += freed[i];
  }
  return {
    amount0,
    amount1,
    idle0: slots[0] === undefined ? freed0 : 0n,
    idle1: slots[1] === undefined ? freed1 : 0n,
  };
}

/**
 * How much of the freed principal to actually declare as the add.
 *
 * The freed amounts are the lens's valuation of the position at the live price, and the real amounts
 * the removal produces differ by rounding, by any price move between reading and mining, and by the
 * fees the removal realises alongside the principal. Declaring more than the manager ends up holding
 * makes the add owe more than it can settle and the whole unlock reverts; declaring less leaves the
 * difference sitting idle on the manager, which the next allocate picks up.
 *
 * Between a revert and a few basis points of idle, idle wins — so the declared amounts are shaded down,
 * by the composition-drift margin withdraw holds back for the same stale read (constants.ts). It used
 * to be the 50 bps slippage figure, which measures price; what moves under a stale plan is the mix of
 * the source position, and on a narrow range that moves several times faster (the audit's U8). A
 * short-shaded side does not revert here, it quietly settles out of idle (H-6) — or reverts when idle
 * is short.
 */
const shade = (v: bigint) => (v * (10_000n - BigInt(COMPOSITION_DRIFT_BPS))) / 10_000n;

/**
 * Why `planMove` refused. The UI and the MCP server word it differently — one knows the symbols, the
 * other talks to an agent — so the reason travels as a code, with a plain message as the fallback.
 *
 * `nothing-carried` is the one that reached the chain (task_132): a position gone out of range sits
 * entirely in one currency, and a destination that does not trade it would be entered with nothing.
 * The contract sizes the add from the declared amounts, gets zero liquidity, and reverts
 * `ZeroLiquidity` — the whole unlock with it, gas spent.
 */
export type MoveRefusal = "nothing-to-move" | "no-shared-currency" | "nothing-carried" | "swap-exceeds" | "zero-liquidity";

export class MoveRefused extends Error {
  constructor(
    readonly reason: MoveRefusal,
    message: string,
  ) {
    super(message);
    this.name = "MoveRefused";
  }
}

/**
 * Whether moving `held` (the position's current amounts, in the source's slots) into `dest` would
 * carry anything at all. False is the out-of-range case: all of the position is in the one currency the
 * destination does not trade.
 */
export function carriesInto(source: PoolKey, held: { amount0: bigint; amount1: bigint }, dest: PoolKey): boolean {
  const c = freedForDestination(source, held.amount0, held.amount1, dest);
  return c.amount0 > 0n || c.amount1 > 0n;
}

/**
 * Plan a move of `position` into `destination`.
 *
 * `liquidity` defaults to the whole position: a partial move is legitimate — the contract keeps the
 * source open — but "move this position" is the case that exists, and half a position in two pools
 * earns two sets of fees on half the depth each.
 */
export function planMove(
  position: MoveSource,
  destination: MoveDestination,
  opts: {
    liquidity?: bigint;
    slippageBps?: number;
    /** Omit with `autoBalance` to have the balancing swap computed; pass explicitly to override it. */
    preSwap?: PreSwapRequest;
    autoBalance?: boolean;
  } = {},
): MoveParams {
  const liquidity = opts.liquidity ?? position.liquidity;
  if (liquidity <= 0n) throw new MoveRefused("nothing-to-move", "Nothing to move: liquidity must be positive.");
  if (liquidity > position.liquidity) {
    throw new MoveRefused(
      "nothing-to-move",
      `Position ${position.salt} holds ${position.liquidity}, cannot move ${liquidity}.`,
    );
  }

  if (!sharesCurrency(position.key, destination.key)) {
    throw new MoveRefused("no-shared-currency", "The destination pool trades neither of this position's currencies.");
  }

  // A partial move frees that fraction of each side. Integer maths, floor — consistent with shading
  // the declared amounts down rather than up.
  const freed0 = (position.amount0 * liquidity) / position.liquidity;
  const freed1 = (position.amount1 * liquidity) / position.liquidity;

  // Everything past this line is in the DESTINATION's slots. The re-labelling has to happen before the
  // balancing swap is chosen: that swap answers "what does the destination range want", and asking it
  // with the source pool's amounts balances against a pair that is not being entered.
  const carried = freedForDestination(position.key, freed0, freed1, destination.key);
  if (carried.amount0 === 0n && carried.amount1 === 0n) {
    throw new MoveRefused(
      "nothing-carried",
      "The position currently holds only the currency the destination pool does not trade, so the move would re-deploy nothing.",
    );
  }

  let preSwap: PreSwapRequest | undefined = opts.preSwap;
  let swapClamped = false;
  if (!preSwap && opts.autoBalance) {
    // Priced against the DESTINATION pool, because that is where the swap runs and what its range
    // wants. Using the source pool's price here would balance for the range being left behind.
    const auto = recenterPreSwap(
      { amount0: carried.amount0, amount1: carried.amount1, sqrtPriceX96: destination.sqrtPriceX96 },
      destination.tickLower,
      destination.tickUpper,
      {
        poolLiquidity: destination.liquidity,
        spotToleranceBps: destination.spotToleranceBps,
        spotReferenceTick: destination.spotReferenceTick,
        // The swap the leg carries is bounded by `swapPriceLimit`, derived from the same slippage
        // figure; a pre-swap larger than that bound partially fills and the manager answers
        // SwapSlippage. Sizing it here is the difference between a smaller rebalance and a revert.
        priceLimitBps: opts.slippageBps ?? DEFAULT_SLIPPAGE_BPS,
      },
    );
    if (auto) {
      preSwap = { zeroForOne: auto.zeroForOne, swapAmountIn: auto.swapAmountIn };
      swapClamped = auto.clamped;
    }
  }

  // The add is sized from what the manager holds AFTER the pre-swap, not before it. The allocate path
  // takes `amount*Desired` at face value: leave them at the pre-swap figures and the sold side is
  // declared twice — once as itself and once as what it turned into.
  let desired0 = carried.amount0;
  let desired1 = carried.amount1;
  if (preSwap && preSwap.swapAmountIn > 0n) {
    const out = estimateSwapOut(
      destination.sqrtPriceX96,
      preSwap.zeroForOne,
      preSwap.swapAmountIn,
      destination.key.fee,
    );
    if (preSwap.zeroForOne) {
      desired0 -= preSwap.swapAmountIn;
      desired1 += out;
    } else {
      desired1 -= preSwap.swapAmountIn;
      desired0 += out;
    }
    if (desired0 < 0n || desired1 < 0n) {
      throw new MoveRefused("swap-exceeds", "The balancing swap is larger than the position frees on that side.");
    }
  }

  // The contract sizes L from these amounts at the live price and reverts `ZeroLiquidity` on zero. Besides
  // the nothing-carried case above, that is a carried side the chosen range cannot use — one-sided
  // range, the other side's currency, no balancing swap to convert it. Same answer: refuse here.
  const amount0Desired = shade(desired0);
  const amount1Desired = shade(desired1);
  const mintable = getLiquidityForAmounts(
    destination.sqrtPriceX96,
    getSqrtRatioAtTick(destination.tickLower),
    getSqrtRatioAtTick(destination.tickUpper),
    amount0Desired,
    amount1Desired,
  );
  if (mintable === 0n) {
    throw new MoveRefused(
      "zero-liquidity",
      "What this move carries cannot be added to the chosen range — it would mint zero liquidity. Widen or re-centre the range.",
    );
  }

  const add = planVolatileAllocLeg({
    key: destination.key,
    tickLower: destination.tickLower,
    tickUpper: destination.tickUpper,
    sqrtPriceX96: destination.sqrtPriceX96,
    amount0Desired,
    amount1Desired,
    slippageBps: opts.slippageBps,
    salt: destination.salt,
    preSwap,
    // The floor has to cover the price the swap leaves, not only spot — see VolatileAllocInput.
    poolLiquidity: destination.liquidity,
  });

  return { fromSalt: position.salt, liquidity, add, idle0: carried.idle0, idle1: carried.idle1, swapClamped };
}

/**
 * The pools a position may be moved into: the manager's own, minus the one it is already in, minus any
 * whose price could not be read, minus any that trades neither of the position's currencies.
 *
 * All three exclusions are the difference between an option and a revert. `moveLiquidity` can only name
 * a pool fixed into the manager at creation — the contract answers `UnknownPool` otherwise — and a
 * destination with no live price cannot be sized against, so the planner could not produce an add for
 * it. The third is the one this list used to offer: a move funds its add out of what the source frees
 * and nothing else, so a destination with no currency in common can only ever owe a token the manager
 * does not hold. Offering any of them would be offering a failure.
 */
export function moveDestinations(
  pools: readonly ManagerPool[] | undefined,
  source: PoolKey,
  poolId: (k: PoolKey) => string,
  /** The position's current amounts. Given, a pool it would carry nothing into is dropped too (task_132). */
  held?: { amount0: bigint; amount1: bigint },
): ManagerPool[] {
  const from = poolId(source).toLowerCase();
  return (pools ?? []).filter(
    (p) =>
      poolId(p.key).toLowerCase() !== from &&
      !!p.sqrtPriceX96 &&
      sharesCurrency(source, p.key) &&
      (!held || carriesInto(source, held, p.key)),
  );
}
