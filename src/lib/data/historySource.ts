import type { HistorySource } from "./positionHistoryApi";

/**
 * Where the numbers on screen came from, in words.
 *
 * Shared so the manager header and every position card cannot drift apart — they answer the same
 * question at two zoom levels, and two copies of this wording is how one of them ends up claiming the
 * index answered when it did not.
 *
 * Wording, not jargon: a user reading a position's fees should not have to know what a Substreams
 * index is to know how much to trust the number.
 */
export function historySourceLabel(source: HistorySource | "unsupported", indexedToBlock?: number): string {
  if (source === "graph") {
    return indexedToBlock !== undefined
      ? `From our index, current to block ${indexedToBlock.toLocaleString("en-US")}`
      : "From our index";
  }
  if (source === "oracle") return "From the Envelop history service";
  if (source === "lens") return "Read straight from the contract";
  // The service's scan and the browser's are both log folds, but only one of them is bounded by this
  // tab staying open, so they do not get the same caveat.
  if (source === "chain") return "Read from chain logs by the history service";
  return "Read from chain logs in your browser — earlier history may be missing";
}

/** The same fact as a pill: two words at most, since it sits beside the chain and product pills. */
export function historySourceShort(source: HistorySource | "unsupported"): string {
  if (source === "graph") return "index";
  if (source === "oracle") return "Envelop";
  if (source === "lens") return "contract";
  if (source === "chain") return "chain logs";
  return "on-chain";
}
