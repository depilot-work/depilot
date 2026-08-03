import type { Address, Hex, PublicClient } from "viem";
import {
  OracleHistoryUnavailable,
  fetchManagerHistory,
  type OraclePosition,
} from "@/lib/data/positionHistoryOracle";
import { fetchPositionHistory, type HistoryClient } from "@/lib/data/positionHistory";

// Realised position history: what a position opened with, what it has actually EARNED, and when each
// thing happened.
//
// None of that is contract state. `get_portfolio` and `list_positions` return `fees0`/`fees1`, which
// are the fees a position is holding RIGHT NOW — claim, reinvest or recenter resets them to zero — so
// they answer "what can I collect", never "what has this made". The difference is unbounded: a manager
// that has collected every week for a year reports near-zero uncollected fees.
//
// Two sources, in order:
//
//   1. The Envelop oracle (api.envelop.is), which indexes the managers' events. One HTTP request for a
//      whole manager. This is the ONLY HTTP dependency in this server, and its blast radius is small
//      by construction: it produces numbers the agent reports, never calldata. Transactions are still
//      built and simulated locally from RPC.
//   2. The on-chain log scan, as a fallback — the same code the web app falls back to. Correct, and
//      expensive: hundreds of eth_getLogs, which is why it is second and why rpcBudget paces it.
//
// The three-valued contract from the web side is preserved, because collapsing it is what makes an
// agent lie. An indexed manager with no events is a real answer ("nothing has happened yet"). An index
// that cannot answer is NOT that — it falls through to the scan. A caller must never see an empty list
// that actually meant "I could not look".

export type HistoryEventOut = {
  kind: "open" | "fees" | "reinvest" | "recenter";
  /** Unix seconds. Absent where the source has no block time for that block. */
  time?: number;
  fees0?: string;
  fees1?: string;
  tickLower?: number;
  tickUpper?: number;
};

export type PositionHistoryOut = {
  salt: Hex;
  poolId?: Hex;
  openedAt?: number;
  /** Base-unit decimal strings. Absent means unknown — NOT zero. */
  entryAmount0?: string;
  entryAmount1?: string;
  /** Base-unit decimal strings, never absent: no fee events means exactly "0". */
  lifetimeFees0: string;
  lifetimeFees1: string;
  events: HistoryEventOut[];
  /** True only on the scan path, when the scan window was capped and history may be incomplete. */
  truncated?: boolean;
};

export type HistoryResult = {
  source: "oracle" | "chain";
  positions: PositionHistoryOut[];
  /** Why the oracle did not answer, when the scan had to be used. */
  fallbackReason?: string;
};

const fromOracle = (p: OraclePosition): PositionHistoryOut => ({
  salt: p.salt,
  poolId: p.poolId,
  openedAt: p.openedAt,
  entryAmount0: p.entryAmount0,
  entryAmount1: p.entryAmount1,
  lifetimeFees0: p.lifetimeFees0,
  lifetimeFees1: p.lifetimeFees1,
  events: p.events,
});

export type HistoryOptions = {
  oracle: { baseUrl: string; enabled: boolean };
  /** Factory deployment block — the scan cannot start earlier than the first manager. */
  fromBlock?: bigint;
};

/**
 * History for one manager, or for one position when `salt` is given.
 *
 * `salt` is required for the scan path: that code walks one position's events and needs to know which.
 * So a manager-wide request with the oracle unavailable is an error the agent can act on, not a
 * silently narrower answer.
 */
export async function positionHistory(
  client: PublicClient,
  chainId: number,
  manager: Address,
  salt: Hex | undefined,
  opts: HistoryOptions,
): Promise<HistoryResult> {
  let fallbackReason: string;

  if (opts.oracle.enabled) {
    // The wrapper reads its base URL from ENVELOP_API_URL; the config field is the documented knob, so
    // it wins. Set before the call rather than threaded through, because the same module serves the
    // web app, where the value comes from the deployment's env.
    const previous = process.env.ENVELOP_API_URL;
    process.env.ENVELOP_API_URL = opts.oracle.baseUrl;
    try {
      const positions = await fetchManagerHistory(chainId, manager, salt);
      return { source: "oracle", positions: positions.map(fromOracle) };
    } catch (e) {
      // deterministic = the index answered "not me" (chain not indexed, manager or salt unknown).
      // Anything else is "could not ask". Both fall through to the scan; only the wording differs.
      fallbackReason =
        e instanceof OracleHistoryUnavailable
          ? `${e.message}${e.deterministic ? " (the index does not cover this manager)" : " (the index could not be reached)"}`
          : `oracle request failed: ${(e as Error).message}`;
    } finally {
      if (previous === undefined) delete process.env.ENVELOP_API_URL;
      else process.env.ENVELOP_API_URL = previous;
    }
  } else {
    fallbackReason = "oracle disabled in config (oracle.enabled = false)";
  }

  if (!salt) {
    throw new Error(
      `Cannot read this manager's history: ${fallbackReason}. The on-chain fallback works one position ` +
        `at a time — call again with a salt from list_positions.`,
    );
  }

  const scanned = await fetchPositionHistory(
    client as unknown as HistoryClient,
    manager,
    salt,
    0n,
    opts.fromBlock ?? 0n,
  );

  return {
    source: "chain",
    fallbackReason,
    positions: [
      {
        salt,
        openedAt: scanned.events.find((e) => e.kind === "open")?.time,
        entryAmount0: scanned.entry ? scanned.entry.amount0.toString() : undefined,
        entryAmount1: scanned.entry ? scanned.entry.amount1.toString() : undefined,
        lifetimeFees0: scanned.lifetimeFees0.toString(),
        lifetimeFees1: scanned.lifetimeFees1.toString(),
        events: scanned.events.map((e) => ({
          kind: e.kind,
          time: e.time,
          ...(e.fees0 !== undefined ? { fees0: e.fees0.toString() } : {}),
          ...(e.fees1 !== undefined ? { fees1: e.fees1.toString() } : {}),
          ...(e.tickLower !== undefined ? { tickLower: e.tickLower } : {}),
          ...(e.tickUpper !== undefined ? { tickUpper: e.tickUpper } : {}),
        })),
        truncated: scanned.truncated,
      },
    ],
  };
}
