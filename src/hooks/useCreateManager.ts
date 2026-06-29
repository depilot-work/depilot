"use client";

import { useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address, Hex } from "viem";
import { StableLPFactoryAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";
import type { PoolConfig } from "@/lib/types";

// `name` is bytes32 (see @/lib/name); bytes32(0) ⇒ the contract's default name.
export type InitParams = { owner: Address; name: Hex; pools: PoolConfig[] };

// predict -> createManager. The clone address is deterministic on (owner, currentNonce), and
// createManager consumes that same pre-increment nonce, so the predicted address IS the address
// the next createManager produces — no log parsing needed to learn it.
export function useCreateManager(owner?: Address, chainId?: number) {
  const factory = chainId !== undefined ? deploymentAddresses(chainId).factory : undefined;
  const cid = chainId as SupportedChainId | undefined;
  const enabled = !!factory && !!owner;

  const nonceQ = useReadContract({
    abi: StableLPFactoryAbi,
    address: factory,
    functionName: "nonce",
    args: owner ? [owner] : undefined,
    chainId: cid,
    query: { enabled },
  });

  const predictQ = useReadContract({
    abi: StableLPFactoryAbi,
    address: factory,
    functionName: "predictManagerAddress",
    args: owner && nonceQ.data !== undefined ? [owner, nonceQ.data] : undefined,
    chainId: cid,
    query: { enabled: enabled && nonceQ.data !== undefined },
  });

  const predictedAddress = predictQ.data as Address | undefined;

  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function create(params: InitParams) {
    if (!factory) return;
    writeContract({
      abi: StableLPFactoryAbi,
      address: factory,
      functionName: "createManager",
      args: [params],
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
    isConfirmed: receipt.isSuccess,
    // The created clone equals the predicted address (deterministic).
    createdAddress: receipt.isSuccess ? predictedAddress : undefined,
  };
}
