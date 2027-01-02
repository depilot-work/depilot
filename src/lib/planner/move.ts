import type { Address, Hex } from "viem";
import type { ManagerPool, PoolKey, PositionView } from "@/lib/types";
import { estimateSwapOut, guardPreSwap, planVolatileAllocLeg, type PreSwapRequest, type VolatileAllocLeg } from "./volatileAllocate";
import { getLiquidityForAmounts, getSqrtRatioAtTick, poolIdOf } from "./allocate";
import { recenterPreSwap } from "./recenter";
import { clampPreSwap, preSwapLimit } from "./spotGuard";
import { sameCurrency, sharesCurrency, slotOf } from "./currency";
import { COMPOSITION_DRIFT_BPS, DEFAULT_SLIPPAGE_BPS, DYNAMIC_FEE_FLAG } from "./constants";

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

/**
 * VolatileLPManager.BridgeSwap (task_058): one exact-in swap in another configured pool, run between
 * freeing the source and adding to the destination. Field names and order are the contract's.
 */
export type BridgeSwap = {
  poolId: Hex;
  zeroForOne: boolean;
  amountIn: bigint;
  priceLimit: bigint;
  minOut: bigint;
};

export type MoveParams = {
  fromSalt: Hex;
  liquidity: bigint;
  add: VolatileAllocLeg;
  /**
   * Present when the move needs one (the destination shares nothing with what the position frees) or
   * when it carries the side the destination does not trade instead of leaving it idle (task_336).
   * Its presence is what selects the four-argument `moveLiquidity` overload (see `moveCall`).
   */
  bridge?: BridgeSwap;
  /** The bridge pool's key, for display and for the operator's oracle check on it. */
  bridgeKey?: PoolKey;
  /** The bridge swap was cut to what its pool absorbs inside the price limit; more of the source stays idle. */
  bridgeClamped?: boolean;
  /**
   * Freed principal that does not reach the destination, in the SOURCE pool's slots: the side the
   * destination does not trade, or — through a bridge — the side not bridged plus what the bridge left.
   */
  idle0: bigint;
  idle1: bigint;
  /**
   * The auto-balancing swap was cut to what the destination absorbs within the swap's price limit (and,
   * for an operator, the spot bound), so the new position is only partly rebalanced. Never set for a
   * caller-supplied `preSwap`, which is taken as given.
   */
  swapClamped: boolean;
};

export type MoveSource = Pick<PositionView, "salt" | "key" | "liquidity" | "amount0" | "amount1"> &
  /** The SOURCE pool's price. Only a bridge needs it: to pick the side worth more when either could go. */
  Partial<Pick<PositionView, "sqrtPriceX96">>;

/** A pool a bridge swap may run in: one of the manager's own, with the live price the lens reported. */
export type BridgePool = Pick<ManagerPool, "key" | "sqrtPriceX96" | "liquidity">;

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
export type MoveRefusal =
  | "nothing-to-move"
  | "no-shared-currency"
  | "no-bridge-pool"
  | "nothing-carried"
  | "swap-exceeds"
  | "round-trip"
  | "zero-liquidity";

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

// ---- The bridge (task_058, task_060) ----
//
// When nothing the position frees is traded by the destination, a v2.2 manager can still make the move
// in one transaction: the four-argument `moveLiquidity` runs one exact-in swap in ANOTHER of its own
// pools between the pull and the add. ETH/ARB → USDC/USDT through a configured ETH/USDC pool is the case
// it was built for. Single hop, and only through a pool the owner fixed into the manager.
//
// Two operator rules from task_060 bound what that chain of swaps may look like, and the planner
// produces nothing that breaks either (the owner is exempt, but a plan that breaks them is never useful):
//
//   * a swap may not spend more of a currency than the manager holds plus what this operation freed
//     (`OperatorSwapExceedsHoldings`) — so the bridge sells at most what the source frees of that
//     currency, shaded like every other declared amount, and the destination's balancing swap sells at
//     most what the bridge bought (`swap-exceeds` below);
//   * a currency sold earlier in the operation may not be bought back (`OperatorSwapRoundTrip`) — the
//     bridge sells a currency the destination does not trade, so the destination's swap cannot buy it;
//     `roundTripCurrency` checks the finished chain anyway.

/** One route: sell `sell` (a source currency the destination lacks) for `buy` (a destination currency) in `pool`. */
export type BridgeRoute = { pool: BridgePool; sell: Address; buy: Address };

