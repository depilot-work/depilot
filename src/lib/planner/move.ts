import type { Hex } from "viem";
import type { ManagerPool, PoolKey, PositionView } from "@/lib/types";
import { estimateSwapOut, planVolatileAllocLeg, type VolatileAllocLeg } from "./volatileAllocate";
import { recenterPreSwap } from "./recenter";

// VolatileLPManager.moveLiquidity param builder: free a position in one pool and re-deploy it in
// another, in one transaction.
//
// `recenter` already does free → swap → re-add atomically, but only inside one pool. This is the same
// shape across two, and the difference that matters for the planner is where the numbers come from:
// recenter re-adds from the freed deltas the contract itself measures, while a move goes through the
// ordinary allocate path, which sizes the add from `amount*Desired` supplied by the caller. So the
// caller has to predict what the position will free — and then be a little conservative about it.

export type MoveParams = {
  fromSalt: Hex;
  liquidity: bigint;
  add: VolatileAllocLeg;
};

export type MoveSource = Pick<PositionView, "salt" | "liquidity" | "amount0" | "amount1">;

export type MoveDestination = {
  key: PoolKey;
  tickLower: number;
  tickUpper: number;
  /** Live price of the DESTINATION pool: the pre-swap executes there, not in the source pool. */
  sqrtPriceX96: bigint;
  /** Override the deterministic (pool, range) salt to open a second position at the same range. */
  salt?: Hex;
};

/**
 * How much of the freed principal to actually declare as the add.
 *
 * The freed amounts are the lens's valuation of the position at the live price, and the real amounts
 * the removal produces differ by rounding, by any price move between reading and mining, and by the
 * fees the removal realises alongside the principal. Declaring more than the manager ends up holding
 * makes the add owe more than it can settle and the whole unlock reverts; declaring less leaves the
 * difference sitting idle on the manager, which the next allocate picks up.
 *
 * Between a revert and a few basis points of idle, idle wins — so the declared amounts are shaded down.
 * 50 bps, the same figure the other planners use for slippage floors.
 */
const FREED_MARGIN_BPS = 50n;

const shade = (v: bigint) => (v * (10_000n - FREED_MARGIN_BPS)) / 10_000n;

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
    preSwap?: { zeroForOne: boolean; swapAmountIn: bigint; minAmountOut?: bigint };
    autoBalance?: boolean;
  } = {},
): MoveParams {
  const liquidity = opts.liquidity ?? position.liquidity;
  if (liquidity <= 0n) throw new Error("Nothing to move: liquidity must be positive.");
  if (liquidity > position.liquidity) {
    throw new Error(`Position ${position.salt} holds ${position.liquidity}, cannot move ${liquidity}.`);
  }

  // A partial move frees that fraction of each side. Integer maths, floor — consistent with shading
  // the declared amounts down rather than up.
  const freed0 = (position.amount0 * liquidity) / position.liquidity;
  const freed1 = (position.amount1 * liquidity) / position.liquidity;

  let preSwap = opts.preSwap;
  if (!preSwap && opts.autoBalance) {
    // Priced against the DESTINATION pool, because that is where the swap runs and what its range
    // wants. Using the source pool's price here would balance for the range being left behind.
    preSwap = recenterPreSwap(
      { amount0: freed0, amount1: freed1, sqrtPriceX96: destination.sqrtPriceX96 },
      destination.tickLower,
      destination.tickUpper,
    );
  }

  // The add is sized from what the manager holds AFTER the pre-swap, not before it. The allocate path
  // takes `amount*Desired` at face value: leave them at the pre-swap figures and the sold side is
  // declared twice — once as itself and once as what it turned into.
  let desired0 = freed0;
  let desired1 = freed1;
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
      throw new Error("The balancing swap is larger than the position frees on that side.");
    }
  }

  const add = planVolatileAllocLeg({
    key: destination.key,
    tickLower: destination.tickLower,
    tickUpper: destination.tickUpper,
    sqrtPriceX96: destination.sqrtPriceX96,
    amount0Desired: shade(desired0),
    amount1Desired: shade(desired1),
    slippageBps: opts.slippageBps,
    salt: destination.salt,
    preSwap,
  });

  return { fromSalt: position.salt, liquidity, add };
}

/**
 * The pools a position may be moved into: the manager's own, minus the one it is already in, minus any
 * whose price could not be read.
 *
 * Both exclusions are the difference between an option and a revert. `moveLiquidity` can only name a
 * pool fixed into the manager at creation — the contract answers `UnknownPool` otherwise — and a
 * destination with no live price cannot be sized against, so the planner could not produce an add for
 * it. Offering either would be offering a failure.
 */
export function moveDestinations(
  pools: readonly ManagerPool[] | undefined,
  source: PoolKey,
  poolId: (k: PoolKey) => string,
): ManagerPool[] {
  const from = poolId(source).toLowerCase();
  return (pools ?? []).filter((p) => poolId(p.key).toLowerCase() !== from && !!p.sqrtPriceX96);
}
