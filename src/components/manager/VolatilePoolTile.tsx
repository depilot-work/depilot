"use client";

import { useEffect, useMemo, useRef } from "react";
import type { Address, Hex } from "viem";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { useOracleReference } from "@/hooks/useOracleReference";
import { rangeOffReference, spotOffsetBps, sqrtPriceTick } from "@/lib/oracleReference";
import { StaleOracleNotice } from "@/components/manager/OracleNotices";
import { Notice } from "@/components/ui/Notice";
import { RangeSlider } from "@/components/manager/RangeSlider";
import { VolatileAllocRow } from "@/components/manager/VolatileAllocRow";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { rangeAroundTick } from "@/lib/data/pools";
import { defaultRecenterRange } from "@/lib/planner/recenter";
import { fmtAprWindow, fmtPrice, priceAtTick, shortAddr } from "@/lib/format";
import { freeSaltForRange, positionOnRange } from "@/lib/planner/volatileAllocate";
import { getSqrtRatioAtTick, rangeShare0 } from "@/lib/planner/allocate";
import type { PoolApr } from "@/lib/data/poolApr";
import type { RowIdleBudget } from "@/lib/planner/idleBudget";
import type { VolatileRowState } from "@/lib/planner/volatileAllocPlan";
import type { ManagerPool, PositionView } from "@/lib/types";