/**
 * Every single-hop route from a source currency the destination does not trade to one it does, through
 * the manager's own priced pools. A dynamic-fee pool is left out: its fee is not in the key, so neither
 * the swap's output nor its `minOut` could be sized.
 */
export function bridgeRoutes(source: PoolKey, dest: PoolKey, pools: readonly BridgePool[] | undefined): BridgeRoute[] {
  const routes: BridgeRoute[] = [];
  for (const pool of pools ?? []) {
    if (!pool.sqrtPriceX96 || pool.key.fee & DYNAMIC_FEE_FLAG) continue;
    for (const sell of [source.currency0, source.currency1]) {
      if (slotOf(dest, sell) !== undefined) continue;
      const at = slotOf(pool.key, sell);
      if (at === undefined) continue;
      const buy = at === 0 ? pool.key.currency1 : pool.key.currency0;
      if (slotOf(dest, buy) !== undefined) routes.push({ pool, sell, buy });
    }
  }
  return routes;
}

/**
 * The first currency in a chain of swaps that is bought after it was sold, or undefined — the
 * contract's `OperatorSwapRoundTrip` rule, evaluated in execution order.
 */
export function roundTripCurrency(swaps: readonly { sell: Address; buy: Address }[]): Address | undefined {
  const sold: Address[] = [];
  for (const s of swaps) {
    if (sold.some((c) => sameCurrency(c, s.buy))) return s.buy;
    sold.push(s.sell);
  }
  return undefined;
}

type PlannedBridge = { swap: BridgeSwap; key: PoolKey; route: BridgeRoute; clamped: boolean };

/**
 * Size the bridge on each route and keep the one that carries the most.
 *
 * The amount is the shaded freed balance of the sold currency (never more: ExceedsHoldings), cut to what
 * the bridge pool absorbs inside the swap's own price limit (past it the swap partially fills and the
 * manager answers SwapSlippage). "The most" is measured in the SOURCE pool's token1, so the two sides of
 * the position compare without an external price; with no source price the first route that moves
 * anything wins.
 */
