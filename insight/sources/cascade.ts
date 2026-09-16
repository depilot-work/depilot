import { NoSourceAnswered, SourceUnavailable, type Answer, type Degradation, type Source } from "./types.js";

/**
 * Try each source in order and return the first answer, carrying a record of everything skipped.
 *
 * Degradation is automatic and has no switch. That is deliberate: a manual "use the index / use the
 * oracle" toggle is a decision made once, by whoever last touched the config, and then never revisited
 * while the index quietly falls behind. Preference order is configuration; falling back is not.
 *
 * What counts as failure is decided by the source, not here — only {@link SourceUnavailable} means
 * "could not answer". Anything else thrown is a bug in that source and is recorded the same way rather
 * than crashing the request, because one broken source should not take down a read that another source
 * can still serve.
 */
export async function resolve<Q, T>(sources: readonly Source<Q, T>[], query: Q): Promise<Answer<T>> {
  const degraded: Degradation[] = [];

  for (const source of sources) {
    if (!source.enabled) {
      degraded.push({ source: source.name, reason: "disabled in config" });
      continue;
    }
    try {
      const { data, indexedToBlock } = await source.fetch(query);
      return { data, source: source.name, indexedToBlock, degraded };
    } catch (err) {
      degraded.push({
        source: source.name,
        reason: describe(err),
        ...(err instanceof SourceUnavailable ? { deterministic: err.deterministic } : {}),
      });
    }
  }

  throw new NoSourceAnswered(degraded);
}

function describe(err: unknown): string {
  if (err instanceof SourceUnavailable) {
    return `${err.message}${err.deterministic ? "" : " (transient)"}`;
  }
  if (err instanceof Error) {
    // A source threw something other than SourceUnavailable — a bug rather than an absent answer. Say
    // so instead of dressing it up as a normal miss, or it will be read as "the index was empty".
    return `unexpected ${err.name}: ${err.message}`;
  }
  return `unexpected non-error: ${String(err)}`;
}
