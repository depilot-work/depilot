"use client";

import { encodeFunctionData, type Address, type Hex } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi, VolatileLPManagerAbi } from "@abi/index";
import type { AllocLeg } from "@/lib/planner/allocate";
import type { Product } from "@/lib/product";

// claimFees(salt) harvests a position's fees to idle; reinvest(leg) compounds them back in (Stable
// only — Volatile compounds through allocate). Both onlyAuthorized (owner|operator).
//
// One hook for both products. The page used to mount a Stable and a Volatile copy side by side and
// pick one per render, so there were two write states for one button, and the one not picked could
// hold an error or a revert nobody would ever see (audit 2026-09 M1). `claimFees(bytes32)` has the
// same selector on both managers; the ABI still follows the product so each call stays type-checked
// against the contract it is actually sent to.
export function useFeeActions(manager: Address | undefined, chainId: number | undefined, product: Product | undefined) {
  const { writeContract, guard, cid, variables, status } = useTxStatus(chainId);

  function claimFees(salt: Hex) {
    if (!manager || !product) return;
    if (product === "volatile") {
      writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "claimFees", args: [salt], chainId: cid });
    } else {
      writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "claimFees", args: [salt], chainId: cid });
    }
  }

  // Reinvest is simulated first (`guard`, audit 2026-09 R7): it re-adds liquidity with a
  // `minLiquidity` and, for an operator, an oracle-checked pre-swap — the reverts a wallet cannot name.
  // Claim is not: it only moves the position's own fees to idle and has no guard to trip.
  async function reinvest(leg: AllocLeg) {
    // VolatileLPManager has no reinvest: sending the Stable selector there would only revert.
    if (!manager || product !== "stable") return;
    const args = [leg] as const;
    const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "reinvest", args });
    if (!(await guard(manager, data))) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "reinvest", args, chainId: cid });
  }

  return {
    claimFees,
    reinvest,
    /** Which call the current status belongs to — the confirm toast says "Reinvested" or "Fees collected". */
    pendingFn: variables?.functionName as string | undefined,
    ...status,
  };
}
