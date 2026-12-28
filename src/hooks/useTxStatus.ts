"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useWriteContract } from "wagmi";
import { WaitForTransactionReceiptTimeoutError, type Hash, type TransactionReceipt } from "viem";
import type { SupportedChainId } from "@config/chains";
import { usePreflight } from "@/hooks/usePreflight";

/** How long to wait for a receipt before saying "could not confirm" instead of spinning forever.
 *  Generous on purpose: a slow block on mainnet is not a failure, and giving up only changes what the
 *  screen says — the transaction itself is unaffected. */
export const RECEIPT_TIMEOUT_MS = 10 * 60_000;

/** Retry a failed receipt watch twice — but never a timeout: the watch already waited the full
 *  window, and repeating it just doubles the time the screen says "confirming". */
export function retryReceipt(failureCount: number, error: unknown): boolean {
  return !(error instanceof WaitForTransactionReceiptTimeoutError) && failureCount < 2;
}

/**
 * The one receipt observer every write in the app goes through.
 *
 * Not wagmi's `useWaitForTransactionReceipt`: its action (`@wagmi/core` actions/
 * waitForTransactionReceipt) THROWS on `status: "reverted"` — it replays the call on the latest block
 * and turns whatever comes back into `new Error(hexToString(...))`. So `data.status === "reverted"`
 * could never be observed: a mined revert surfaced as a query error nobody read, the button just came
 * back, and every `RevertNotice` in the app was dead code (audit 2026-09 R1). The replay also ran on a
 * block AFTER the revert, so its "reason" is arbitrary bytes read as a string — never showable.
 *
 * viem's own action RESOLVES for a revert, with the receipt's `status`. That leaves the query's error
 * for what it really is — the RPC could not tell us — which is `receiptError`, kept apart from
 * `reverted` so a flaky node never reads as a failed transaction.
 */
export function useReceipt(hash: Hash | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const client = usePublicClient({ chainId: cid });
  const q = useQuery<TransactionReceipt>({
    queryKey: ["txReceipt", cid, hash],
    enabled: !!client && !!hash,
    queryFn: () => client!.waitForTransactionReceipt({ hash: hash!, timeout: RECEIPT_TIMEOUT_MS }),
    // A mined receipt never changes; there is nothing to refetch.
    staleTime: Infinity,
    // The global `retry: 1` would replay a timeout after the full window; this one does not.
    retry: retryReceipt,
  });
  return {
    /** The receipt query itself — `data` is the viem receipt, including `logs`. */
    receipt: q,
    isConfirming: q.isLoading,
    // `data` present means a receipt ARRIVED, not that the transaction did anything: a reverted
    // transaction has a receipt too. Withdraw once toasted "Withdrawal complete" for an
    // `AmountNotDelivered` revert by reading arrival as success (task_050).
    isConfirmed: q.data?.status === "success",
    reverted: q.data?.status === "reverted",
    /** The receipt could not be read (RPC failure or timeout). The transaction may well have landed
     *  either way — this says "check the explorer", never "it failed". */
    receiptError: q.data ? undefined : (q.error ?? undefined),
  };
}

/**
 * The write-and-wait plumbing every manager action repeats: cast the chain id, open a
 * `useWriteContract`, watch its hash with `useReceipt`, and expose the same status object the tx UI
 * components consume.
 *
 * Thirteen hooks had their own copy of exactly this. What they do NOT share, deliberately, is the
 * `writeContract` call itself: passing the ABI and function name through a generic helper would erase
 * viem's argument type-checking, and these calls encode transactions that move funds. So callers keep
 * their own fully-typed `writeContract({ abi: StableLPManagerAbi, functionName: "allocate", ... })`
 * and spread `status` into whatever else they return.
 *
 * `guard(to, data)` is the pre-simulation (usePreflight): the caller encodes the same call with
 * `encodeFunctionData` — typed against the ABI there too — and writes only when it resolves true:
 *
 *   const data = encodeFunctionData({ abi, functionName: "recenter", args });
 *   if (!(await guard(manager, data))) return;
 *   writeContract({ abi, address: manager, functionName: "recenter", args, chainId: cid });
 *
 * It lives here rather than in each hook because the merge it needs — its error ahead of the write's,
 * its wait inside `isPending`, one `reset` for both — was copied word for word into every hook that
 * simulated, and each new one was a chance to get it wrong (audit 2026-09 R7). Hooks that never call
 * `guard` pay nothing but an unused `useAccount`.
 */
export function useTxStatus(chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset, variables } = useWriteContract();
  const { receipt, isConfirming, isConfirmed, reverted, receiptError } = useReceipt(hash, chainId);
  const pre = usePreflight(cid);

  return {
    /** Pass the ABI/functionName/args at the call site so they stay type-checked against the ABI. */
    writeContract,
    /** The chain id, already narrowed for wagmi. */
    cid,
    /** Simulate `data` against `to` from the connected account; true = go ahead and write. Fails
     *  open (true) when there is no client or account to simulate with — the wallet still checks. */
    guard: pre.preflight,
    /** What the last write was called with — `useFeeActions` uses it to tell claim from reinvest. */
    variables,
    receipt,
    status: {
      hash,
      /** Busy before anything is mined: simulating OR waiting for the signature. One flag on purpose —
       *  every button already disables on it, and a click during the simulation must not start a
       *  second one. */
      isPending: isPending || pre.simulating,
      /** The pre-simulation alone, for a "Checking…" label instead of "Confirm in wallet…" while the
       *  wallet has not even been asked yet. */
      isSimulating: pre.simulating,
      isConfirming,
      /** Mined AND succeeded. A reverted transaction is never confirmed. */
      isConfirmed,
      /** Mined and reverted. Nothing happened on chain, but the write itself did not fail — callers
       *  that gate on `error` alone will hang, so anything with a step machine must watch this. */
      reverted,
      /** Sent, but the receipt could not be read. Neither confirmed nor reverted: a step machine must
       *  stop on it too, or it waits forever. */
      receiptError,
      /** The block the transaction was mined in, once its receipt is read — what the manager's ledger
       *  has to reach before it describes the state after it (task_326). */
      blockNumber: receipt.data?.blockNumber,
      /** A failed simulation first: it is newer than anything the last write left behind. */
      error: pre.error ?? error,
      reset: () => {
        pre.clear();
        reset();
      },
    },
  };
}
