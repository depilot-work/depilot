"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi, UniLensAbi } from "@abi/index";
import { deploymentAddresses, factoryFromBlock } from "@/lib/contracts";
import { fetchOperators, type OperatorSetResult } from "@/lib/data/operators";
import type { SupportedChainId } from "@config/chains";

// Current operators + setOperator(addr, allowed). Owner-only.
//
// Read from the contract when the contract can answer, and only fall back to folding logs when it
// cannot. `UniLens.operators` became available with the 2026-09-08 implementations (task_042); before
// them the list was `internal` and a log scan was the only way in.
//
// The scan is not merely a lesser path — on a fast chain it is barely a path at all. An Arbitrum
// manager sits ~17.5M blocks after its factory, so folding `OperatorSet` from the factory block means
// thousands of range queries from a browser; providers throttle, spans get skipped, and the screen
// shows an empty list for a manager that plainly has an operator. That is what this hook did until
// now, and it is how the bug was found: a manager with one operator, set an hour earlier, listed none.
export function useOperators(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const client = usePublicClient({ chainId: cid });
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;

  const onchain = useReadContract({
    abi: UniLensAbi,
    address: lens,
    functionName: "operators",
    args: manager ? [manager] : undefined,
    chainId: cid,
    query: { enabled: !!lens && !!manager, retry: false, staleTime: 15_000 },
  });

  // Only managers whose own code predates the getter reach the scan. `isError` is a definite "this
  // contract cannot enumerate"; while the read is in flight neither path runs, so the two never race.
  const needsScan = onchain.isError;

  const list = useQuery<OperatorSetResult>({
    queryKey: ["operators", chainId, manager],
    enabled: !!client && !!manager && needsScan,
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
    if (!confirmed) return;
    if (needsScan) list.refetch();
    else onchain.refetch();
  }, [confirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    reverted: receipt.data?.status === "reverted",
    operators: needsScan ? (list.data?.operators ?? []) : ((onchain.data as readonly Address[] | undefined) ?? []),
    // Only ever true on the scan path. The scan skips a span it cannot read rather than failing
    // outright, and the fold is last-write-wins — so an unread span that held `OperatorSet(op, false)`
    // shows a REVOKED operator as active. The screen this feeds is where someone decides whether to
    // revoke; it has to say when the answer is partial. The contract's own list is never partial.
    truncated: needsScan ? (list.data?.truncated ?? false) : false,
    isLoading: onchain.isLoading || (needsScan && list.isLoading),
    setOperator,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    error,
    reset,
  };
}
