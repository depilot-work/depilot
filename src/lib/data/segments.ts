import { decodeEventLog, parseAbiItem, type Address, type Hex } from "viem";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@/lib/planner/allocate";

// Impermanent loss by SEGMENT (task_289).
//
// A position's IL used to be "what the position holds now" against "what went in when it opened". That
// holds until the first recenter, move or reinvest: from then on the position holds a different basket —
// part of it was swapped, part of it went back to the manager's idle balance — and the opening basket
// is no longer a fair baseline. A recenter that left 85% of the principal idle read as −73% on a position
// that was in fact ahead of holding (tasks/task_289).
//
// A segment is the stretch between two changes of the position's range. Inside it:
//   * an add at the SAME ticks (a top-up, a reinvest) grows the segment's basis by what it put in;
//   * a removal of a share f of the liquidity takes f of the basis with it; what it took out against
//     that share of the basis, at the price of that moment, is the IL realised by that exit;
//   * an add at OTHER ticks, or after the liquidity reached zero, starts a new segment.
// Amounts come from the PoolManager's ModifyLiquidity (ΔL + ticks) priced at the pool's sqrtPrice of
// that moment — exact up to the pool library's rounding, and principal only: fees never enter.

export const MODIFY_LIQUIDITY = parseAbiItem(
  "event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)",
);
export const POOL_SWAP = parseAbiItem(
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
);

/** One change of one position's liquidity, as the PoolManager recorded it, with the price it was made at. */
export type LiquidityChange = {
  block: bigint;
  /** Order inside the block (transaction index × 1e6 + log index), so same-block changes keep their order. */
  order: number;
  tx: Hex;
  time?: number;
  salt: Hex;
  poolId: Hex;
  tickLower: number;
  tickUpper: number;
  liquidityDelta: bigint;
  sqrtPriceX96: bigint;
};

/** A removal from a segment: what came out against the share of the basis it took. */
export type SegmentExit = {
  block: bigint;
  time?: number;
  tx: Hex;
  /** Share of the segment's liquidity this exit removed, 0..1. */
  fraction: number;
  out0: bigint;
  out1: bigint;
  basis0: bigint;
  basis1: bigint;
  sqrtPriceX96: bigint;
};

export type Segment = {
  startBlock: bigint;
  startTime?: number;
  startTx: Hex;
  poolId: Hex;
  tickLower: number;
  tickUpper: number;
  /** What the segment holds as its baseline NOW: everything put in, less the shares taken out. */
  basis0: bigint;
  basis1: bigint;
  liquidity: bigint;
  /** Everything put in over the segment's life (the open plus top-ups and reinvests). */
  in0: bigint;
  in1: bigint;
  /** What the opening add put in — against the exit of the segment before, what went back to idle. */
  start0: bigint;
  start1: bigint;
  exits: SegmentExit[];
  closed: boolean;
};

const cmp = (a: LiquidityChange, b: LiquidityChange) =>
  a.block === b.block ? a.order - b.order : a.block < b.block ? -1 : 1;

/** Token amounts a liquidity change moved, at the price it was made at. */
export function changeAmounts(c: Pick<LiquidityChange, "tickLower" | "tickUpper" | "liquidityDelta" | "sqrtPriceX96">) {
  const L = c.liquidityDelta < 0n ? -c.liquidityDelta : c.liquidityDelta;
  return getAmountsForLiquidity(c.sqrtPriceX96, getSqrtRatioAtTick(c.tickLower), getSqrtRatioAtTick(c.tickUpper), L);
}

/** Fold one position's liquidity changes into its segments, oldest first. */
export function buildSegments(changes: LiquidityChange[]): Segment[] {
  const out: Segment[] = [];
  let cur: Segment | undefined;
  for (const c of [...changes].sort(cmp)) {
    if (c.liquidityDelta === 0n) continue;
    const { amount0, amount1 } = changeAmounts(c);
    if (c.liquidityDelta > 0n) {
      const same = cur && !cur.closed && cur.tickLower === c.tickLower && cur.tickUpper === c.tickUpper && cur.poolId === c.poolId;
      if (!same) {
        if (cur && !cur.closed) cur.closed = true; // defensive: an add elsewhere while liquidity remained
        cur = {
          startBlock: c.block,
          startTime: c.time,
          startTx: c.tx,
          poolId: c.poolId,
          tickLower: c.tickLower,
          tickUpper: c.tickUpper,
          basis0: 0n,
          basis1: 0n,
          liquidity: 0n,
          in0: 0n,
          in1: 0n,
          start0: amount0,
          start1: amount1,
          exits: [],
          closed: false,
        };
        out.push(cur);
      }
      cur!.basis0 += amount0;
      cur!.basis1 += amount1;
      cur!.in0 += amount0;
      cur!.in1 += amount1;
      cur!.liquidity += c.liquidityDelta;
      continue;
    }
    // A removal: from the open segment at these ticks. One that matches none (history starting
    // mid-life) has no basis to measure against and is skipped rather than guessed.
    if (!cur || cur.closed || cur.tickLower !== c.tickLower || cur.tickUpper !== c.tickUpper || cur.liquidity <= 0n) continue;
    const removed = -c.liquidityDelta > cur.liquidity ? cur.liquidity : -c.liquidityDelta;
    const all = removed === cur.liquidity;
    const b0 = all ? cur.basis0 : (cur.basis0 * removed) / cur.liquidity;
    const b1 = all ? cur.basis1 : (cur.basis1 * removed) / cur.liquidity;
    cur.exits.push({
      block: c.block,
      time: c.time,
      tx: c.tx,
      fraction: Number(removed) / Number(cur.liquidity),
      out0: amount0,
      out1: amount1,
      basis0: b0,
      basis1: b1,
      sqrtPriceX96: c.sqrtPriceX96,
    });
    cur.basis0 -= b0;
    cur.basis1 -= b1;
    cur.liquidity -= removed;
    if (cur.liquidity === 0n) cur.closed = true;
  }
  return out;
}

