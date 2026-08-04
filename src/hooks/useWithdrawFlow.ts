"use client";

import { useEffect, useRef, useState } from "react";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { useWithdraw } from "@/hooks/useWithdraw";
import { useWithdrawIdle } from "@/hooks/useWithdrawIdle";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useToast } from "@/components/ui/Toast";
import { track } from "@/lib/analytics";
import { decodeTransferFlows, flowsToList, type Flow, type TransferFilter } from "@/lib/tx/transfers";
import type { WithdrawToParams } from "@/lib/planner/withdraw";

// One step of a sequenced withdrawal: mixed flows run idle via the escape hatch, positions via withdrawTo.
export type WithdrawSeqStep =
  | { kind: "idle"; items: { stable: Address; amount: bigint }[]; recipient: Address }
  | { kind: "positions"; params: WithdrawToParams };
export type WithdrawEvt = { kind: "idle" | "positions" | "all"; usd?: number };
export type WithdrawResultData = { toRecipient: Flow[]; toManager: Flow[] };

/**
 * Owns the sequenced withdrawal state machine: fires each step one tx at a time, advances on
 * confirmation, aborts on error (so the form re-enables), then decodes the executed txs into a
 * recipient/manager flow breakdown. `recipient` is read fresh (via the confirm callback ref) when
 * the sequence completes. Returns the tx state the page needs to render CTAs and guards.
 */
export function useWithdrawFlow(manager: Address, chainId: number, recipient: string) {
  const toast = useToast();
  const client = usePublicClient();
  const idleHook = useWithdrawIdle(manager, chainId);
  const posHook = useWithdraw(manager, chainId);

  const [steps, setSteps] = useState<WithdrawSeqStep[] | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const hashesRef = useRef<Hex[]>([]);
  // Analytics context for the withdraw event, fired once the whole sequence completes.
  const evtRef = useRef<WithdrawEvt | null>(null);
  // Post-tx breakdown (decoded from the executed transactions' Transfer events).
  const [result, setResult] = useState<WithdrawResultData | null>(null);

  // Decode the executed transactions' ERC20 Transfer events into recipient/manager flows.
  // Declared before `advance` (which calls it) so the reference is not a forward one.
  async function buildResult(hashes: Hex[]) {
    if (!client || hashes.length === 0) return;
    const recip = recipient && isAddress(recipient) ? getAddress(recipient) : undefined;
    const mgr = getAddress(manager);
    const receipts = [];
    for (const h of hashes) {
      try {
        receipts.push(await client.getTransactionReceipt({ hash: h }));
      } catch {
        /* receipt fetch failed — skip */
      }
    }
    // Recipient checked before manager (first-match wins) — matches the original else-if.
    const filters: Record<string, TransferFilter> = {};
    if (recip) filters.toRecipient = { to: recip };
    filters.toManager = { to: mgr };
    const f = decodeTransferFlows(
      receipts.flatMap((r) => r.logs),
      filters,
    );
    setResult({ toRecipient: flowsToList(f.toRecipient ?? {}), toManager: flowsToList(f.toManager ?? {}) });
  }

  function fireStep(s: WithdrawSeqStep) {
    if (s.kind === "idle") idleHook.withdrawIdleBatch(s.items, s.recipient);
    else if (s.params) posHook.withdraw(s.params);
  }
  function startSteps(s: WithdrawSeqStep[], evt: WithdrawEvt) {
    if (!s.length) return;
    evtRef.current = evt;
    setSteps(s);
    setStepIdx(0);
    fireStep(s[0]);
  }
  function advance() {
    if (!steps) return;
    const next = stepIdx + 1;
    if (next < steps.length) {
      setStepIdx(next);
      fireStep(steps[next]);
    } else {
      toast("Withdrawal complete");
      if (evtRef.current) {
        track("withdraw", { chain_id: chainId, kind: evtRef.current.kind, usd_total: evtRef.current.usd });
        evtRef.current = null;
      }
      setSteps(null);
      const hs = hashesRef.current;
      hashesRef.current = [];
      void buildResult(hs); // decode the executed txs → post-tx breakdown
    }
  }
  useOnConfirmed(idleHook.isConfirmed, () => {
    if (steps && steps[stepIdx]?.kind === "idle") {
      if (idleHook.hash) hashesRef.current.push(idleHook.hash);
      advance();
    }
  });
  useOnConfirmed(posHook.isConfirmed, () => {
    if (steps && steps[stepIdx]?.kind === "positions") {
      if (posHook.hash) hashesRef.current.push(posHook.hash);
      advance();
    }
  });
  // A rejected write never confirms, and neither does a transaction that mined and reverted, so the
  // step machine would stay "busy" and lock the button. Abort the sequence on either so the form
  // re-enables — with the friendly error for a write failure, and `reverted` for the on-chain one
  // (which carries no error at all: the write succeeded, the transaction did not).
  const reverted = idleHook.reverted || posHook.reverted;
  // Steps that already landed before the failure. A mixed withdrawal is [idle, positions]: when the
  // idle transfer succeeds and `withdrawTo` then reverts, funds HAVE moved, so neither the message nor
  // the record may claim otherwise. Kept in state (not the ref, which the abort clears) so the page
  // can name them after the sequence is gone.
  const [landed, setLanded] = useState<Hex[]>([]);
  useEffect(() => {
    if ((idleHook.error || posHook.error || reverted) && steps) {
      // Aborting the step machine on a failed write is the whole point of this effect.
      setLanded(hashesRef.current);
      setSteps(null);
      hashesRef.current = [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally abort only on new failures, not on `steps` identity
  }, [idleHook.error, posHook.error, reverted]);

  const busy = steps !== null || idleHook.isPending || idleHook.isConfirming || posHook.isPending || posHook.isConfirming;
  const error = idleHook.error ?? posHook.error;
  const phaseKind = steps?.[stepIdx]?.kind;
  // The hash of the reverted step, so the page can link it — a revert with no explorer link is
  // indistinguishable from "nothing happened".
  const revertedHash = posHook.reverted ? posHook.hash : idleHook.reverted ? idleHook.hash : undefined;

  function startSequence(s: WithdrawSeqStep[], evt: WithdrawEvt) {
    setLanded([]); // a new attempt is not still carrying the last one's partial result
    // `reverted` is derived from the last receipt each hook holds, so it stays true until that hook is
    // written to again — and a retry need not touch the same hook. Without this reset a retry whose
    // first step is the idle transfer runs under the previous failure's banner, and an idle-only retry
    // never clears it at all.
    if (idleHook.reverted) idleHook.reset();
    if (posHook.reverted) posHook.reset();
    startSteps(s, evt);
  }

  return {
    startSteps: startSequence,
    steps,
    stepIdx,
    phaseKind,
    busy,
    error,
    reverted,
    revertedHash,
    /** Transactions that succeeded before the failure — empty means nothing moved. */
    landed,
    result,
    dismissResult: () => setResult(null),
  };
}
