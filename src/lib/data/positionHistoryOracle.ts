import { isAddress, type Address, type Hex } from "viem";
import { envelopApiBase } from "@/lib/data/envelopOracle";

// Position history via the Envelop oracle — the fast path that replaces scanning logs from the
// browser (see lib/data/positionHistory.ts for the fallback and tasks/task_047_log_scan_burst.md for
// what it costs: 183 RPC calls per "Load history" click, 57 of them answered with HTTP 429).
//
// `GET /v2/managers/{chain_id}/{manager_address}/history` is public and keyed by MANAGER, returning
// an array with one entry per position (`salt`). That granularity is the point: a manager card shows
// several positions at once, so one request serves the whole card. `?salt=` narrows it to one.
// Contract: https://api.envelop.is/openapi.json, operationId `v2_manager_position_history`.
//
// Amounts arrive as base-unit decimal strings because they are uint256 and JSON has no bigint; they
// are kept as strings all the way through this module and the proxy route, and only become bigint in
// the client mapper. Anything that is not a plain run of digits is dropped rather than coerced — a
// malformed amount must not reach `BigInt()`, which throws.

const REQUEST_TIMEOUT_MS = 8_000;
// The endpoint's own ceiling is 100 (default 20). A manager with more than 500 positions stops paging
// rather than hanging the request; nothing near that exists today.
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/** One event on a position's timeline. Amounts are base-unit decimal strings. */
export type OracleHistoryEvent = {
  kind: "open" | "fees" | "reinvest" | "recenter" | "move";
  /** Unix seconds. Absent where the oracle has no block-time feed for the chain (1, 42161, and since 2026-10-11 130 and 8453 have one). */
  time?: number;
  fees0?: string;
  fees1?: string;
  tickLower?: number;
  tickUpper?: number;
  /** `move` only (task_165): liquidity left this position (`out`) or arrived in it (`in`). */
  direction?: "in" | "out";
  /** `move` only: the salt on the other side. */
  counterpartSalt?: Hex;
  /** `move` only: the liquidity moved, base-10 string (uint128). */
  liquidity?: string;
};

/** One position (one salt) with its whole history. */
export type OraclePosition = {
  chainId: number;
  manager: Address;
  salt: Hex;
  /** For a Volatile manager this is the ONLY source of the salt → poolId link: there the salt is
   *  chosen by the caller and no manager event ever emits the pair. */
  poolId?: Hex;
  openedAt?: number;
  /** Absent means the price to split the liquidity by was unavailable at that block — NOT zero. */
  entryAmount0?: string;
  entryAmount1?: string;
  /** Never absent: no fee events means exactly "0". */
  lifetimeFees0: string;
  lifetimeFees1: string;
  /** Ascending by (block, log index); the synthetic `open` marker is first. */
  events: OracleHistoryEvent[];
  /**
   * The openings of this salt, oldest first (apiservice task 012). A salt is reopened when its
   * liquidity returned to zero and something was added again — every "withdraw all, allocate
   * again" on a Stable manager, where salt = poolId. The per-salt fields above sum every opening;
   * these cut them apart. Absent when the source does not send them or could not cut the salt.
   */
  lives?: OracleLife[];
};

/** One opening of a salt. Amounts are base-unit strings; absent entry = unknown, never zero. */
export type OracleLife = {
  openedAt?: number;
  /** Absent while the opening is still open. */
  closedAt?: number;
  closed: boolean;
  poolId?: Hex;
  entryAmount0?: string;
  entryAmount1?: string;
  lifetimeFees0: string;
  lifetimeFees1: string;
};

/**
 * The index cannot answer for this manager.
 *
 * `deterministic` separates "asked and told no" (400 unindexed chain, 404 unknown manager or unknown
 * salt) from "could not ask" (5xx, timeout, network). Both send the caller to the on-chain scan, but
 * only the second is worth retrying or answering from a stale snapshot.
 */
export class OracleHistoryUnavailable extends Error {
  constructor(
    message: string,
    readonly deterministic: boolean,
  ) {
    super(message);
    this.name = "OracleHistoryUnavailable";
  }
}

/** Every position of one manager, or just one when `salt` is given. */
export async function fetchManagerHistory(
  chainId: number,
  manager: Address,
  salt?: Hex,
): Promise<OraclePosition[]> {
  const out: OraclePosition[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = new URL(`${envelopApiBase()}/v2/managers/${chainId}/${manager}/history`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("size", String(PAGE_SIZE));
    if (salt) url.searchParams.set("salt", salt);

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      throw new OracleHistoryUnavailable(e instanceof Error ? e.message : "oracle request failed", false);
    }

    if (res.status === 400 || res.status === 404) {
      // 400: this chain carries no LP indexing. 404: not a known LP manager, or no position under
      // that salt. Both are the index answering "not me" rather than failing, and neither is
      // recoverable by retrying or by serving an older snapshot.
      throw new OracleHistoryUnavailable(`envelop oracle ${res.status}`, true);
    }
    if (!res.ok) throw new OracleHistoryUnavailable(`envelop oracle ${res.status}`, false);

    const rows = await res.json();
    out.push(...toOraclePositions(rows));
    // Count the RAW rows: a row this build cannot map still occupies a slot in the page, and counting
    // the mapped ones would stop paging with pages still to come.
    if (!Array.isArray(rows) || rows.length < PAGE_SIZE) break;
  }

  return out;
}

