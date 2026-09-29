"use client";

import { Notice } from "@/components/ui/Notice";

function TxLink({ hash, explorer, label }: { hash?: string; explorer?: string; label: string }) {
  if (!hash || !explorer) return null;
  return (
    <>
      {" "}
      <a className="underline" href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
        {label}
      </a>
    </>
  );
}

// A transaction that mined and reverted carries no error: the write succeeded, the transaction did
// not. Every flow that gates its feedback on `error` alone therefore goes silent on a revert — the
// button re-enables, nothing is said, and the user has no way to tell a failure from a no-op. This is
// what the flows render instead. `hash` is worth passing whenever it is to hand: without a link, a
// revert is indistinguishable from "nothing happened".
//
// "Retry once", not "worth retrying": plenty of reverts are fail-closed guards (no oracle, a range too
// far from the reference, an owner-only call) that will revert again every time. One retry covers the
// case where prices moved under the plan; a second revert means the reason is in the transaction.
export function RevertNotice({ what, hash, explorer }: { what: string; hash?: string; explorer?: string }) {
  return (
    <Notice tone="danger">
      The transaction reverted — {what} did not happen and nothing changed on chain. Prices and balances
      move between planning a transaction and its landing in a block, so it may be worth retrying once;
      if it reverts again, open the transaction to see why.
      <TxLink hash={hash} explorer={explorer} label="View transaction" />
    </Notice>
  );
}

// The receipt never came back — the RPC failed or the wait timed out. That is NOT a revert: the
// transaction may well have landed. Saying "failed" here invites a second send of something that
// already went through, so this only says what is known and points at the explorer.
export function ReceiptUnknownNotice({ hash, explorer }: { hash?: string; explorer?: string }) {
  return (
    <Notice tone="warn">
      The transaction was sent, but its result could not be confirmed. It may still have gone through —
      check it in the explorer before trying again.
      <TxLink hash={hash} explorer={explorer} label="View transaction" />
    </Notice>
  );
}
