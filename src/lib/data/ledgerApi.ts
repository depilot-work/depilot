import type { Address, Hex } from "viem";
import type { Segment } from "@/lib/data/segments";

// The manager ledger from lp-insight (task_289): segments per position and deposits per currency.
// Base-10 strings on the wire, bigints here.

export type ManagerLedger = {
  status: "complete" | "incomplete" | "scanning" | "unavailable";
  positions: Map<string, { segments: Segment[]; verified: boolean }>;
  /** Lowercased currency (zero address = native) → base units. */
  flows: Map<string, { deposited: bigint; withdrawn: bigint }>;
  /** Every deposit and withdrawal, each with its USD value at its block once priced (task_300). */
  flowList: LedgerFlow[];
  /** Deposited and withdrawn in USD at the time of each — only when every flow is priced. */
  flowsUsd?: { deposited: number; withdrawn: number };
  /** Currencies with a flow that has no price yet. */
  unpriced: string[];
  /** Of those, the ones no source has a price for (the rest are still being priced). */
  noPrice: string[];
  /** The last block the ledger has read (task_326); absent from an insight that does not send it. */
  cursor?: bigint;
  reason?: string;
};

/**
 * The ledger has not reached `block` — the last transaction this tab confirmed on the manager — so its
 * deposits predate the balances on screen (task_326). Without a cursor or a block there is nothing to
 * compare, and the ledger is taken as it comes, as before.
 */
export function ledgerBehind(ledger: ManagerLedger | undefined, block: bigint | undefined): boolean {
  return block !== undefined && ledger?.cursor !== undefined && ledger.cursor < block;
}

export type LedgerFlow = { block: bigint; kind: "deposit" | "withdraw"; currency: string; amount: bigint; valueUsd?: number };

const UNAVAILABLE = (reason: string): ManagerLedger => ({
  status: "unavailable",
  positions: new Map(),
  flows: new Map(),
  flowList: [],
  unpriced: [],
  noPrice: [],
  reason,
});

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const lowerList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase()) : []);

type WireExit = { block: string; time?: number; tx: Hex; fraction: number; out0: string; out1: string; basis0: string; basis1: string; sqrtPriceX96: string };
type WireSegment = {
  startBlock: string;
  startTime?: number;
  startTx: Hex;
  poolId: Hex;
  tickLower: number;
  tickUpper: number;
  basis0: string;
  basis1: string;
  liquidity: string;
  in0: string;
  in1: string;
  start0: string;
  start1: string;
  exits: WireExit[];
  closed: boolean;
};

/** @internal exported for tests. */
export function parseLedger(json: unknown): ManagerLedger {
  if (!json || typeof json !== "object") return UNAVAILABLE("not an object");
  const b = json as { status?: string; positions?: unknown; flows?: unknown; flowList?: unknown; flowsUsd?: unknown; unpriced?: unknown; noPrice?: unknown; cursor?: unknown; error?: string };
  if (b.status !== "complete" && b.status !== "incomplete" && b.status !== "scanning") return UNAVAILABLE(b.error ?? "no status");
  const positions = new Map<string, { segments: Segment[]; verified: boolean }>();
  for (const p of Array.isArray(b.positions) ? (b.positions as { salt: string; verified: boolean; segments: WireSegment[] }[]) : []) {
    if (typeof p?.salt !== "string" || !Array.isArray(p.segments)) continue;
    positions.set(p.salt.toLowerCase(), {
      verified: p.verified === true,
      segments: p.segments.map((s) => ({
        ...s,
        startBlock: BigInt(s.startBlock),
        basis0: BigInt(s.basis0),
        basis1: BigInt(s.basis1),
        liquidity: BigInt(s.liquidity),
        in0: BigInt(s.in0),
        in1: BigInt(s.in1),
        start0: BigInt(s.start0),
        start1: BigInt(s.start1),
        exits: s.exits.map((e) => ({
          ...e,
          block: BigInt(e.block),
          out0: BigInt(e.out0),
          out1: BigInt(e.out1),
          basis0: BigInt(e.basis0),
          basis1: BigInt(e.basis1),
          sqrtPriceX96: BigInt(e.sqrtPriceX96),
        })),
      })),
    });
  }
  const flows = new Map<string, { deposited: bigint; withdrawn: bigint }>();
  if (b.flows && typeof b.flows === "object") {
    for (const [c, f] of Object.entries(b.flows as Record<string, { deposited: string; withdrawn: string }>)) {
      try {
        flows.set(c.toLowerCase(), { deposited: BigInt(f.deposited), withdrawn: BigInt(f.withdrawn) });
      } catch {
        // malformed amount — leave the currency out, which makes the comparison unavailable rather than wrong
        return UNAVAILABLE(`bad flow for ${c}`);
      }
    }
  }
  const flowList: LedgerFlow[] = [];
  for (const f of Array.isArray(b.flowList) ? (b.flowList as Record<string, unknown>[]) : []) {
    if ((f?.kind !== "deposit" && f?.kind !== "withdraw") || typeof f.currency !== "string") continue;
    try {
      flowList.push({
        block: BigInt(f.block as string),
        kind: f.kind,
        currency: f.currency.toLowerCase(),
        amount: BigInt(f.amount as string),
        ...(finite(f.valueUsd) ? { valueUsd: f.valueUsd } : {}),
      });
    } catch {
      return UNAVAILABLE("bad flow entry");
    }
  }
  const u = b.flowsUsd as { deposited?: unknown; withdrawn?: unknown } | undefined;
  const flowsUsd = u && finite(u.deposited) && finite(u.withdrawn) ? { deposited: u.deposited, withdrawn: u.withdrawn } : undefined;
  // An older insight sends no prices at all: every currency with a flow is then "not priced yet".
  const unpriced = b.flowsUsd === undefined && b.unpriced === undefined ? [...new Set(flowList.map((f) => f.currency))] : lowerList(b.unpriced);
  let cursor: bigint | undefined;
  try {
    cursor = typeof b.cursor === "string" || typeof b.cursor === "number" ? BigInt(b.cursor) : undefined;
  } catch {
    cursor = undefined;
  }
  return { status: b.status, positions, flows, flowList, flowsUsd, unpriced, noPrice: lowerList(b.noPrice), ...(cursor !== undefined ? { cursor } : {}) };
}

/**
 * Never throws: an unreachable ledger is "unavailable", and the card falls back to what it can say.
 * `fresh`: past the browser's HTTP cache (the route allows 30s) — while waiting for the ledger to reach a
 * transaction, a cached answer is the very one it is waiting to replace (task_326).
 */
export async function fetchManagerLedger(chainId: number, manager: Address, opts?: { fresh?: boolean }): Promise<ManagerLedger> {
  try {
    const res = await fetch(`/api/managers/${chainId}/${manager}/ledger`, {
      headers: { accept: "application/json" },
      ...(opts?.fresh ? { cache: "no-store" as const } : {}),
    });
    if (!res.ok) return UNAVAILABLE(`ledger route ${res.status}`);
    return parseLedger(await res.json());
  } catch (e) {
    return UNAVAILABLE(e instanceof Error ? e.message : "ledger request failed");
  }
}
