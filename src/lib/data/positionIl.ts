import type { HistoryEvent } from "@/lib/data/positionHistory";
import { impermanentLossDetail, type IlDetail } from "@/lib/data/positionHistory";
import { exitIlUsd, segmentIlNow, type Segment } from "@/lib/data/segments";

// Which impermanent loss a position card can honestly show (task_289), and against what.
//
//   ledger    — the position's segments from lp-insight, checked against the contract: the card shows
//               the OPEN segment against its own basis, and every closed stretch in dollars.
//   entry     — no ledger, but nothing has changed the position since it opened (no recenter, move or
//               reinvest in its history): the opening deposit is still its basis, so the old comparison
//               is the same comparison.
//   none      — neither: after a range change the opening deposit is not a baseline (part of it went
//               back to the manager's idle balance), and a number against it would be a false loss.

export type ClosedStretch = {
  from?: number;
  to?: number;
  tickLower: number;
  tickUpper: number;
  ilUsd?: number;
  /** Of what left this range, what did not go into the next one, per token (raw, may be negative after a swap). */
  toIdle0?: bigint;
  toIdle1?: bigint;
};

export type PositionIl = {
  source: "ledger" | "entry" | "none";
  /** The open segment (or, for `entry`, the whole position) against its basis at today's prices. */
  current?: IlDetail;
  /** When the open segment began (unix seconds). */
  since?: number;
  closed: ClosedStretch[];
  /** Closed stretches plus the open one, in USD. Undefined when any part cannot be priced. */
  lifetimeUsd?: number;
};

const CHANGES_RANGE = new Set(["recenter", "move", "reinvest"]);

export function positionIl(args: {
  segments?: Segment[];
  entry?: { amount0: bigint; amount1: bigint };
  events?: HistoryEvent[];
  now: { amount0: bigint; amount1: bigint };
  dec0: number;
  dec1: number;
  price0?: number;
  price1?: number;
}): PositionIl {
  const { segments, entry, events, now, dec0, dec1, price0, price1 } = args;
  if (segments && segments.length) {
    const open = segments[segments.length - 1].closed ? undefined : segments[segments.length - 1];
    const current = open ? segmentIlNow(open, now, dec0, dec1, price0, price1) : undefined;
    const closed: ClosedStretch[] = [];
    segments.forEach((s, i) => {
      const next = segments[i + 1];
      for (const e of s.exits) {
        const last = e === s.exits[s.exits.length - 1];
        const handover = last && next && next.startTx === e.tx;
        closed.push({
          from: s.startTime,
          to: e.time,
          tickLower: s.tickLower,
          tickUpper: s.tickUpper,
          ilUsd: exitIlUsd(e, dec0, dec1, price1),
          ...(handover ? { toIdle0: e.out0 - next.start0, toIdle1: e.out1 - next.start1 } : {}),
        });
      }
    });
    const parts = [...closed.map((c) => c.ilUsd), open ? current?.deltaUsd : 0];
    const lifetimeUsd = parts.every((x) => x !== undefined) ? (parts as number[]).reduce((a, b) => a + b, 0) : undefined;
    return { source: "ledger", current, since: open?.startTime, closed, lifetimeUsd };
  }
  if (entry && events && !events.some((e) => CHANGES_RANGE.has(e.kind))) {
    const current = impermanentLossDetail({ entry0: entry.amount0, entry1: entry.amount1, now0: now.amount0, now1: now.amount1, dec0, dec1, price0, price1 });
    return { source: "entry", current, closed: [], lifetimeUsd: current?.deltaUsd };
  }
  return { source: "none", closed: [] };
}
