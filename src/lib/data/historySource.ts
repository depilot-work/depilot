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
/**
 * Where numbers on screen can come from. `HistorySource` is what the history service reports about
 * itself; `"browser"` is this tab's own log scan, which only the client can know it ran; `"unsupported"`
 * is the service saying it has no history for this manager at all — the page then shows what the
 * contract itself says, nothing more. The tag `"chain"` used to stand for both scans (task_107): the
 * card called a browser scan "by the history service", and the header called "unsupported" "in your
 * browser" when the page had scanned nothing.
 */
export type DisplayedSource = HistorySource | "browser" | "unsupported";

export function historySourceLabel(source: DisplayedSource, indexedToBlock?: number): string {
  switch (source) {
    case "graph":
      return indexedToBlock !== undefined
        ? `From our index, current to block ${indexedToBlock.toLocaleString("en-US")}`
        : "From our index";
    case "oracle":
      return "From the Envelop history service";
    case "lens":
      return "Read straight from the contract";
    // The service's scan and the browser's are both log folds, but only one of them is bounded by
    // this tab staying open, so they do not get the same caveat.
    case "chain":
      return "Read from chain logs by the history service";
    case "browser":
      return "Read from chain logs in your browser — earlier history may be missing";
    case "unsupported":
      return "No history service for this manager — showing what the contract reports now";
  }
}

/** The same fact as a pill: two words at most, since it sits beside the chain and product pills. */
export function historySourceShort(source: DisplayedSource): string {
  switch (source) {
    case "graph":
      return "index";
    case "oracle":
      return "Envelop";
    case "lens":
      return "contract";
    case "chain":
      return "chain logs";
    case "browser":
      return "browser";
    case "unsupported":
      return "contract";
  }
}
