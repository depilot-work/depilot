import type { Address, Hex } from "viem";
import type { HistoryEvent, PositionHistory } from "@/lib/data/positionHistory";
import type { OracleHistoryEvent, OraclePosition } from "@/lib/data/positionHistoryOracle";

// Browser side of the indexed history path: calls OUR proxy (/api/managers/[chainId]/[manager]/
// history), never an upstream directly, and turns its decimal strings back into the bigints the rest
// of the app works in. The proxy asks lp-insight first (Substreams index, then the Envelop oracle,
// then its own scan) and falls back to the oracle when the service itself is unreachable.
//
// One request per MANAGER rather than per position. The oracle is keyed that way on purpose — a
// manager card renders several positions at once, and per position would be N requests per screen.
//
// The three-valued contract survives the trip: an answering source with an empty `positions` is a real
// answer ("the index knows this manager and has nothing"), while `source: "unsupported"` means no
// source could answer and the caller should run the on-chain scan.
//
// Which source answered is carried through rather than flattened, because the app shows it: "from the
// index, current to block N" and "from the oracle" are different promises to a person reading a
// position's history, and until now the app made the stronger one silently.

/**
 * `graph` = the Substreams index, `oracle` = the Depilot history API, `chain` = lp-insight's own log
 * scan, `lens` = read straight from the contract. The names are the service's, not ours.
 */
export type HistorySource = "graph" | "oracle" | "chain" | "lens";

export type ManagerHistory = {
  source: HistorySource | "unsupported";
  /** Head of the index that answered. Only present with `graph`. */
  indexedToBlock?: number;
  /** Sources ahead of the answering one, and why each declined. Empty when the first choice answered. */
  degraded?: { source: string; reason: string }[];
  /** Keyed by LOWERCASED salt. A salt absent from here is one the index cannot answer for. */
  positions: Record<string, PositionHistory>;
  /** The oracle answered from a snapshot kept while its upstream was failing. Real, possibly stale. */
  stale?: boolean;
  reason?: string;
};

const UNSUPPORTED = (reason: string): ManagerHistory => ({ source: "unsupported", positions: {}, reason });

/**
 * Every indexed position of one manager.
 *
 * Never throws: an unreachable proxy is just another "the index cannot answer", and the caller has a
 * working fallback. Throwing would surface a red error on a card that is about to render fine from
 * the on-chain scan.
 */
export async function fetchManagerHistoryFromApi(
  chainId: number,
  manager: Address,
): Promise<ManagerHistory> {
  let json: unknown;
  try {
    const res = await fetch(`/api/managers/${chainId}/${manager}/history`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return UNSUPPORTED(`history route ${res.status}`);
    json = await res.json();
  } catch (e) {
    return UNSUPPORTED(e instanceof Error ? e.message : "history request failed");
  }

  if (!json || typeof json !== "object") return UNSUPPORTED("malformed history response");
  const body = json as {
    source?: unknown;
    positions?: unknown;
    stale?: unknown;
    reason?: unknown;
    indexedToBlock?: unknown;
    degraded?: unknown;
  };
  const answered = ["graph", "oracle", "chain", "lens"].includes(body.source as string);
  if (!answered) {
    return UNSUPPORTED(typeof body.reason === "string" ? body.reason : "index cannot answer");
  }

  const positions: Record<string, PositionHistory> = {};
  if (Array.isArray(body.positions)) {
    for (const raw of body.positions as OraclePosition[]) {
      if (!raw || typeof raw.salt !== "string") continue;
      positions[raw.salt.toLowerCase()] = toPositionHistory(raw);
    }
  }
  return {
    source: body.source as HistorySource,
    indexedToBlock: typeof body.indexedToBlock === "number" ? body.indexedToBlock : undefined,
    degraded: Array.isArray(body.degraded) ? (body.degraded as { source: string; reason: string }[]) : undefined,
    positions,
    stale: body.stale === true,
  };
}

/**
 * One indexed position in the shape the card already renders.
 *
 * `truncated` is always false: an index has the whole history, which is the point — the "some earlier
 * history may be omitted" caveat and the distorted fee totals behind it belong to the scan path only.
 *
 * `block` is deliberately not synthesised. The oracle does not send block numbers and nothing renders
 * them; the scan path needs them to look timestamps up, which the index has already done.
 */
export function toPositionHistory(p: OraclePosition): PositionHistory {
  const events: HistoryEvent[] = p.events.map(toHistoryEvent);

  // Both sides or neither: a basket with one known leg is not a basket, and the impermanent-loss
  // comparison it feeds would silently price the position as if the missing side were free.
  const entry =
    p.entryAmount0 !== undefined && p.entryAmount1 !== undefined
      ? { amount0: BigInt(p.entryAmount0), amount1: BigInt(p.entryAmount1) }
      : undefined;

  return {
    events,
    entry,
    lifetimeFees0: BigInt(p.lifetimeFees0),
    lifetimeFees1: BigInt(p.lifetimeFees1),
    truncated: false,
    ...(p.poolId !== undefined ? { poolId: p.poolId } : {}),
    ...(p.openedAt !== undefined ? { openedAt: p.openedAt } : {}),
    ...(p.lives
      ? {
          lives: p.lives.map((l) => ({
            ...(l.openedAt !== undefined ? { openedAt: l.openedAt } : {}),
            closed: l.closed,
            ...(l.entryAmount0 !== undefined && l.entryAmount1 !== undefined
              ? { entry: { amount0: BigInt(l.entryAmount0), amount1: BigInt(l.entryAmount1) } }
              : {}),
            lifetimeFees0: BigInt(l.lifetimeFees0),
            lifetimeFees1: BigInt(l.lifetimeFees1),
          })),
        }
      : {}),
  };
}

function toHistoryEvent(e: OracleHistoryEvent): HistoryEvent {
  const out: HistoryEvent = { kind: e.kind };
  if (e.time !== undefined) out.time = e.time;
  if (e.fees0 !== undefined) out.fees0 = BigInt(e.fees0);
  if (e.fees1 !== undefined) out.fees1 = BigInt(e.fees1);
  if (e.tickLower !== undefined) out.tickLower = e.tickLower;
  if (e.tickUpper !== undefined) out.tickUpper = e.tickUpper;
  if (e.direction !== undefined) out.direction = e.direction;
  if (e.counterpartSalt !== undefined) out.counterpartSalt = e.counterpartSalt;
  if (e.liquidity !== undefined) out.liquidity = BigInt(e.liquidity);
  return out;
}

/** The key `ManagerHistory.positions` is indexed by. */
export function saltKey(salt: Hex): string {
  return salt.toLowerCase();
}
