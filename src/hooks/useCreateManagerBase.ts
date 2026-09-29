"use client";

import { useReadContract } from "wagmi";
import type { Address, Hex } from "viem";
import { LPManagerFactoryAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import { createdManagerFromLogs } from "@/lib/data/managers";
import { useTxStatus } from "@/hooks/useTxStatus";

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
  const { writeContract, cid, receipt, status } = useTxStatus(chainId);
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

  // Preview only — see `createdManagerFromLogs` (lib/data/managers) for why the success screen does not use it.
  const predictedAddress = predictQ.data as Address | undefined;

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
    ...status,
    // Mined AND succeeded (task_050), and read from the factory's deployment event — a reverted create
    // has no `EnvelopV2Deployment`, so it yields no address either way.
    createdAddress:
      status.isConfirmed && receipt.data && factory ? createdManagerFromLogs(receipt.data.logs, factory) : undefined,
  };
}
