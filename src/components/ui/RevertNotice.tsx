"use client";

import { Notice } from "@/components/ui/Notice";

// A transaction that mined and reverted carries no error: the write succeeded, the transaction did
// not. Every flow that gates its feedback on `error` alone therefore goes silent on a revert — the
// button re-enables, nothing is said, and the user has no way to tell a failure from a no-op. This is
// what the flows render instead. `hash` is worth passing whenever it is to hand: without a link, a
// revert is indistinguishable from "nothing happened".
export function RevertNotice({ what, hash, explorer }: { what: string; hash?: string; explorer?: string }) {
  return (
    <Notice tone="danger">
      The transaction reverted — {what} did not happen and nothing changed on chain. It may be worth
      retrying: prices and balances move between planning a transaction and its landing in a block.
      {hash && explorer && (
        <>
          {" "}
          <a className="underline" href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
            View transaction
          </a>
        </>
      )}
    </Notice>
  );
}
