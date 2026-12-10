import type { Address, Hex } from "viem";
import type { Segment } from "@/lib/data/segments";

// The manager ledger from lp-insight (task_289): segments per position and deposits per currency.
// Base-10 strings on the wire, bigints here.

export type ManagerLedger = {
  status: "complete" | "incomplete" | "scanning" | "unavailable";
  positions: Map<string, { segments: Segment[]; verified: boolean }>;
  /** Lowercased currency (zero address = native) → base units. */
  flows: Map<string, { deposited: bigint; withdrawn: bigint }>;
  reason?: string;
};

const UNAVAILABLE = (reason: string): ManagerLedger => ({ status: "unavailable", positions: new Map(), flows: new Map(), reason });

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
  const b = json as { status?: string; positions?: unknown; flows?: unknown; error?: string };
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
  return { status: b.status, positions, flows };
}

/** Never throws: an unreachable ledger is "unavailable", and the card falls back to what it can say. */
export async function fetchManagerLedger(chainId: number, manager: Address): Promise<ManagerLedger> {
  try {
    const res = await fetch(`/api/managers/${chainId}/${manager}/ledger`, { headers: { accept: "application/json" } });
    if (!res.ok) return UNAVAILABLE(`ledger route ${res.status}`);
    return parseLedger(await res.json());
  } catch (e) {
    return UNAVAILABLE(e instanceof Error ? e.message : "ledger request failed");
  }
}
