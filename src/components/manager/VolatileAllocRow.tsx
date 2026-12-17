"use client";

import { useEffect, useMemo } from "react";
import { useFillFlash } from "@/hooks/useFillFlash";
import type { Address, Hex } from "viem";
import { swapOverOracleBudget } from "@/lib/planner/spotGuard";
import { buildVolatileAllocRow } from "@/lib/planner/volatileAllocate";
import { fmtAmount, fmtPrice, fmtUsd } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import type { VolatileRowState } from "@/lib/planner/volatileAllocPlan";
import type { PoolKey } from "@/lib/types";

// Below this share of the typed figure reaching the position, the row says so out loud. The planner
// keeps 3% back as a settle buffer, so a healthy row reads 96–97%.
const DEPLOY_WARN = 0.95;

// One VolatileLPManager leg row (volatile analogue of AllocRow). Sizing lives in buildVolatileAllocRow;
// this row owns only the USD input + fill-flash and reports a VolatileRowState up. A top-up row is pinned
// to an existing position's range + salt (RangeMismatch-safe); an open-new row takes the tile's editable
// range and lets the planner derive the salt.
export function VolatileAllocRow({
  poolKey,
  sqrtPriceX96,
  tick,
  tickLower,
  tickUpper,
  salt,
  topup,
  positionLabel,
  dec0,
  dec1,
  sym0,
  sym1,
  price0,
  price1,
  idle0,
  idle1,
  max0,
  max1,
  slippageBps,
  priceAt,
  value,
  optimizeRun = 0,
  onAmt,
  onChange,
  poolLiquidity,
  spotToleranceBps,
  spotReferenceTick,
  maxDeviationBps,
}: {
  poolKey: PoolKey;
  sqrtPriceX96: bigint;
  tick: number | undefined;
  tickLower: number;
  tickUpper: number;
  salt?: Hex; // top-up: the position's salt; open-new: undefined ⇒ planner derives saltForRange
  topup: boolean;
  positionLabel?: string;
  dec0: number;
  dec1: number;
  sym0: string;
  sym1: string;
  price0?: number;
  price1?: number;
  // This row's slice of idle — what it may size against. See lib/planner/idleBudget.ts.
  idle0: bigint;
  idle1: bigint;
  // The MAX ceiling: the slice plus whatever no row has claimed. Sizing against `max*` would let the
  // batch overdraw; offering `idle*` as MAX would offer back the figure already typed.
  max0: bigint;
  max1: bigint;
  slippageBps: number;
  priceAt: (tick: number) => number;
  value: string;
  optimizeRun?: number;
  onAmt: (v: string) => void;
  onChange: (state: VolatileRowState | null) => void;
  poolLiquidity?: bigint;
  /** The oracle's spot tolerance when an OPERATOR is allocating; bounds the pre-swap (task_133). */
  spotToleranceBps?: number;
  /** The reference that bound is measured from — the budget then counts where the pool sits (R9). */
  spotReferenceTick?: number;
  /** The oracle's bound on an OPERATOR's swap, fee included — only warned about, never sized to (U6). */
  maxDeviationBps?: number;
}) {
  // A two-sided deposit only balances when the live price is inside the row's range.
  const inRange = tick === undefined ? true : tick >= tickLower && tick < tickUpper;

  const flash = useFillFlash(optimizeRun, value);

  const usd = Number(value) || 0;
  const row = useMemo(() => {
    if (usd <= 0 || !inRange) return null;
    return buildVolatileAllocRow({
      key: poolKey,
      tickLower,
      tickUpper,
      sqrtPriceX96,
      usd,
      dec0,
      dec1,
      sym0,
      sym1,
      price0,
      price1,
      idle0,
      idle1,
      slippageBps,
      salt,
      poolLiquidity,
      spotToleranceBps,
      spotReferenceTick,
    });
  }, [usd, inRange, poolKey, tickLower, tickUpper, sqrtPriceX96, price0, price1, idle0, idle1, slippageBps, salt, poolLiquidity, spotToleranceBps, spotReferenceTick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onChange(
      row
        ? {
            leg: row.leg,
            deployUsd: usd,
            swapUsd: row.swapUsd,
            topup,
            salt: row.leg.salt,
            c0: poolKey.currency0 as Address,
            c1: poolKey.currency1 as Address,
            used0: row.used0,
            used1: row.used1,
          }
        : null,
    );
  }, [row, usd, topup]); // eslint-disable-line react-hooks/exhaustive-deps

  // Retract the leg when the row goes away. A row can be unmounted with a live leg — its position
  // closed, its pool left the manager's config, or the open-new row adopted its salt — and without
  // this the batch keeps billing for a row nobody can see or edit. Unmount only (empty deps): the
  // effect above already keeps `rows` current while the row is alive, and `onChange` only ever
  // forwards this row's id, so capturing the first closure is safe.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => onChange(null), []);

  // Per-row deploy ceiling: value of both sides this row could still grow into — its own slice plus
  // the idle no other row has claimed (a single side can fully fund via the pre-swap). Not `idle*`:
  // the slice is sized to the figure already typed, so MAX would hand back that same number.
  const maxUsd = useMemo(() => {
    // valueUsd, not fmtAmount: this is the deploy ceiling, not a readout — a display formatter's dp
    // clamp would quietly zero a small 8/18-decimal idle and disable MAX with funds on the manager.
    const v0 = price0 ? valueUsd(max0, dec0, price0) : 0;
    const v1 = price1 ? valueUsd(max1, dec1, price1) : 0;
    return v0 + v1;
  }, [max0, max1, price0, price1, dec0, dec1]);

  // An operator's pre-swap is itself checked against the reference, fee included; on a 1% pool, or one
  // already off the reference on the wrong side, it can be refused however small (the audit's U6).
  const swapOver = row
    ? swapOverOracleBudget({
        feePips: poolKey.fee,
        sqrtPriceX96,
        referenceTick: spotReferenceTick,
        maxDeviationBps,
        swap: row.leg,
        liquidity: poolLiquidity,
        slippageBps,
      })
    : undefined;

  const included = usd > 0;
  const rangeText = `${fmtPrice(priceAt(tickLower))} – ${fmtPrice(priceAt(tickUpper))}`;

  return (
    <div className={`rounded-[12px] border bg-bg px-3.5 py-3 transition ${included ? "border-accent-line" : "border-line"} ${flash ? "optimize-flash" : ""}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[150px] flex-1">
          <div className={`text-[12.5px] font-semibold ${topup ? "text-accent" : "text-tx2"}`}>
            {topup ? `Top up · ${positionLabel ?? ""}` : "Open new position"}
          </div>
          <div className="num mt-0.5 text-[11px] text-tx3" title={`ticks ${tickLower} … ${tickUpper}`}>
            range {rangeText}
          </div>
        </div>
        <div className={`flex items-center gap-2 ${inRange ? "" : "opacity-45"}`}>
          <div className="flex items-center gap-1.5 rounded-[10px] border border-line2 bg-s1 px-3 py-2">
            <span className="num text-[13px] text-tx3">$</span>
            <input
              data-testid="allocate-amount"
              className="num w-20 bg-transparent text-right text-[13px] outline-none placeholder:text-tx3 disabled:cursor-not-allowed"
              placeholder="0.00"
              inputMode="decimal"
              value={inRange ? value : ""}
              disabled={!inRange}
              onChange={(e) => onAmt(e.target.value)}
            />
          </div>
          <button
            className="btn px-2.5 py-2 text-[11px] disabled:cursor-not-allowed disabled:opacity-45"
            disabled={!inRange || maxUsd <= 0}
            onClick={() => onAmt(String(Math.floor(maxUsd * 100) / 100))}
          >
            MAX
          </button>
        </div>
      </div>

      {!inRange && (
        <div className="mt-2 text-[11px] font-semibold text-warn">
          ⚠ Live price is outside this range — a two-sided {topup ? "top-up" : "deposit"} isn&apos;t possible.
        </div>
      )}

      {row && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-tx3">
          <span>Into the position</span>
          {/* lp0/lp1 are the amounts of one liquidity figure at the add price — what the pool takes,
              not a wish the contract trims and hands back to idle (task_124). */}
          <span className="num text-tx2" title={`${Math.round(row.share0 * 100)}% ${sym0} / ${Math.round((1 - row.share0) * 100)}% ${sym1} by value — the proportion this range needs at the current price`}>
            {fmtAmount(row.lp0, dec0, 2)} {sym0} + {fmtAmount(row.lp1, dec1, 2)} {sym1}
          </span>
          <span className="num">
            ≈ {fmtUsd(row.lpUsd)} · ~{fmtUsd(Math.max(0, usd - row.lpUsd))} stays idle
          </span>
          {row.swapUsd > 0 && (
            <span className="ml-auto inline-flex items-center gap-1.5 rounded-[8px] border border-accent-line bg-accent-soft px-2 py-1 text-[11px] text-accent">
              ⇄ Swap ~{fmtUsd(row.swapUsd)} → {row.swapShort}
              {row.swapClamped && " (capped)"}
            </span>
          )}
          {row.swapClamped && (
            <span className="basis-full text-[11px] text-tx3">
              The balancing swap is capped at what this pool absorbs within the swap&apos;s price limit
              {spotToleranceBps !== undefined ? " and the oracle's spot bound" : ""}, so part of the amount stays
              idle. Allocate again afterwards to deploy the rest.
            </span>
          )}
        </div>
      )}
      {swapOver !== undefined && (
        <div className="mt-1.5 text-[11px] font-semibold text-warn">
          ⚠ The balancing swap is expected to realize ~{swapOver.toFixed(0)} bps below the oracle&apos;s fair price
          (fee, impact and the pool&apos;s offset together), past the {maxDeviationBps} bps an operator&apos;s swap may
          give up — the manager will likely reject it (PriceOutOfBounds).
        </div>
      )}
      {row && row.lpUsd < DEPLOY_WARN * usd && (
        <div className="mt-1.5 text-[11px] font-semibold text-warn">
          ⚠ Only {Math.floor((row.lpUsd / usd) * 100)}% of this amount reaches the position — the rest stays on the manager as idle.
        </div>
      )}
    </div>
  );
}
