import { type Address, type Hex } from "viem";
import type { OraclePosition } from "@/lib/data/positionHistoryOracle";

// Position history through **lp-insight**, the hosted read service — the first source the app asks,
// ahead of the Envelop oracle and far ahead of an on-chain scan.
//
// The service already runs the cascade this app used to lack: the Substreams index first, the Envelop
// oracle when the index cannot answer, a log scan last. What it adds over calling the oracle directly
// is not speed but *provenance*: every answer says which source served it, how current that source is
// (`indexed_to_block`), and why the ones ahead of it did not. The app can then say so on the card
// instead of presenting every answer as equally fresh.
//
// One rule inherited from the service and worth restating, because collapsing it is the classic bug:
// an empty answer is an answer, an unavailable source is not. A manager the index knows with nothing
// recorded returns an empty list; a manager it has never seen makes it decline and fall through. This
// module therefore throws only when the *service* could not answer at all — never to mean "empty".

export class InsightUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InsightUnavailable";
  }
}

/**
 * Which source inside lp-insight produced the answer: the Substreams index, the Depilot history API,
 * a log scan, or — for reads the contract can answer directly — the lens.
 *
 * These are the service's own names and have to match it exactly. They did not: this list said `scan`
 * where the service says `chain`, so an answer served by a log scan would have been rejected here as
 * an unknown source and the app would have gone to the oracle behind its back.
 */
export type InsightSource = "graph" | "oracle" | "chain" | "lens";

export type InsightHistory = {
  source: InsightSource;
  /** Head of the index that served it. Absent unless `source` is `graph`. */
  indexedToBlock?: number;
  /** Sources ahead of the answering one, with the reason each declined. Empty when the first tried answered. */
  degraded: { source: string; reason: string }[];
  positions: OraclePosition[];
};

const REQUEST_TIMEOUT_MS = 8_000;

/**
 * Where the service lives. Same host as the app in production — it is mounted on `/v2` there rather
 * than on a subdomain, because Cloudflare's Universal SSL covers one level of subdomain only.
 * `INSIGHT_URL` overrides it for a local or staging app pointed at a different service.
 */
export function insightBase(): string {
  return (process.env.INSIGHT_URL || "https://unisafe.envelop.is").replace(/\/+$/, "");
}

const SOURCES: InsightSource[] = ["graph", "oracle", "chain", "lens"];

/**
 * Every indexed position of one manager, or one position with `salt`.
 *
 * Throws `InsightUnavailable` when the service is unreachable, slow, or answers with something this
 * module cannot read. The caller falls back to the oracle directly, which is what the app did before
 * this path existed — so a service outage costs provenance, not history.
 */
export async function fetchInsightHistory(
  chainId: number,
  manager: Address,
  salt?: Hex,
): Promise<InsightHistory> {
  const url = new URL(`${insightBase()}/v2/managers/${chainId}/${manager}/history`);
  if (salt) url.searchParams.set("salt", salt);

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    throw new InsightUnavailable(e instanceof Error ? e.message : "insight request failed");
  }
  if (!res.ok) throw new InsightUnavailable(`insight ${res.status}`);

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new InsightUnavailable("insight returned malformed JSON");
  }
  if (!json || typeof json !== "object") throw new InsightUnavailable("insight returned a non-object");

  const body = json as {
    source?: unknown;
    indexed_to_block?: unknown;
    degraded?: unknown;
    positions?: unknown;
  };

  // An unknown source name is a contract change, not an answer to render: the app decides what to
  // show a user from this value, and guessing at an unfamiliar one would put a caption on data whose
  // provenance nobody knows.
  if (typeof body.source !== "string" || !SOURCES.includes(body.source as InsightSource)) {
    throw new InsightUnavailable(`insight answered with an unknown source: ${String(body.source)}`);
  }
  if (!Array.isArray(body.positions)) throw new InsightUnavailable("insight answered without positions");

  const degraded = Array.isArray(body.degraded)
    ? (body.degraded as unknown[]).flatMap((d) => {
        if (!d || typeof d !== "object") return [];
        const { source, reason } = d as { source?: unknown; reason?: unknown };
        return typeof source === "string" && typeof reason === "string" ? [{ source, reason }] : [];
      })
    : [];

  return {
    source: body.source as InsightSource,
    indexedToBlock: typeof body.indexed_to_block === "number" ? body.indexed_to_block : undefined,
    degraded,
    positions: body.positions as OraclePosition[],
  };
}