function planBridge(
  position: MoveSource,
  freed0: bigint,
  freed1: bigint,
  routes: readonly BridgeRoute[],
  slippageBps: number,
  /** The liquidity this move pulls. A bridge in the SOURCE pool runs after the pull, against less depth. */
  pulled: bigint,
  /** Idle the manager already holds of a currency, which the bridge may sell too (task_337). */
  idleOf: (c: Address) => bigint = () => 0n,
): PlannedBridge | undefined {
  const srcPrice = position.sqrtPriceX96 ? (Number(position.sqrtPriceX96) / 2 ** 96) ** 2 : undefined;
  const sourceId = poolIdOf(position.key).toLowerCase();
  let best: PlannedBridge | undefined;
  let bestValue = 0;
  for (const route of routes) {
    const sellSlot = slotOf(position.key, route.sell);
    const freed = sellSlot === 0 ? freed0 : freed1;
    // task_337: idle of the sold currency goes with it. The contract's holdings bound counts the
    // manager's balance, not only what this operation freed (`_boundOperatorSwap`), and a stranded
    // WETH balance has no other way into an ETH pool. The balance is read exactly, so it is not shaded;
    // if it shrank since the read the swap reverts ExceedsHoldings, which the simulation reports.
    const wanted = shade(freed) + idleOf(route.sell);
    if (wanted <= 0n) continue;
    const { key, sqrtPriceX96 } = route.pool;
    // The source pool is a legitimate bridge (task_336: sell the WETH a WETH/USDC position frees for
    // USDC in that same pool, then enter ETH/USDC). But the swap runs after the pull, so the depth it
    // meets is the pool's minus what this move took out. Subtracting it even when the position is out
    // of range (where it is not part of the active liquidity) only makes the clamp more conservative.
    let liquidity = route.pool.liquidity;
    if (liquidity !== undefined && poolIdOf(key).toLowerCase() === sourceId) {
      liquidity = liquidity > pulled ? liquidity - pulled : 0n;
    }
    const zeroForOne = slotOf(key, route.sell) === 0;
    const limit = preSwapLimit({ liquidity, sqrtPriceX96: sqrtPriceX96!, zeroForOne, priceLimitBps: slippageBps });
    const { swapAmountIn: amountIn, clamped } = clampPreSwap(wanted, limit);
    if (amountIn <= 0n) continue;
    const guard = guardPreSwap({
      sqrtPriceX96: sqrtPriceX96!,
      feePips: key.fee,
      slippageBps,
      preSwap: { zeroForOne, swapAmountIn: amountIn },
    });
    if (guard.minAmountOut <= 0n) continue;
    const value = srcPrice === undefined ? 0 : sellSlot === 0 ? Number(amountIn) * srcPrice : Number(amountIn);
    if (best && (srcPrice === undefined || value <= bestValue)) continue;
    best = {
      swap: { poolId: poolIdOf(key), zeroForOne, amountIn, priceLimit: guard.swapPriceLimit, minOut: guard.minAmountOut },
      key,
      route,
      clamped,
    };
    bestValue = value;
  }
  return best;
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
    /**
     * Given only for a manager with the four-argument `moveLiquidity` (v2.2, see moveSupport.ts): the
     * pools a bridge may run in — the manager's own set. Used when the destination would otherwise
     * receive nothing, and to carry a side the destination does not trade instead of leaving it idle
     * (task_336); absent, the first is refused and the second stays idle, as before.
     */
    bridge?: {
      pools: readonly BridgePool[];
      /**
       * The manager's idle balances (task_337). A currency the destination does not trade is bridged
       * together with what the position frees of it, so a move also clears a balance stranded by an
       * earlier one. Absent ⇒ only the freed amount is bridged.
       */
      idle?: readonly { currency: Address; amount: bigint }[];
    };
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

  const shared = sharesCurrency(position.key, destination.key);
  if (!shared && !opts.bridge) {
    throw new MoveRefused("no-shared-currency", "The destination pool trades neither of this position's currencies.");
  }

  // A partial move frees that fraction of each side. Integer maths, floor — consistent with shading
  // the declared amounts down rather than up.
  const freed0 = (position.amount0 * liquidity) / position.liquidity;
  const freed1 = (position.amount1 * liquidity) / position.liquidity;
  const slippageBps = opts.slippageBps ?? DEFAULT_SLIPPAGE_BPS;

  // Everything past this line is in the DESTINATION's slots. The re-labelling has to happen before the
  // balancing swap is chosen: that swap answers "what does the destination range want", and asking it
  // with the source pool's amounts balances against a pair that is not being entered.
  const carried = freedForDestination(position.key, freed0, freed1, destination.key);
  const idleOf = (c: Address) =>
    opts.bridge?.idle?.find((i) => sameCurrency(i.currency, c) && slotOf(destination.key, c) === undefined)?.amount ?? 0n;
  // What is left of the sold currency after the bridge: the freed side plus the idle it swept, minus
  // its input — never below zero, and never more than the freed side (idle that was already there and
  // stays is not this move's doing).
  const takeFreed = (b: PlannedBridge) => {
    const slot = slotOf(position.key, b.route.sell);
    const freedSide = slot === 0 ? carried.idle0 : carried.idle1;
    let left = freedSide + idleOf(b.route.sell) - b.swap.amountIn;
    if (left < 0n) left = 0n;
    if (left > freedSide) left = freedSide;
    if (slot === 0) carried.idle0 = left;
    else carried.idle1 = left;
  };
  let bridge: PlannedBridge | undefined;
  if (carried.amount0 === 0n && carried.amount1 === 0n) {
    // Nothing the destination trades: no shared currency at all, or the position sits entirely in the
    // one it does not share (task_132). A v2.2 manager can still get there through a bridge.
    if (opts.bridge) {
      bridge = planBridge(position, freed0, freed1, bridgeRoutes(position.key, destination.key, opts.bridge.pools), slippageBps, liquidity, idleOf);
    }
    if (!bridge) {
      const why = opts.bridge
        ? " None of this manager's other pools connects a currency the position holds to one the destination trades, so there is nothing to bridge through either."
        : "";
      throw shared
        ? new MoveRefused(
            "nothing-carried",
            `The position currently holds only the currency the destination pool does not trade, so the move would re-deploy nothing.${why}`,
          )
        : new MoveRefused(
            "no-bridge-pool",
            `The destination pool trades neither of this position's currencies.${why}`,
          );
    }
    // What the bridge buys is declared at its `minOut`: the contract guarantees at least that much, and
    // declaring more than the manager ends up holding reverts the whole unlock (see `shade`). The rest
    // of the output stays on the manager as idle.
    const buySlot = slotOf(destination.key, bridge.route.buy)!;
    if (buySlot === 0) carried.amount0 = bridge.swap.minOut;
    else carried.amount1 = bridge.swap.minOut;
    takeFreed(bridge);
  } else if (
    opts.bridge &&
    (carried.idle0 > 0n || carried.idle1 > 0n || idleOf(position.key.currency0) > 0n || idleOf(position.key.currency1) > 0n)
  ) {
    // task_336. The destination shares one currency with the position, so that side re-deploys — and
    // the other side used to be dropped on the manager as idle. On a manager whose pools mix native ETH
    // and WETH that is a third of the capital stranded: WETH/USDC → ETH/USDC carries the USDC and leaves
    // the WETH, which no ETH pool can use and an operator cannot wrap. A v2.2 manager can convert it in
    // the same transaction: bridge the unshared side into a currency the destination trades (here WETH
    // → USDC, in the source pool itself), and let the destination's balancing swap do the rest. Where no
    // route exists the side stays idle, as before — the move is still valid, only partial.
    const b = planBridge(position, freed0, freed1, bridgeRoutes(position.key, destination.key, opts.bridge.pools), slippageBps, liquidity, idleOf);
    if (b) {
      bridge = b;
      const buySlot = slotOf(destination.key, b.route.buy)!;
      if (buySlot === 0) carried.amount0 += b.swap.minOut;
      else carried.amount1 += b.swap.minOut;
      takeFreed(b);
    }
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
        priceLimitBps: slippageBps,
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
    // task_060: an operator may not buy back a currency the operation already sold. The bridge sells
    // a currency the destination does not trade, so this cannot fire for a route `bridgeRoutes` picked;
    // it is here so that no future route choice can produce one.
    if (bridge) {
      const sell = preSwap.zeroForOne ? destination.key.currency0 : destination.key.currency1;
      const buy = preSwap.zeroForOne ? destination.key.currency1 : destination.key.currency0;
      const back = roundTripCurrency([{ sell: bridge.route.sell, buy: bridge.route.buy }, { sell, buy }]);
      if (back) {
        throw new MoveRefused(
          "round-trip",
          `The balancing swap would buy back ${back}, which the bridge sold earlier in the same operation; an operator's move is refused for that (OperatorSwapRoundTrip).`,
        );
      }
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

  return {
    fromSalt: position.salt,
    liquidity,
    add,
    ...(bridge ? { bridge: bridge.swap, bridgeKey: bridge.key, bridgeClamped: bridge.clamped } : {}),
    idle0: carried.idle0,
    idle1: carried.idle1,
    swapClamped,
  };
}

/**
 * The `moveLiquidity` arguments for a plan: the three-argument form when there is no bridge — the only
 * one a v2.1 manager has — and the four-argument overload when there is. viem picks the overload by the
 * number of arguments.
 */
export function moveCall(
  params: Pick<MoveParams, "fromSalt" | "liquidity" | "add" | "bridge">,
): readonly [Hex, bigint, VolatileAllocLeg] | readonly [Hex, bigint, VolatileAllocLeg, BridgeSwap] {
  return params.bridge
    ? ([params.fromSalt, params.liquidity, params.add, params.bridge] as const)
    : ([params.fromSalt, params.liquidity, params.add] as const);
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
  /**
   * The manager has the bridge overload (v2.2): a pool it carries nothing into directly stays a
   * destination when one of the manager's other pools connects a currency the position holds to it.
   */
  opts: { bridge?: boolean } = {},
): ManagerPool[] {
  const from = poolId(source).toLowerCase();
  const direct = (p: ManagerPool) => sharesCurrency(source, p.key) && (!held || carriesInto(source, held, p.key));
  const bridged = (p: ManagerPool) =>
    !!opts.bridge &&
    bridgeRoutes(source, p.key, pools).some((r) => {
      if (!held) return true;
      return (slotOf(source, r.sell) === 0 ? held.amount0 : held.amount1) > 0n;
    });
  return (pools ?? []).filter(
    (p) => poolId(p.key).toLowerCase() !== from && !!p.sqrtPriceX96 && (direct(p) || bridged(p)),
  );
}

/**
 * Whether a move of `held` into `dest` would leave a side idle that a bridge could carry instead
 * (task_336): the position holds a currency the destination does not trade. The bridge overload is
 * worth reading for then, even when the shared side makes the move possible without it.
 */
export function leavesUnsharedSide(source: PoolKey, held: { amount0: bigint; amount1: bigint }, dest: PoolKey): boolean {
  const c = freedForDestination(source, held.amount0, held.amount1, dest);
  return c.idle0 > 0n || c.idle1 > 0n;
}

/** Whether reaching `dest` from `source` takes a bridge, given what the position holds now. */
export function needsBridge(source: PoolKey, held: { amount0: bigint; amount1: bigint }, dest: PoolKey): boolean {
  return !carriesInto(source, held, dest);
}
