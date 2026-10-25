import type { Hex } from "viem";
import { recenterPreSwap } from "@/lib/planner/recenter";
import type { ChainRuntime } from "./runtime.js";
import type { CandidateSpec } from "./engine.decide.js";

// A candidate becomes a proposal through the MCP's own Writer (task_202): the same planner, policy,
// oracle guard and simulation as `propose_*`. Nothing here builds calldata. What comes back is an
// intent the Writer can execute — it expires in `intentTtlBlocks`, which is why a candidate (a spec)
// rather than an intent is what a brain picks and what crosses process boundaries.

export type Proposed = { intentId: Hex; op: string; estimatedGas?: unknown; summary?: unknown; warnings?: unknown };

/** The op name the Writer's execute expects for this action. */
export const opOf = (action: CandidateSpec["action"]) => (action === "allocate_idle" ? "allocate" : action === "claim" ? "claim_fees" : action);

/**
 * Amounts an allocate should name AFTER the balancing swap: the side sold loses `swapAmountIn`, the
 * side bought gains what that buys at the current price less the pool fee and a 0.5% cushion — naming
 * more than the swap yields would make the add try to settle a balance the manager does not hold.
 */
export function postSwapAmounts(
  amount0: bigint,
  amount1: bigint,
  sqrtPriceX96: bigint,
  feePips: number,
  swap: { zeroForOne: boolean; swapAmountIn: bigint } | undefined,
): { amount0: bigint; amount1: bigint } {
  if (!swap || swap.swapAmountIn === 0n) return { amount0, amount1 };
  const keep = 1_000_000n - BigInt(feePips) - 5_000n;
  const Q192 = 1n << 192n;
  const p = sqrtPriceX96 * sqrtPriceX96; // price × 2^192, token1 per token0
  if (swap.zeroForOne) {
    const out = (((swap.swapAmountIn * p) / Q192) * keep) / 1_000_000n;
    return { amount0: amount0 - swap.swapAmountIn, amount1: amount1 + out };
  }
  const out = (((swap.swapAmountIn * Q192) / p) * keep) / 1_000_000n;
  return { amount0: amount0 + out, amount1: amount1 - swap.swapAmountIn };
}

export async function proposeCandidate(rt: ChainRuntime, spec: CandidateSpec): Promise<Proposed> {
  const w = rt.writer;
  switch (spec.action) {
    case "recenter":
      return (await w.proposeRecenter({
        manager: spec.manager,
        salt: spec.salt,
        newTickLower: spec.tickLower,
        newTickUpper: spec.tickUpper,
        autoBalance: true,
      })) as Proposed;
    case "reinvest":
      return (await w.proposeReinvest({ manager: spec.manager, salt: spec.salt })) as Proposed;
    case "claim":
      return (await w.proposeClaimFees({ manager: spec.manager, salt: spec.salt })) as Proposed;
    case "allocate_idle": {
      const price = await rt.reader.poolPrice(spec.key);
      const ref = await rt.reader.oracleReference(spec.manager, spec.key).catch(() => undefined);
      const a0 = BigInt(spec.amount0);
      const a1 = BigInt(spec.amount1);
      const swap = recenterPreSwap({ amount0: a0, amount1: a1, sqrtPriceX96: price.sqrtPriceX96 }, spec.tickLower, spec.tickUpper, {
        poolLiquidity: price.liquidity,
        priceLimitBps: rt.chain.policy.defaultSlippageBps,
        spotToleranceBps: ref?.maxSpotDeviationBps,
        spotReferenceTick: ref?.tickExact ?? ref?.tick,
      });
      const preSwap = swap && swap.swapAmountIn > 0n ? { zeroForOne: swap.zeroForOne, swapAmountIn: swap.swapAmountIn } : undefined;
      const amounts = postSwapAmounts(a0, a1, price.sqrtPriceX96, spec.key.fee, preSwap);
      const entry = rt.chain.managers.find((m) => m.address.toLowerCase() === spec.manager.toLowerCase());
      return (await w.proposeAllocate({
        manager: spec.manager,
        legs: [
          {
            ...spec.key,
            // A Stable leg names no ticks: the manager mints at the pool's fixed range.
            ...(entry?.type === "volatile" ? { tickLower: spec.tickLower, tickUpper: spec.tickUpper, salt: spec.salt } : {}),
            amount0Desired: amounts.amount0,
            amount1Desired: amounts.amount1,
            preSwap,
          },
        ],
      })) as Proposed;
    }
  }
}