/** The USD side of the token amounts, or undefined without both prices. */
const usdOf = (a0: bigint, a1: bigint, dec0: number, dec1: number, p0?: number, p1?: number) =>
  p0 === undefined || p1 === undefined ? undefined : (Number(a0) / 10 ** dec0) * p0 + (Number(a1) / 10 ** dec1) * p1;

/**
 * IL an exit realised, in USD: what came out minus what that share of the basis would have been worth,
 * both at the price OF THE EXIT (the pool's, in token1), then valued at token1's price today. Negative
 * = the stretch in the pool did worse than holding its basis.
 */
export function exitIlUsd(e: SegmentExit, dec0: number, dec1: number, price1Usd?: number): number | undefined {
  if (price1Usd === undefined) return undefined;
  const p = (Number(e.sqrtPriceX96) / 2 ** 96) ** 2; // token1 raw per token0 raw
  const delta1Raw = Number(e.out0 - e.basis0) * p + Number(e.out1 - e.basis1);
  return (delta1Raw / 10 ** dec1) * price1Usd;
}

/**
 * The open segment against its basis at today's prices — the IL the card shows. Undefined without
 * prices or without a basis.
 */
export function segmentIlNow(
  s: Pick<Segment, "basis0" | "basis1">,
  now: { amount0: bigint; amount1: bigint },
  dec0: number,
  dec1: number,
  price0?: number,
  price1?: number,
): { pct: number; lpUsd: number; hodlUsd: number; deltaUsd: number } | undefined {
  const hodlUsd = usdOf(s.basis0, s.basis1, dec0, dec1, price0, price1);
  const lpUsd = usdOf(now.amount0, now.amount1, dec0, dec1, price0, price1);
  if (hodlUsd === undefined || lpUsd === undefined || hodlUsd <= 0) return undefined;
  return { pct: lpUsd / hodlUsd - 1, lpUsd, hodlUsd, deltaUsd: lpUsd - hodlUsd };
}

/** What a closed exit sent back to the manager's balance rather than into a new range, per token. */
export type RawLog = { address: Address; topics: Hex[]; data: Hex; logIndex: number | bigint | null };

/**
 * The manager's liquidity changes in one transaction receipt, each priced: the last Swap of the same
 * pool earlier in the same transaction when there is one (the price the change met), else
 * `priceBefore(poolId)` — the pool's price before the transaction.
 */
export async function changesFromReceipt(
  receipt: { blockNumber: bigint; transactionIndex: number; transactionHash: Hex; logs: RawLog[] },
  manager: Address,
  poolManager: Address,
  priceBefore: (poolId: Hex) => Promise<bigint>,
  time?: number,
): Promise<LiquidityChange[]> {
  const pm = poolManager.toLowerCase();
  const me = manager.toLowerCase();
  const lastSwap = new Map<string, bigint>();
  const pending: { c: Omit<LiquidityChange, "sqrtPriceX96">; price?: bigint }[] = [];
  for (const l of receipt.logs) {
    if (l.address.toLowerCase() !== pm) continue;
    const t0 = l.topics[0]?.toLowerCase();
    try {
      if (t0 === SWAP_TOPIC) {
        const d = decodeEventLog({ abi: [POOL_SWAP], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        lastSwap.set((d.args.id as Hex).toLowerCase(), d.args.sqrtPriceX96 as bigint);
      } else if (t0 === MODIFY_TOPIC) {
        const d = decodeEventLog({ abi: [MODIFY_LIQUIDITY], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        const a = d.args as { id: Hex; sender: Address; tickLower: number; tickUpper: number; liquidityDelta: bigint; salt: Hex };
        if (a.sender.toLowerCase() !== me) continue;
        const poolId = a.id.toLowerCase() as Hex;
        pending.push({
          c: {
            block: receipt.blockNumber,
            order: receipt.transactionIndex * 1_000_000 + Number(l.logIndex ?? 0),
            tx: receipt.transactionHash,
            time,
            salt: a.salt.toLowerCase() as Hex,
            poolId,
            tickLower: a.tickLower,
            tickUpper: a.tickUpper,
            liquidityDelta: a.liquidityDelta,
          },
          price: lastSwap.get(poolId),
        });
      }
    } catch {
      // not the event it claims to be — skip
    }
  }
  const out: LiquidityChange[] = [];
  for (const p of pending) out.push({ ...p.c, sqrtPriceX96: p.price ?? (await priceBefore(p.c.poolId)) });
  return out;
}

import { toEventSelector } from "viem";
const SWAP_TOPIC = toEventSelector(POOL_SWAP).toLowerCase();
const MODIFY_TOPIC = toEventSelector(MODIFY_LIQUIDITY).toLowerCase();
