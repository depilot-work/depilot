"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import { factoryFromBlock } from "@/lib/contracts";
import { fetchOperators } from "@/lib/data/operators";
import type { SupportedChainId } from "@config/chains";

// List current operators (folded from OperatorSet logs) + setOperator(addr, allowed). Owner-only.
export function useOperators(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const client = usePublicClient({ chainId: cid });

  const list = useQuery<Address[]>({
    queryKey: ["operators", chainId, manager],
    enabled: !!client && !!manager,
    queryFn: () =>
      fetchOperators(client!, manager!, { fromBlock: chainId !== undefined ? factoryFromBlock(chainId) : undefined }),
    staleTime: 15_000,
  });

  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function setOperator(op: Address, allowed: boolean) {
    if (!manager) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "setOperator",
      args: [op, allowed],
      chainId: cid,
    });
  }

  // Refresh the list once a change confirms.
  useEffect(() => {
    if (receipt.isSuccess) list.refetch();
  }, [receipt.isSuccess]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    operators: list.data ?? [],
    isLoading: list.isLoading,
    setOperator,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    error,
    reset,
  };
}
