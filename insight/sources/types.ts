/**
 * A read that can be answered by more than one source, in a fixed order of preference.
 *
 * The distinction the whole file exists for: **"asked and told nothing" is an answer; "could not ask"
 * is not.** A source that returns an empty list has answered, and the cascade stops there. A source
 * that cannot answer throws {@link SourceUnavailable} and the next one is tried. Collapsing the two is
 * how an index that is merely empty ends up looking broken, and how one that is broken ends up looking
 * empty.
 */

/** Which source produced an answer. Ordered by preference, not by trust. */
// Where an answer came from. "lens" is the contract's own view through UniLens — a single call that
// cannot lag, available only for managers whose implementation exposes the getter; "chain" is a log
// scan, which is what everything older leaves.
export type Provenance = "graph" | "oracle" | "chain" | "lens";

/** A source was skipped or failed, and why. Carried to the caller rather than logged and forgotten. */
export type Degradation = {
  source: Provenance;
  reason: string;
  /**
   * `true`: the source answered "not here" (unknown manager, chain not covered, feature absent);
   * `false`: it could not ask (timeout, connection refused, lagging index). Absent for a disabled
   * source or an unexpected error. This is what lets the HTTP layer tell 404 from 503 (task_114).
   */
  deterministic?: boolean;
};

export type Answer<T> = {
  data: T;
  /** Which source actually answered. */
  source: Provenance;
  /**
   * The block this answer is current as of, when the source can say.
   *
   * Mandatory for an index and the reason it is safe to put one in front of a proven service: without
   * it, "there were no moves" is indistinguishable from "the index has not reached them yet", and an
   * agent cannot tell a quiet manager from a stale answer.
   */
  indexedToBlock?: number;
  /** Sources ahead of the answering one, in order, with why each did not answer. Empty on a clean hit. */
  degraded: Degradation[];
};

/**
 * This source cannot answer. Not "the answer is empty" — that is a normal return.
 *
 * `deterministic` separates "asked and refused" (unknown manager, chain not covered, feature absent)
 * from "could not ask" (timeout, connection refused, 5xx). Both fall through to the next source, but
 * only the second is worth retrying or serving from a stale snapshot.
 */
export class SourceUnavailable extends Error {
  constructor(
    message: string,
    readonly deterministic: boolean,
  ) {
    super(message);
    this.name = "SourceUnavailable";
  }
}

/** Every source in the cascade failed. Carries the whole trail so the caller can say why. */
export class NoSourceAnswered extends Error {
  constructor(readonly degraded: Degradation[]) {
    super(`No source could answer: ${degraded.map((d) => `${d.source} (${d.reason})`).join("; ")}`);
    this.name = "NoSourceAnswered";
  }

  /**
   * Every source that was asked answered "not here", and at least one was asked. That is a definite
   * "no such manager" — a 404 — not a service that cannot answer. Until task_114 both were 503, and
   * an address that was never a manager on the chain was reported (transient) with an invitation to
   * retry forever.
   */
  get notFound(): boolean {
    const asked = this.degraded.filter((d) => d.reason !== "disabled in config");
    return asked.length > 0 && asked.every((d) => d.deterministic === true);
  }
}

export type Source<Q, T> = {
  readonly name: Provenance;
  /** A disabled source is skipped and recorded as such — it is a decision, not a failure. */
  readonly enabled: boolean;
  fetch(query: Q): Promise<{ data: T; indexedToBlock?: number }>;
};
