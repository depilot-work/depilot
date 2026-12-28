"use client";

import { useEffect, useRef, useState } from "react";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { useWithdraw } from "@/hooks/useWithdraw";
import { useWithdrawIdle } from "@/hooks/useWithdrawIdle";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useRefreshManager } from "@/hooks/useRefreshManager";
import { useToast } from "@/components/ui/Toast";
import { track } from "@/lib/analytics";
import { decodeTransferFlows, flowsToList, type Flow, type TransferFilter } from "@/lib/tx/transfers";
import type { WithdrawToParams } from "@/lib/planner/withdraw";
import type { SupportedChainId } from "@config/chains";

// One step of a sequenced withdrawal: mixed flows run idle via the escape hatch, positions via
// withdrawTo. A step carries a PLANNER, not a plan — see `fireStep`. Both may refuse, which aborts the
// sequence with the reason rather than signing something built from state that has moved on.
export type IdlePlan = { items?: { stable: Address; amount: bigint }[]; recipient?: Address; error?: string };
export type PositionsPlan = { params?: WithdrawToParams; error?: string };
export type WithdrawSeqStep =
  | { kind: "idle"; plan: () => Promise<IdlePlan> }
  | { kind: "positions"; plan: () => Promise<PositionsPlan> };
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
  // The manager's chain, not the wallet's current one — the receipts live where the txs were sent.
  const client = usePublicClient({ chainId: chainId as SupportedChainId });
  const idleHook = useWithdrawIdle(manager, chainId);
  const posHook = useWithdraw(manager, chainId);
  const refreshManager = useRefreshManager(manager, chainId);

  const [steps, setSteps] = useState<WithdrawSeqStep[] | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const hashesRef = useRef<Hex[]>([]);
  // Analytics context for the withdraw event, fired once the whole sequence completes.
  const evtRef = useRef<WithdrawEvt | null>(null);
  // Post-tx breakdown (decoded from the executed transactions' Transfer events).
  const [result, setResult] = useState<WithdrawResultData | null>(null);
  // A step that could not be planned against fresh state — distinct from a write error and from a
  // revert: nothing was sent at all.
  const [planError, setPlanError] = useState<string | null>(null);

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

  /**
   * Build this step's transaction and send it — in that order, at this moment.
   *
   * `withdrawTo` takes an EXACT amount plus exact swap legs and refuses to deliver less, and a full
   * drain has no over-pull room, so a plan is only as good as the read behind it. Planning at render
   * time meant signing a prediction as old as the form had been open — and in a mixed sequence the
   * second step was planned before the first transaction had even been sent. Planning here makes it a
   * block or two old instead (task_051). A planner that refuses aborts the sequence with its reason;
   * nothing gets signed against state that has moved past it.
   */
  async function fireStep(s: WithdrawSeqStep) {
    const plan = await s.plan().catch((e) => ({ error: e instanceof Error ? e.message : "Could not read the manager." }));
    if (plan.error || (s.kind === "idle" ? !("items" in plan && plan.items?.length && plan.recipient) : !("params" in plan && plan.params))) {
      setPlanError(plan.error ?? "The withdrawal no longer fits the manager's current state. Re-enter the amount.");
      setSteps(null);
      hashesRef.current = [];
      return;
    }
    // Each write simulates before it asks the wallet (audit 2026-09 R7). A step that would revert
    // never reaches the signature: its reason lands in that hook's `error`, and the abort effect below
    // stops the sequence exactly as it does for a rejected signature.
    if (s.kind === "idle" && "items" in plan) await idleHook.withdrawIdleBatch(plan.items!, plan.recipient!);
    else if ("params" in plan) await posHook.withdraw(plan.params!);
  }
  function startSteps(s: WithdrawSeqStep[], evt: WithdrawEvt) {
    if (!s.length) return;
    evtRef.current = evt;
    setPlanError(null);
    setSteps(s);
    setStepIdx(0);
    void fireStep(s[0]);
  }
  function advance() {
    if (!steps) return;
    const next = stepIdx + 1;
    if (next < steps.length) {
      setStepIdx(next);
      void fireStep(steps[next]);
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
  // Funds left the manager: its balances and its ledger are stale from here (task_297, task_326) —
  // after every step that landed, not only at the end, since a sequence can stop halfway.
  useOnConfirmed(idleHook.isConfirmed, () => {
    refreshManager(idleHook.blockNumber);
    if (steps && steps[stepIdx]?.kind === "idle") {
      if (idleHook.hash) hashesRef.current.push(idleHook.hash);
      advance();
    }
  });
  useOnConfirmed(posHook.isConfirmed, () => {
    refreshManager(posHook.blockNumber);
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
  // A receipt that could not be read stops the machine as well: the step neither confirmed nor
  // reverted, and waiting on it would hold the form "busy" until a reload. What happened is unknown,
  // so the page says "check the explorer" rather than "failed".
  const receiptError = idleHook.receiptError ?? posHook.receiptError;
  // Steps that already landed before the failure. A mixed withdrawal is [idle, positions]: when the
  // idle transfer succeeds and `withdrawTo` then reverts, funds HAVE moved, so neither the message nor
  // the record may claim otherwise. Kept in state (not the ref, which the abort clears) so the page
  // can name them after the sequence is gone.
  const [landed, setLanded] = useState<Hex[]>([]);
  useEffect(() => {
    if ((idleHook.error || posHook.error || reverted || receiptError) && steps) {
      // Aborting the step machine on a failed write is the whole point of this effect.
      setLanded(hashesRef.current);
      setSteps(null);
      hashesRef.current = [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally abort only on new failures, not on `steps` identity
  }, [idleHook.error, posHook.error, reverted, receiptError]);

  const busy = steps !== null || idleHook.isPending || idleHook.isConfirming || posHook.isPending || posHook.isConfirming;
  const error = idleHook.error ?? posHook.error;
  const phaseKind = steps?.[stepIdx]?.kind;
  // The hash of the reverted step, so the page can link it — a revert with no explorer link is
  // indistinguishable from "nothing happened".
  const revertedHash = posHook.reverted ? posHook.hash : idleHook.reverted ? idleHook.hash : undefined;
  const unconfirmedHash = posHook.receiptError ? posHook.hash : idleHook.receiptError ? idleHook.hash : undefined;

  function startSequence(s: WithdrawSeqStep[], evt: WithdrawEvt) {
    setLanded([]); // a new attempt is not still carrying the last one's partial result
    // Every outcome a hook holds — `error`, `reverted`, `receiptError` — describes its LAST write and
    // stays until that hook is written to again, and a retry need not touch the same hook. So both are
    // cleared, unconditionally: a retry whose first step is the idle transfer otherwise ran under the
    // previous failure's banner, and an idle-only retry never cleared a positions-step error at all
    // (the old guard reset only on `reverted`/`receiptError`, never on a rejected write — audit U4).
    idleHook.reset();
    posHook.reset();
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
    /** A step was sent but its receipt could not be read; what happened is unknown. */
    receiptError,
    unconfirmedHash,
    /** A step refused to plan against current state; nothing was signed. */
    planError,
    /** Transactions that succeeded before the failure — empty means nothing moved. */
    landed,
    result,
    dismissResult: () => setResult(null),
  };
}
