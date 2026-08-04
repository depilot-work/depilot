"use client";

import { useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address, Hex } from "viem";
import { LPManagerFactoryAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";

// Shared create flow for the universal LPManagerFactory:
//   nonce(owner) -> predictManagerAddress(impl, owner, nonce, initData) -> createManager(impl, owner, initData)
// The CREATE2 salt binds keccak256(initData), so prediction MUST use the exact initData that will be
// sent. Callers (Stable / Volatile wrappers) build the product-specific `initData` via
// encodeFunctionData(<Manager>Abi, "initialize", [InitParams]).
export function useCreateManagerBase(params: {
  impl?: Address;
  owner?: Address;
  chainId?: number;
  initData?: Hex; // undefined until the caller has enough input (e.g. >=1 pool selected)
}) {
  const { impl, owner, chainId, initData } = params;
  const factory = chainId !== undefined ? deploymentAddresses(chainId).factory : undefined;
  const cid = chainId as SupportedChainId | undefined;
  const ready = !!factory && !!impl && !!owner;

  const nonceQ = useReadContract({
    abi: LPManagerFactoryAbi,
    address: factory,
    functionName: "nonce",
    args: owner ? [owner] : undefined,
    chainId: cid,
    query: { enabled: ready },
  });

  const predictQ = useReadContract({
    abi: LPManagerFactoryAbi,
    address: factory,
    functionName: "predictManagerAddress",
    args:
      impl && owner && nonceQ.data !== undefined && initData
        ? [impl, owner, nonceQ.data as bigint, initData]
        : undefined,
    chainId: cid,
    query: { enabled: ready && nonceQ.data !== undefined && !!initData },
  });

  const predictedAddress = predictQ.data as Address | undefined;

  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function create() {
    if (!factory || !impl || !owner || !initData) return;
    writeContract({
      abi: LPManagerFactoryAbi,
      address: factory,
      functionName: "createManager",
      args: [impl, owner, initData],
      chainId: cid,
    });
  }

  return {
    predictedAddress,
    create,
    reset,
    hash,
    isPending,
    error,
    isConfirming: receipt.isLoading,
    // Mined AND succeeded. `receipt.isSuccess` only means a receipt arrived — viem resolves it for a
    // reverted transaction too — and handing back a `createdAddress` for a create that reverted sends
    // the user to a manager that was never deployed (task_050).
    isConfirmed: receipt.data?.status === "success",
    reverted: receipt.data?.status === "reverted",
    // The created clone equals the predicted (deterministic) address.
    createdAddress: receipt.data?.status === "success" ? predictedAddress : undefined,
  };
}
