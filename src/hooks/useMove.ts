"use client";

import { encodeFunctionData, type Address } from "viem";
import { usePublicClient } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";
import { moveCall, type MoveParams } from "@/lib/planner/move";
import { readMoveSupport, type MoveSupport } from "@/lib/moveSupport";
import type { SupportedChainId } from "@config/chains";

// VolatileLPManager.moveLiquidity(fromSalt, liquidity, add[, bridge]) — free a position in one pool and
// re-deploy it into another inside a single unlock. onlyAuthorized (owner | operator). The four-argument
// overload (v2.2, task_058) adds a swap in a third configured pool between the two; a plan carries one
// only when the destination needs it, and `moveCall` picks the form from that.
//
// The same shape as recenter, across two pools instead of one. What it replaces is `withdrawTo`
// followed by `allocate`: two transactions, two intrinsic gas charges, two oracle checks at two
// different prices, and between them a window where the capital earns nothing.
//
// The call is simulated from the connected account before the wallet is asked to sign (task_132). A
// move is priced off a lens read that can be seconds old and funded from amounts the contract measures
// only inside the unlock, so the planner cannot rule every revert out — and a wallet will send a
// transaction it expects to fail if the user clicks through. A failed simulation lands in `error`, the
// same slot a rejected signature does, so the modal's existing notice explains it. The simulation is
// `guard` from useTxStatus, shared with every other write that needs one (audit 2026-09 R7).
export function useMove(manager: Address | undefined, chainId?: number) {
  const { writeContract, guard, cid, status } = useTxStatus(chainId);

  async function move(params: MoveParams) {
    if (!manager) return;
    const args = moveCall(params);
    const data = encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "moveLiquidity", args });
    if (!(await guard(manager, data))) return;
    writeContract({
      abi: VolatileLPManagerAbi,
      address: manager,
      functionName: "moveLiquidity",
      args,
      chainId: cid,
    });
  }

  return { move, ...status };
}

/**
 * What THIS manager can do by way of a move: nothing, the three-argument move (v2.1), or that plus the
 * bridge overload (v2.2).
 *
 * No configuration says so: managers are EIP-1167 clones and keep the implementation they were created
 * from. One made before the 2026-09-08 release has no `moveLiquidity`, one made before 2026-10-21 has no
 * bridge, and a four-argument call there reverts with empty data — an unknown selector, no fallback.
 *
 * The answer is read from the implementation's code (moveSupport.ts): the dispatcher's `PUSH4` of each
 * selector. It used to be a probe of `operatorCount()`, a getter that shipped in the same release as the
 * move — which could not tell v2.1 from v2.2, because v2.2 added no getter to probe. Comparing the
 * proxy's implementation against the deployment list would rot at the next deploy, when today's
 * implementations move into the retired list while still supporting both calls.
 */
export function useMoveSupport(
  manager: Address | undefined,
  chainId: number | undefined,
  enabled = true,
): MoveSupport | undefined {
  const client = usePublicClient({ chainId: chainId as SupportedChainId | undefined });
  const q = useQuery({
    queryKey: ["moveSupport", chainId, manager?.toLowerCase()],
    enabled: enabled && !!client && !!manager && chainId !== undefined,
    queryFn: () => readMoveSupport(client!, manager!),
    // The code behind a clone never changes.
    staleTime: Infinity,
    retry: 1,
  });
  // Undefined while the read is in flight: the caller hides the action rather than flashing it on and
  // off. A failed read is a definite "no", not a pending state.
  if (q.isLoading) return undefined;
  return q.data ?? { move: false, bridge: false };
}

/** Whether THIS manager can move liquidity across pools at all. See `useMoveSupport`. */
export function useSupportsMove(manager: Address | undefined, chainId: number | undefined, enabled = true) {
  const s = useMoveSupport(manager, chainId, enabled);
  return s === undefined ? undefined : s.move;
}
