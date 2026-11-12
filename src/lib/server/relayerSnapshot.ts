import { insightBase } from "@/lib/data/positionHistoryInsight";
import {
  parseRelayerSnapshot,
  RELAYER_REVALIDATE_SECONDS,
  RELAYER_TIMEOUT_MS,
  type RelayerSnapshot,
} from "@/lib/data/relayer";

/**
 * GET {INSIGHT_URL}/v2/relayer through Next's data cache (`revalidate` 120 s), bounded by `timeoutMs`.
 * Never throws: a timeout, a refused connection, a 503 (insight has no snapshot yet) or a body that is
 * not a snapshot all come back as null, which the footer prints as "—". Next keeps only an `ok` answer
 * in its data cache, so a failure is retried on the next request rather than pinned for two minutes.
 */
export async function fetchRelayerSnapshot(timeoutMs = RELAYER_TIMEOUT_MS): Promise<RelayerSnapshot | null> {
  try {
    const res = await fetch(`${insightBase()}/v2/relayer`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      next: { revalidate: RELAYER_REVALIDATE_SECONDS },
    });
    if (!res.ok) return null;
    return parseRelayerSnapshot(await res.json());
  } catch {
    return null;
  }
}
