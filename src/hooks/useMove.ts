"use client";

import type { Address } from "viem";
import { useReadContract } from "wagmi";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";
import type { MoveParams } from "@/lib/planner/move";
import type { SupportedChainId } from "@config/chains";

// VolatileLPManager.moveLiquidity(fromSalt, liquidity, add) — free a position in one pool and
// re-deploy it into another inside a single unlock. onlyAuthorized (owner | operator).
//
// The same shape as recenter, across two pools instead of one. What it replaces is `withdrawTo`
// followed by `allocate`: two transactions, two intrinsic gas charges, two oracle checks at two
// different prices, and between them a window where the capital earns nothing.
export function useMove(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);

  function move(params: MoveParams) {
    if (!manager) return;
    writeContract({
      abi: VolatileLPManagerAbi,
      address: manager,
      functionName: "moveLiquidity",
      args: [params.fromSalt, params.liquidity, params.add],
      chainId: cid,
    });
  }

  return { move, ...status };
}

/**
 * Whether THIS manager can move liquidity across pools.
 *
 * Not every manager can, and no configuration says so: managers are EIP-1167 clones and keep the
 * implementation they were created from, so one made before the 2026-09-08 release has no
 * `moveLiquidity` at all. Offering the button there would produce a revert with no explanation.
 *
 * The probe is `operatorCount()`, a getter that became public in the same release (task_042) and is
 * `internal` on everything older — so a successful read means the code behind this proxy is new
 * enough to carry the operation. Comparing the proxy's implementation against the deployed addresses
 * would work today and rot at the next deploy, when today's implementations move into the retired
 * list while still supporting the call.
 */
export function useSupportsMove(manager: Address | undefined, chainId: number | undefined, enabled = true) {
  const probe = useReadContract({
    abi: VolatileLPManagerAbi,
    address: manager,
    functionName: "operatorCount",
    chainId: chainId as SupportedChainId | undefined,
    query: { enabled: enabled && !!manager && chainId !== undefined, retry: false, staleTime: Infinity },
  });

  // Undefined while the probe is in flight: the caller hides the action rather than flashing it on
  // and off, and a failed read is a definite "no", not a pending state.
  return probe.isLoading ? undefined : probe.isSuccess;
}