const KINDS = new Set(["open", "fees", "reinvest", "recenter", "move"]);
// Plain base-10 digits only: no 0x, no sign, no exponent, no decimal point. This is the guard in
// front of every BigInt() downstream.
const DECIMAL = /^\d+$/;

const amount = (v: unknown): string | undefined =>
  typeof v === "string" && DECIMAL.test(v) ? v : undefined;

const int = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) ? v : undefined;

const hex32 = (v: unknown): Hex | undefined =>
  typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as Hex) : undefined;

/**
 * Map the payload onto our shape.
 *
 * Drops what it cannot map rather than guessing, the same way `toOracleManagers` does. A dropped
 * position is not silently rendered as empty: the client keys positions by salt, so a salt missing
 * from the response is treated as "the index cannot answer for this one" and falls back to the scan.
 */
export function toOraclePositions(json: unknown): OraclePosition[] {
  if (!Array.isArray(json)) return [];
  const out: OraclePosition[] = [];

  for (const raw of json) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;

    const chainId = int(row.chain_id);
    if (chainId === undefined || chainId <= 0) continue;

    const address = row.manager_address;
    if (typeof address !== "string" || !isAddress(address)) continue;

    const salt = hex32(row.salt);
    if (salt === undefined) continue;

    out.push({
      chainId,
      manager: address as Address,
      salt,
      poolId: hex32(row.pool_id),
      openedAt: int(row.opened_at),
      entryAmount0: amount(row.entry_amount0),
      entryAmount1: amount(row.entry_amount1),
      // Defaulted rather than dropped: the endpoint documents these as never null, and a position
      // that has earned nothing is the common case, not a broken row.
      lifetimeFees0: amount(row.lifetime_fees0) ?? "0",
      lifetimeFees1: amount(row.lifetime_fees1) ?? "0",
      events: toHistoryEvents(row.events),
      ...withLives(row.lives),
    });
  }

  return out;
}

/**
 * `lives` as the API sends them, or nothing. Any malformed entry drops the whole list rather than
 * the entry: a list with a hole would read as fewer openings, and the client would cut the fees
 * in the wrong place. `null` from the API ("cannot cut this salt") is the same as absent.
 */
function withLives(json: unknown): { lives?: OracleLife[] } {
  if (!Array.isArray(json)) return {};
  const lives: OracleLife[] = [];
  for (const raw of json) {
    if (!raw || typeof raw !== "object") return {};
    const row = raw as Record<string, unknown>;
    const fees0 = amount(row.lifetime_fees0);
    const fees1 = amount(row.lifetime_fees1);
    if (fees0 === undefined || fees1 === undefined) return {};
    const openedAt = int(row.opened_at);
    const closedAt = int(row.closed_at);
    const poolId = hex32(row.pool_id);
    const entry0 = amount(row.entry_amount0);
    const entry1 = amount(row.entry_amount1);
    lives.push({
      ...(openedAt !== undefined ? { openedAt } : {}),
      ...(closedAt !== undefined ? { closedAt } : {}),
      closed: row.closed_block !== null && row.closed_block !== undefined,
      ...(poolId !== undefined ? { poolId } : {}),
      ...(entry0 !== undefined && entry1 !== undefined ? { entryAmount0: entry0, entryAmount1: entry1 } : {}),
      lifetimeFees0: fees0,
      lifetimeFees1: fees1,
    });
  }
  return { lives };
}

function toHistoryEvents(json: unknown): OracleHistoryEvent[] {
  if (!Array.isArray(json)) return [];
  const out: OracleHistoryEvent[] = [];

  for (const raw of json) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;

    const kind = row.kind;
    // An event kind this build predates is skipped, not rendered raw: the chart layer switches on
    // `kind` and would silently place it as a fee point of zero.
    if (typeof kind !== "string" || !KINDS.has(kind)) continue;

    const event: OracleHistoryEvent = { kind: kind as OracleHistoryEvent["kind"] };
    const time = int(row.time);
    if (time !== undefined) event.time = time;

    if (kind === "fees") {
      const fees0 = amount(row.fees0);
      const fees1 = amount(row.fees1);
      if (fees0 !== undefined) event.fees0 = fees0;
      if (fees1 !== undefined) event.fees1 = fees1;
    } else if (kind === "recenter") {
      const tickLower = int(row.tick_lower);
      const tickUpper = int(row.tick_upper);
      if (tickLower !== undefined) event.tickLower = tickLower;
      if (tickUpper !== undefined) event.tickUpper = tickUpper;
    } else if (kind === "move") {
      // A move with no direction says nothing usable about this position: skipped, like an unknown kind.
      if (row.direction !== "in" && row.direction !== "out") continue;
      event.direction = row.direction;
      const counterpart = hex32(row.counterpart_salt);
      if (counterpart !== undefined) event.counterpartSalt = counterpart;
      const liquidity = amount(row.liquidity);
      if (liquidity !== undefined) event.liquidity = liquidity;
    }

    out.push(event);
  }

  return out;
}
