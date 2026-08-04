"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import { factoryFromBlock } from "@/lib/contracts";
import { fetchOperators, type OperatorSetResult } from "@/lib/data/operators";
import type { SupportedChainId } from "@config/chains";

// List current operators (folded from OperatorSet logs) + setOperator(addr, allowed). Owner-only.
export function useOperators(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const client = usePublicClient({ chainId: cid });

  const list = useQuery<OperatorSetResult>({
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

  // Refresh the list once a change confirms — succeeded, not merely mined (task_050): refetching after
  // a reverted setOperator just re-reads the state that is already on screen and reads as "it worked".
  const confirmed = receipt.data?.status === "success";
  useEffect(() => {
    if (confirmed) list.refetch();
  }, [confirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    reverted: receipt.data?.status === "reverted",
    operators: list.data?.operators ?? [],
    // The scan skips a span it cannot read rather than failing outright, and the fold is
    // last-write-wins — so an unread span that held `OperatorSet(op, false)` shows a REVOKED operator
    // as active. The screen this feeds is where someone decides whether to revoke; it has to say when
    // the answer is partial.
    truncated: list.data?.truncated ?? false,
    isLoading: list.isLoading,
    setOperator,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    error,
    reset,
  };
}