// One pool group in the Volatile allocate flow: the pool header, a Top-up row per existing in-range
// position sharing this poolId (range pinned to the position, salt = pos.salt), and one editable
// Open-new row. Fetches the pool's live price once (usePoolSlot0) and passes it down to every row.
export function VolatilePoolTile({
  pc,
  poolId,
  chainId,
  apr,
  positions,
  budgets,
  get,
  price0,
  price1,
  slippageBps,
  advanced,
  range,
  onRange,
  amounts,
  optimizeRun,
  onAmt,
  onRowChange,
  poolLiquidity,
  onOpenShare,
  manager,
  isOwner = true,
  strategy,
}: {
  pc: ManagerPool;
  poolId: Hex;
  chainId: number;
  /** Pool fee APR + window, fetched once for every tile by VolatileAllocate (usePoolAprs). */
  apr?: PoolApr;
  positions: readonly PositionView[]; // already filtered to this pool, liquidity > 0
  // Per-row slice of idle for the WHOLE batch, keyed by rowId (see lib/planner/idleBudget.ts). Rows
  // in one pool share token buckets with rows in every other pool, so the split cannot be made here.
  budgets: Record<string, RowIdleBudget>;
  get: (a: Address) => { symbol: string; decimals: number };
  price0?: number;
  price1?: number;
  slippageBps: number;
  advanced: boolean;
  range: { lower?: number; upper?: number };
  onRange: (r: { lower?: number; upper?: number }) => void;
  amounts: Record<string, string>;
  optimizeRun: number;
  onAmt: (rowId: string, v: string) => void;
  onRowChange: (rowId: string, state: VolatileRowState | null) => void;
  /** Active pool liquidity (StateView.getLiquidity) — lets a row aim at its own post-swap price. */
  poolLiquidity?: bigint;
  /**
   * The value share of currency0 the open-new row's range asks for at the live price, reported up so
   * Optimize draws each bucket at the rate the row will (task_124). Undefined until price and range load.
   */
  onOpenShare?: (share0: number | undefined) => void;
  manager?: Address;
  /** The connected account owns the manager. An operator's add is gated by the oracle; the owner's is not. */
  isOwner?: boolean;
  /**
   * A Think Tank strategy's pool on its first placement (task_227): the tile is tagged, and `widthTicks`
   * (the strategy's fixed width) replaces the standard band as the open-new seed. Without it — a
   * volatility-sized strategy — the band stays standard and the strategy banner says how to size it.
   */
  strategy?: { widthTicks?: number };
}) {
  const { sqrtPriceX96, tick } = usePoolSlot0(poolId, chainId);
  // Only an operator is measured against the oracle, so only an operator pays for the reads.
  const ref = useOracleReference(isOwner ? undefined : manager, chainId, pc.key.currency0, pc.key.currency1);
  const spotToleranceBps = isOwner ? undefined : ref.maxSpotDeviationBps;
  // How far the pool sits from the reference right now. Past the spot bound an operator's add reverts
  // `SpotPriceOutOfBounds` whatever the range or the amount (task_133), so say it before the wallet does.
  const poolTick = sqrtPriceX96 !== undefined ? sqrtPriceTick(sqrtPriceX96) : undefined;
  const spotOffBps =
    !isOwner && poolTick !== undefined && ref.tickExact !== undefined ? Math.abs(spotOffsetBps(poolTick, ref.tickExact)) : undefined;
  const spotBlocked = spotOffBps !== undefined && spotToleranceBps !== undefined && spotOffBps > spotToleranceBps;
  const sqrt = sqrtPriceX96 ?? 0n;
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);
  // Bind the decimals as primitives, not via t0/t1 inside the closure: a closure capturing the meta
  // OBJECTS makes the React Compiler treat them as possibly-mutated and bail out of compiling the
  // whole component (the same trap the props note further down describes).
  const dec0 = t0.decimals;
  const dec1 = t1.decimals;
  const priceAt = (t: number) => priceAtTick(t, dec0, dec1);

  // Open-new range: user override, else a band seeded around the live tick. Reset when the pool moves.
  //
  // An operator's is seeded around the oracle reference instead (the audit's R5): the manager rejects
  // an operator's range whose midpoint sits past `maxMidOffsetBps` of it (10 bps on Arbitrum), and the
  // pool band's even count of spacings puts the midpoint on a multiple of the spacing next to the POOL
  // tick — up to 30 ticks off at spacing 60 even when pool and reference agree. Lite has no range
  // control to fix that with, so the default has to pass. Same builder as Recenter and Move, at this
  // band's width (the half-grid it may use costs one spacing). Until the reference loads, the pool band
  // stands in; the owner keeps it for good, being measured against nothing.
  const refTick = isOwner ? undefined : ref.tick;
  const seedWidth = strategy?.widthTicks;
  const seed = useMemo(() => {
    if (tick === undefined) return undefined;
    const spacing = pc.key.tickSpacing;
    if (refTick === undefined && seedWidth === undefined) return rangeAroundTick(spacing, tick);
    const r = defaultRecenterRange(tick, 0, seedWidth ?? 200 * spacing, spacing, refTick);
    return { tickLower: r.lower, tickUpper: r.upper };
  }, [tick, refTick, pc.key.tickSpacing, seedWidth]);
  const effLower = range.lower ?? seed?.tickLower;
  const effUpper = range.upper ?? seed?.tickUpper;

  const newRowId = `${poolId}:new`;
  // An open position already on the open-new range. The manager decides open-vs-top-up purely by salt,
  // and an open-new row derives its salt from the range — so a match would normally top up on its own.
  // It doesn't after a `recenter`, which repoints a position's range while keeping its original salt:
  // the position then sits on a range whose derived salt belongs to nobody, and allocating there opens
  // a SECOND position on the same band. Compare pool + range instead of salt, and adopt what is there.
  //
  // A range the operator typed in Advanced is honoured to the tick; the auto-seeded band is not a
  // request for exact ticks, and it slides a whole spacing on a fraction of a percent of price move.
  //
  // And in Lite there is no range control at all, so a second band in this pool cannot be something
  // the user asked for — whatever is live on the price wins, whatever the overlap. A real allocate
  // opened a near-duplicate exactly here: a ±4530 position against a ±6000 seed overlaps 0.755, just
  // under the threshold that protects genuinely different widths in Advanced.
  const exact = range.lower !== undefined || range.upper !== undefined;
  const matched =
    effLower !== undefined && effUpper !== undefined
      ? positionOnRange(positions, poolId, effLower, effUpper, { exact, consolidate: !advanced, tick })
      : undefined;
  // Not adopting, but this pool is not empty either: name what is already there rather than opening
  // a second band silently. Advanced only — Lite has consolidated above.
  const alsoHere =
    !matched && advanced && tick !== undefined
      ? positions.find((p) => p.liquidity > 0n && tick >= p.tickLower && tick < p.tickUpper)
      : undefined;
  // Adopting a position means taking its ticks too — the manager reverts RangeMismatch on a top-up
  // that moves the range.
  const rowLower = matched?.tickLower ?? effLower;
  const rowUpper = matched?.tickUpper ?? effUpper;
  // Not adopting? Then the salt has to be one no live position holds. `saltForRange` alone can collide
  // with a recentered position that kept it while moving away, and that reverts the whole batch.
  const openSalt =
    matched || rowLower === undefined || rowUpper === undefined
      ? undefined
      : freeSaltForRange(positions, poolId, rowLower, rowUpper);
  // Every position except the one the open-new row has adopted — two rows on one salt collide in the
  // batch, and `deriveVolatileAllocationPlan.dupSalts` would (rightly) block it.
  const topUps = positions.filter((p) => p.salt !== matched?.salt);

  // Rows an operator's add will be refused on for the range alone (`PositionOffReference`). The manager
  // measures every add, a top-up included — it re-adds on the position's own ticks — so a position that
  // drifted off the reference can only be topped up once it is recentered, and adoption can pick one
  // (it matches by overlap, not by midpoint). A warning, not a block: the preflight names the revert
  // too, and the row's figure can simply be left at zero. The owner is measured against nothing.
  const offRef = isOwner ? undefined : { tick: ref.tick, tickExact: ref.tickExact, maxMidOffsetBps: ref.maxMidOffsetBps };
  const offRows = offRef
    ? [
        ...topUps.map((p) => ({ label: `#${shortAddr(p.salt, 4, 4)}`, bps: rangeOffReference(p.tickLower, p.tickUpper, offRef) })),
        ...(rowLower !== undefined && rowUpper !== undefined && rowLower < rowUpper
          ? [{ label: matched ? `#${shortAddr(matched.salt, 4, 4)}` : "the new position", bps: rangeOffReference(rowLower, rowUpper, offRef) }]
          : []),
      ].filter((r): r is { label: string; bps: number } => r.bps !== undefined)
    : [];

  const openShare =
    sqrt > 0n && rowLower !== undefined && rowUpper !== undefined && rowLower < rowUpper
      ? rangeShare0(sqrt, getSqrtRatioAtTick(rowLower), getSqrtRatioAtTick(rowUpper))
      : undefined;
  // Keyed on the number: the callback is a fresh closure on every parent render.
  useEffect(() => {
    onOpenShare?.(openShare);
  }, [openShare]); // eslint-disable-line react-hooks/exhaustive-deps

  // Adoption takes over a position's Top-up row, so move any figure typed there onto the row that now
  // owns it. This has to be a real state write, not a value the adopting row merely displays: the
  // batch keys everything by rowId, so a displayed-only figure builds a leg that the idle split has
  // never heard of (no slice ⇒ sized against the whole residual), and the original entry lives on
  // under the old key — ready to come back as a second, unintended leg the moment the price drifts
  // off the overlap threshold and the Top-up row remounts.
  //
  // It moves BOTH ways. Adoption is not a one-off: the seeded band tracks the live tick, so a pool
  // that drifts ten spacings takes the overlap back under the threshold and the row reverts to opening
  // a new position. Leaving the money on `:new` there is the duplicate this whole task exists to
  // prevent — the user asked to top up P and would submit a second position beside it. And the money
  // is never merged or dropped: two figures for one intent would deploy their sum, so a carry that
  // cannot move (because the destination already holds one, e.g. after Optimize) leaves both keys
  // alone rather than clearing the one the user typed.
  const adoptedSalt = matched?.salt;
  const prevAdopted = useRef<string | undefined>(undefined);
  useEffect(() => {
    const released = prevAdopted.current;
    prevAdopted.current = adoptedSalt;
    // Adopting: the figure lives under the position's key and the `:new` row now owns it.
    // Releasing: it lives under `:new` and belongs back on the position's own Top-up row.
    const [src, dst] = adoptedSalt ? [adoptedSalt, newRowId] : released ? [newRowId, released] : [];
    if (!src || !dst) return;
    const carried = amounts[src];
    if (!carried || amounts[dst]) return; // nothing to move, or the destination already holds a figure
    onAmt(dst, carried);
    onAmt(src, "");
    // Keyed on the adoption itself: depending on `amounts` would re-fire this on every keystroke.
  }, [adoptedSalt]); // eslint-disable-line react-hooks/exhaustive-deps

  const rowProps = {
    poolKey: pc.key,
    sqrtPriceX96: sqrt,
    tick,
    dec0: t0.decimals,
    dec1: t1.decimals,
    sym0: t0.symbol,
    sym1: t1.symbol,
    price0,
    price1,
    slippageBps,
    priceAt,
    optimizeRun,
    poolLiquidity,
    spotToleranceBps,
    // Operator only, like the tolerance: the budget then counts where the pool sits (R9), and the swap
    // is warned about against the oracle's own bound on it (U6).
    spotReferenceTick: isOwner ? undefined : ref.tickExact,
    maxDeviationBps: isOwner ? undefined : ref.maxDeviationBps,
  };
  // A row with no budget entry yet (state not settled) sizes against nothing rather than against the
  // whole balance — under-filling a row is a correctable input, overspending is a blocked batch.
  const budgetOf = (rowId: string): RowIdleBudget =>
    budgets[rowId] ?? { idle0: 0n, idle1: 0n, max0: 0n, max1: 0n };

  return (
    <div
      className="space-y-2.5 rounded-[14px] border border-line bg-s1 p-4"
      data-testid="allocate-pool"
      data-pair={`${t0.symbol}/${t1.symbol}`}
      data-fee={pc.key.fee}
    >
      <div className="flex items-center gap-3">
        <TokenGlyphStack
          tokens={[
            { address: pc.key.currency0, symbol: t0.symbol },
            { address: pc.key.currency1, symbol: t1.symbol },
          ]}
          chainId={chainId}
          size={26}
        />
        <div className="font-display text-[14.5px] font-semibold">
          {t0.symbol}/{t1.symbol} <span className="num text-[11px] text-tx3">{pc.key.fee / 10000}%</span>
          {/* Describes the pool, not the ranges chosen below it: a tight range earns a multiple of
              this figure while it is in range, and nothing at all once it is not. */}
          {apr && <span className="num ml-1.5 text-[11px] font-normal text-tx3">{fmtAprWindow(apr.pct, apr.windowDays)}</span>}
        </div>
        {strategy && (
          <span className="ml-auto rounded-full border border-accent-line bg-accent-soft px-1.5 py-px text-[10px] font-semibold text-accent">
            Strategy{strategy.widthTicks ? ` · ${strategy.widthTicks} ticks wide` : ""}
          </span>
        )}
        {positions.length > 0 && (
          <span className={`num ${strategy ? "" : "ml-auto"} text-[11px] text-tx3`}>
            {positions.length} position{positions.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {!isOwner && ref.oracle && ref.stale && <StaleOracleNotice action="allocate" />}

      {spotBlocked && (
        <Notice tone="warn">
          This pool trades <span className="num">{spotOffBps!.toFixed(0)}</span> bps away from the oracle reference,
          and an operator may add only within <span className="num">{spotToleranceBps}</span> bps of it — every
          operator allocate here reverts until the two converge. The owner is not gated.
        </Notice>
      )}

      {offRows.length > 0 && (
        <Notice tone="warn">
          An operator&apos;s range must sit within <span className="num">{ref.maxMidOffsetBps}</span> bps of the oracle
          reference, measured at its midpoint, and a top-up is measured on the position&apos;s own range.{" "}
          {offRows.map((r, i) => (
            <span key={r.label}>
              {i > 0 && "; "}
              {r.label} is <span className="num">{r.bps.toFixed(0)}</span> bps off
            </span>
          ))}
          {" "}— adding there reverts. Recenter a drifted position first, or leave its amount at zero. The owner is
          not gated.
        </Notice>
      )}

      {/* Top-up rows: one per existing position in this pool (range pinned, salt = pos.salt). */}
      {topUps.map((p) => (
        <VolatileAllocRow
          key={p.salt}
          {...rowProps}
          {...budgetOf(p.salt)}
          tickLower={p.tickLower}
          tickUpper={p.tickUpper}
          salt={p.salt}
          topup
          positionLabel={`#${shortAddr(p.salt, 4, 4)}`}
          value={amounts[p.salt] ?? ""}
          onAmt={(v) => onAmt(p.salt, v)}
          onChange={(s) => onRowChange(p.salt, s)}
        />
      ))}

      {/* Open-new row (editable range under Advanced) — or a top-up, when this range already has a
          position. Keyed `:new` either way: Optimize fills that key, and money aimed at this pool
          must not fall into a hole just because the band happens to be occupied. */}
      {rowLower !== undefined && rowUpper !== undefined && rowLower < rowUpper ? (
        <VolatileAllocRow
          {...rowProps}
          {...budgetOf(newRowId)}
          tickLower={rowLower}
          tickUpper={rowUpper}
          salt={matched?.salt ?? openSalt}
          topup={!!matched}
          positionLabel={matched ? `#${shortAddr(matched.salt, 4, 4)}` : undefined}
          value={amounts[newRowId] ?? ""}
          onAmt={(v) => onAmt(newRowId, v)}
          onChange={(s) => onRowChange(newRowId, s)}
        />
      ) : (
        <div className="rounded-[12px] border border-line bg-bg px-3.5 py-3 text-[11.5px] text-tx3">
          Fetching live price to seed a new-position range…
        </div>
      )}

      {/* Advanced, opening beside a position that is already live on this price. Legitimate — a
          different width is a different strategy — but never a surprise: say it, and offer the one
          click that turns it into a top-up (pinning the range makes it an exact match, which adopts). */}
      {alsoHere && (
        <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-line2 bg-bg px-3.5 py-2.5 text-[11.5px] text-tx3">
          <span>
            This pool already has a live position{" "}
            <span className="num text-tx2">
              {fmtPrice(priceAt(alsoHere.tickLower))} – {fmtPrice(priceAt(alsoHere.tickUpper))}
            </span>
            . The row above opens a second one.
          </span>
          <button
            className="btn-soft ml-auto px-2.5 py-1 text-[11px]"
            onClick={() => onRange({ lower: alsoHere.tickLower, upper: alsoHere.tickUpper })}
          >
            Top up that one instead
          </button>
        </div>
      )}

      {/* The slider shows the range the row will actually use — `rowLower/rowUpper`, which is the
          adopted position's when one was adopted. Showing the seed there would put a band on screen
          that no leg targets, and dragging it flips the row back to opening a new position (`exact`),
          which is a fine thing to want but must not happen by contradiction. */}
      {advanced && tick !== undefined && rowLower !== undefined && rowUpper !== undefined && (
        <div className="rounded-[12px] border border-line2 bg-bg px-4 py-3.5">
          <RangeSlider
            curTick={tick}
            tickSpacing={pc.key.tickSpacing}
            lower={rowLower}
            upper={rowUpper}
            onLower={(v) => onRange({ lower: v, upper: rowUpper })}
            onUpper={(v) => onRange({ lower: rowLower, upper: v })}
            priceAt={priceAt}
            domainHalf={Math.max((seed ? seed.tickUpper - seed.tickLower : pc.key.tickSpacing * 200) * 2, pc.key.tickSpacing * 50)}
          />
        </div>
      )}
    </div>
  );
}
