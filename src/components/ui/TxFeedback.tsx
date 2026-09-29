"use client";

import { Notice } from "@/components/ui/Notice";
import { ReceiptUnknownNotice, RevertNotice } from "@/components/ui/RevertNotice";
import { friendlyError } from "@/lib/errors";
import { CHAIN_BY_ID } from "@config/chains";

/** The slice of a `useTxStatus` status object this renders — spread a status straight in. */
export type TxFeedbackStatus = {
  error?: unknown;
  reverted?: boolean;
  receiptError?: unknown;
  hash?: string;
};

/** Whether `TxFeedback` would render anything — for callers that wrap it in spacing of their own. */
export function hasTxFeedback({ error, reverted, receiptError }: TxFeedbackStatus): boolean {
  return !!error || !!reverted || !!receiptError;
}

/**
 * Everything a write can say after the button is pressed, in one place: the wallet or RPC refused it
 * (`error`), it mined and reverted (`reverted`), or it was sent and its receipt never came back
 * (`receiptError`). Each flow used to render `error` alone, so the other two outcomes — the ones the
 * receipt observer exists to report (audit 2026-09 R1) — vanished silently in eight of them: the
 * button came back and nothing said why.
 *
 * At most one notice, in that order. `error` wins because a new failure to send outranks what the
 * previous transaction did; a revert outranks "unknown" because a receipt that says reverted IS known.
 * `chainId` is only there to link the transaction in the explorer — without a link, a revert looks
 * exactly like "nothing happened".
 */
export function TxFeedback({
  status,
  what,
  chainId,
}: {
  status: TxFeedbackStatus;
  /** What did not happen, for the revert copy: "the recenter", "collecting fees". */
  what: string;
  chainId?: number;
}) {
  const { error, reverted, receiptError, hash } = status;
  const explorer = chainId !== undefined ? CHAIN_BY_ID[chainId]?.blockExplorers?.default?.url : undefined;
  if (error) return <Notice tone="danger">{friendlyError(error)}</Notice>;
  if (reverted) return <RevertNotice what={what} hash={hash} explorer={explorer} />;
  if (receiptError) return <ReceiptUnknownNotice hash={hash} explorer={explorer} />;
  return null;
}
