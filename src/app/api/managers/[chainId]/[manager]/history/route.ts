import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { isAddress, type Address, type Hex } from "viem";
import { parseChainId } from "@/lib/server/chainRoute";
import {
  fetchManagerHistory,
  OracleHistoryUnavailable,
  type OraclePosition,
} from "@/lib/data/positionHistoryOracle";
import { HISTORY_REVALIDATE_SECONDS } from "@config/discovery";

// Position history through the Envelop oracle. The browser GETs
// /api/managers/<chainId>/<manager>/history[?salt=…]; one request replaces the 183-call log scan the
// card runs today (tasks/task_047_log_scan_burst.md).
//
// Proxied rather than called from the browser, for the same reasons as /api/managers: this is the
// single place the upstream shape is normalised, and moving hosts or adding a key becomes an env
// change instead of a client release.
//
// THE CONTRACT IS THREE-VALUED, and collapsing any two of the states breaks something:
//
//   source: "oracle", positions: [...]   authoritative — render, no caveat
//   source: "oracle", positions: []      a REAL answer: the manager is known and the index has
//                                        nothing for it. Render "no activity yet"; do NOT fall back.
//   source: "unsupported"                the index cannot answer — go run the on-chain scan
//
// The upstream expresses the same three as status codes, so the mapping is the job of this route:
// 200 (including an empty array) is a real answer, while 400 (chain not indexed), 404 (unknown
// manager or unknown salt) and 5xx all mean "unsupported". That asymmetry is deliberate on the oracle
// side: every error is recoverable because it sends the client to the scan, whereas a false empty
// answer is not — it would render "no activity" over a position with a year of history.

// Unlike /api/pools, an EMPTY answer here is cached like any other: a manager with no indexed
// positions is a real state, not a flapping upstream. What must never be cached is a failure, and
// unstable_cache does not store a rejected promise, so throwing is enough.
//
// The last successful snapshot per (chain, manager, salt) is kept in-process and served if the
// upstream later fails transiently. It is real history, just possibly a few minutes old, and serving
// it beats sending a whole screen of cards into the scan burst this feature exists to remove. A
// deterministic 400/404 does not reach it: "not indexed" and "unknown manager" are answers, not
// outages, and answering them from a stale snapshot would resurrect a manager the index has since
// been told nothing about.
const lastGood = new Map<string, { positions: OraclePosition[]; updatedAt: number }>();

function cachedHistory(chainId: number, manager: Address, salt?: Hex) {
  return unstable_cache(
    async () => ({
      positions: await fetchManagerHistory(chainId, manager, salt),
      updatedAt: Date.now(),
    }),
    ["manager-history", String(chainId), manager, salt ?? "all"],
    { revalidate: HISTORY_REVALIDATE_SECONDS, tags: [`history-${chainId}-${manager}`] },
  )();
}

export async function GET(
  req: Request,
  props: { params: Promise<{ chainId: string; manager: string }> },
) {
  const { chainId: rawChainId, manager: rawManager } = await props.params;

  const chainId = parseChainId(rawChainId);
  if (chainId === undefined) {
    return NextResponse.json({ error: `bad chainId ${rawChainId}` }, { status: 400 });
  }
  if (!isAddress(rawManager)) {
    return NextResponse.json({ error: `bad manager ${rawManager}` }, { status: 400 });
  }
  const manager = rawManager.toLowerCase() as Address;

  const rawSalt = new URL(req.url).searchParams.get("salt");
  if (rawSalt !== null && !/^0x[0-9a-fA-F]{64}$/.test(rawSalt)) {
    return NextResponse.json({ error: `bad salt ${rawSalt}` }, { status: 400 });
  }
  // Lowercased before it becomes part of the cache key, so ?salt=0xAB… and ?salt=0xab… are one entry
  // rather than two copies of the same history.
  const salt = rawSalt === null ? undefined : (rawSalt.toLowerCase() as Hex);
  const key = `${chainId}:${manager}:${salt ?? "all"}`;

  try {
    const data = await cachedHistory(chainId, manager, salt);
    lastGood.set(key, data);
    return NextResponse.json(
      { source: "oracle" as const, chainId, manager, ...data },
      // Position history is per-position, not per-wallet, so unlike /api/managers it is safe in a
      // shared/CDN cache.
      { headers: { "cache-control": "public, max-age=30, stale-while-revalidate=300" } },
    );
  } catch (e) {
    const deterministic = e instanceof OracleHistoryUnavailable && e.deterministic;
    const fallback = deterministic ? undefined : lastGood.get(key);
    if (fallback) {
      return NextResponse.json(
        { source: "oracle" as const, chainId, manager, ...fallback, stale: true },
        // Short window: the next request should try the upstream again soon.
        { headers: { "cache-control": "public, max-age=30" } },
      );
    }
    // A 200 on purpose, as in /api/managers: the caller has a working fallback, and an index that
    // does not cover this manager is not a server fault worth surfacing as a failed request.
    return NextResponse.json(
      {
        source: "unsupported" as const,
        chainId,
        manager,
        reason: e instanceof Error ? e.message : "oracle request failed",
        positions: [],
      },
      { headers: { "cache-control": "no-store" } },
    );
  }
}
