import type { Address, Hex } from "viem";
import { buildSegments, type Segment } from "@/lib/data/segments";
import { parseChange, type ChainLedger, type Flow } from "./scanner.js";

/** A position as the lens reports it, at the ledger's cursor: what the ledger must add up to. */
export type LivePosition = { salt: Hex; tickLower: number; tickUpper: number; liquidity: bigint };

export type LedgerAnswer = {
  chainId: number;
  manager: Address;
  /** `complete`: every open position's liquidity and range are explained by the changes read.
   *  `incomplete`: some are not — segments are withheld for those salts (a partial history that looks
   *  whole is worse than none). `scanning`: the scanner has not reached the manager's present yet. */
  status: "complete" | "incomplete" | "scanning";
  /** Last block the ledger has read completely. */
  cursor: string;
  positions: { salt: Hex; poolId: Hex; segments: Segment[]; verified: boolean }[];
  /** Net flows per currency (lowercased address, the zero address = native), base units. */
  flows: Record<string, { deposited: bigint; withdrawn: bigint }>;
  flowList: Flow[];
  mismatches: { salt: Hex; reason: string }[];
};

/**
 * One manager's segments and flows from a chain's ledger, checked against the lens at the cursor.
 *
 * The check is exact for liquidity: Σ ΔL of a salt must equal the liquidity the contract reports, and
 * the open segment's ticks must be the position's. Idle balances cannot be checked that way (swaps and
 * fees move them too), so the flows rest on the scanner having read every chunk, which its cursor
 * guarantees.
 */
export function ledgerAnswer(
  ledger: ChainLedger,
  manager: Address,
  live: LivePosition[] | undefined,
  head: bigint,
  maxLagBlocks: bigint,
): LedgerAnswer {
  const m = manager.toLowerCase();
  const cursor = BigInt(ledger.cursor);
  const known = ledger.managers.includes(m);
  const changes = (ledger.changes[m] ?? []).map(parseChange);
  const bySalt = new Map<string, typeof changes>();
  for (const c of changes) {
    const list = bySalt.get(c.salt) ?? [];
    list.push(c);
    bySalt.set(c.salt, list);
  }

  const flowList = ledger.flows[m] ?? [];
  const flows: LedgerAnswer["flows"] = {};
  for (const f of flowList) {
    const t = (flows[f.currency] ??= { deposited: 0n, withdrawn: 0n });
    if (f.kind === "deposit") t.deposited += BigInt(f.amount);
    else t.withdrawn += BigInt(f.amount);
  }

  const mismatches: LedgerAnswer["mismatches"] = [];
  const positions: LedgerAnswer["positions"] = [];
  const liveBySalt = new Map((live ?? []).map((p) => [p.salt.toLowerCase(), p]));
  const salts = new Set([...bySalt.keys(), ...liveBySalt.keys()]);
  for (const salt of salts) {
    const list = bySalt.get(salt) ?? [];
    const segments = buildSegments(list);
    const p = liveBySalt.get(salt);
    const sum = list.reduce((a, c) => a + c.liquidityDelta, 0n);
    const last = segments[segments.length - 1];
    let verified = live !== undefined;
    if (live !== undefined) {
      const want = p?.liquidity ?? 0n;
      if (sum !== want) {
        verified = false;
        mismatches.push({ salt: salt as Hex, reason: `ledger liquidity ${sum} ≠ contract ${want}` });
      } else if (p && want > 0n && (!last || last.closed || last.tickLower !== p.tickLower || last.tickUpper !== p.tickUpper)) {
        verified = false;
        mismatches.push({ salt: salt as Hex, reason: "open segment's range is not the position's" });
      }
    }
    positions.push({ salt: salt as Hex, poolId: (list[0]?.poolId ?? "0x") as Hex, segments: verified ? segments : [], verified });
  }

  const status = !known || head - cursor > maxLagBlocks ? "scanning" : live === undefined || mismatches.length ? "incomplete" : "complete";
  return { chainId: ledger.chainId, manager, status, cursor: ledger.cursor, positions, flows, flowList, mismatches };
}

/**
 * What was put in and taken out, in USD at the time of each (task_300): the sum of the flows' own values.
 * `flowsUsd` only when every flow is priced — a total with a hole in it would read as a smaller deposit;
 * otherwise `unpriced` names the currencies that have no price yet (or none at all).
 */
export function flowsUsd(list: readonly Flow[]): { flowsUsd?: { deposited: number; withdrawn: number }; unpriced: string[] } {
  const unpriced = [...new Set(list.filter((f) => f.valueUsd === undefined).map((f) => f.currency))];
  if (unpriced.length) return { unpriced };
  let deposited = 0;
  let withdrawn = 0;
  for (const f of list) {
    if (f.kind === "deposit") deposited += f.valueUsd!;
    else withdrawn += f.valueUsd!;
  }
  return { flowsUsd: { deposited, withdrawn }, unpriced: [] };
}

const big = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/** JSON for REST and MCP: bigints as base-10 strings. */
export function ledgerToJson(a: LedgerAnswer) {
  return JSON.parse(JSON.stringify(a, big)) as Record<string, unknown>;
}
