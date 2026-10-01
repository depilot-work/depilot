"use client";

import { useEffect, useMemo, useState } from "react";
import { useFillFlash } from "@/hooks/useFillFlash";
import { parseUnits, type Address, type Hex } from "viem";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { buildAllocLeg, type AllocSwapOverride } from "@/lib/planner/allocateRow";
import { fmtAmount, fmtAprWindow, fmtUsd, shortAddr, stableToUsd } from "@/lib/format";
import type { RowState } from "@/lib/planner/allocatePlan";
import { DEFAULT_SLIPPAGE_BPS, DEFAULT_STABLE_FLOOR_BPS, MAX_TOLERANCE_BPS, clampToleranceBps } from "@/lib/planner/constants";
import type { PoolApr } from "@/lib/data/poolApr";
import type { ManagerPool } from "@/lib/types";

export function AllocRow({
  pc,
  poolId,
  chainId,
  apr,
  idle0,
  idle1,
  topup,
  get,
  onChange,
  forceSwapFrom,
  outOfRange = false,
  value,
  optimizeRun = 0,
  onAmt,
  maxUsd: maxUsdOverride,
  statePrice,
}: {
  pc: ManagerPool;
  poolId: Hex;
  chainId: number;
  /** Pool fee APR + its window, fetched once for every row by the page (usePoolAprs). */
  apr?: PoolApr;
  idle0: bigint;
  idle1: bigint;
  topup: boolean;
  get: (a: Address) => { symbol: string; decimals: number };
  onChange: (s: RowState | null) => void;
  forceSwapFrom?: 0 | 1; // single-source mode: always swap from this side
  outOfRange?: boolean; // live price left the manager's position range → no two-sided deposit possible
  value: string; // USD input, controlled by the parent (so Optimize can fill it)
  optimizeRun?: number; // increments on each Optimize click → replays the fill highlight
  onAmt: (v: string) => void;
  maxUsd?: number; // override (single-source: capped by the source's idle)
  statePrice?: bigint; // live sqrtPriceX96 from the parent's batched getSlot0 (StateView)
}) {
  // StateView first; the lens already delivered a price with the pool list, so use it where StateView
  // is not deployed or has not answered yet, rather than sizing the leg against a zero price. The
  // StateView value arrives as a prop: the parent already fetched getSlot0 for EVERY pool in one
  // multicall, so reading it again per row was one extra RPC call per visible pool.
  const sqrtPriceX96 = statePrice ?? pc.sqrtPriceX96 ?? 0n;
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);

  const flash = useFillFlash(optimizeRun, value);

  // Advanced overrides (hidden by default). Reset with the row on source switch (key remount).
  const [showAdv, setShowAdv] = useState(false);
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  // Separate from the swap figure: for the owner the floor is the add's only price guard (constants.ts).
  const [floorBps, setFloorBps] = useState(DEFAULT_STABLE_FLOOR_BPS);
  const [manualSwap, setManualSwap] = useState(false);
  const [swapDir, setSwapDir] = useState<0 | 1>(0); // 0 = token0→token1, 1 = token1→token0
  const [swapAmtStr, setSwapAmtStr] = useState("");

  // Manual pre-swap is only meaningful in auto mode; single-source already pins the swap via forceSwapFrom.
  const canManualSwap = forceSwapFrom === undefined;
  const swapOverride: AllocSwapOverride | undefined = useMemo(() => {
    if (!manualSwap || !canManualSwap) return undefined;
    const amt = Number(swapAmtStr) || 0;
    if (amt <= 0) return undefined;
    const zeroForOne = swapDir === 0;
    return { zeroForOne, swapAmountIn: parseUnits(String(amt), zeroForOne ? t0.decimals : t1.decimals) };
  }, [manualSwap, canManualSwap, swapAmtStr, swapDir, t0.decimals, t1.decimals]);

  const usd = Number(value) || 0;
  const built = useMemo(
    () =>
      buildAllocLeg({
        key: pc.key,
        tickLower: pc.tickLower,
        tickUpper: pc.tickUpper,
        sqrtPriceX96,
        usd,
        dec0: t0.decimals,
        dec1: t1.decimals,
        sym0: t0.symbol,
        sym1: t1.symbol,
        idle0,
        idle1,
        slippageBps,
        floorBps,
        forceSwapFrom,
        swapOverride,
      }),
    [usd, idle0, idle1, sqrtPriceX96, forceSwapFrom, slippageBps, floorBps, swapOverride], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    onChange(
      built && !outOfRange
        ? {
            leg: built.leg,
            deployUsd: usd,
            swapUsd: built.swapUsd,
            topup,
            c0: pc.key.currency0,
            c1: pc.key.currency1,
            used0: built.used0,
            used1: built.used1,
          }
        : null,
    );
  }, [built, usd, topup, outOfRange]); // eslint-disable-line react-hooks/exhaustive-deps

  const maxUsd = maxUsdOverride ?? stableToUsd(idle0, t0.decimals) + stableToUsd(idle1, t1.decimals);
  const included = usd > 0;
  const rangeKnown = pc.tickLower !== undefined && pc.tickUpper !== undefined;

  return (
    <div className={`rounded-[14px] border bg-s1 p-4 transition ${included ? "border-accent-line" : "border-line"} ${flash ? "optimize-flash" : ""}`}>
      <div className="flex flex-wrap items-center gap-3.5">
        <TokenGlyphStack
          tokens={[
            { address: pc.key.currency0, symbol: t0.symbol },
            { address: pc.key.currency1, symbol: t1.symbol },
          ]}
          chainId={chainId}
          size={26}
        />
        <div className="flex-1">
          <div className="font-display text-[14.5px] font-semibold">
            {t0.symbol}/{t1.symbol} <span className="num text-[11px] text-tx3">{pc.key.fee / 10000}%</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
            <span className={`font-semibold ${topup ? "text-accent" : "text-tx3"}`}>
              {topup ? `Top up · #${shortAddr(poolId, 5, 4)}` : "Open new position"}
            </span>
            {/* This row is where the money is sized, and until now it said nothing about yield. The
                figure describes the POOL, not the position that will be opened in it. */}
            {apr && <span className="num text-tx3">{fmtAprWindow(apr.pct, apr.windowDays)}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className={`flex items-center gap-1.5 rounded-[10px] border border-line2 bg-bg px-3 py-2 ${outOfRange ? "opacity-45" : ""}`}>
            <span className="num text-[14px] text-tx3">$</span>
            <input
              className="num w-24 bg-transparent text-right text-[14px] outline-none placeholder:text-tx3 disabled:cursor-not-allowed"
              placeholder="0.00"
              value={outOfRange ? "" : value}
              disabled={outOfRange}
              onChange={(e) => onAmt(e.target.value)}
            />
          </div>
          <button
            className="btn px-2.5 py-2 text-[11px] disabled:cursor-not-allowed disabled:opacity-45"
            disabled={outOfRange}
            onClick={() => onAmt(String(Math.floor(maxUsd * 100) / 100))}
          >
            MAX
          </button>
        </div>
      </div>

      {outOfRange && (
        <div className="mt-3 rounded-[10px] border border-[rgba(255,199,107,.28)] bg-[rgba(255,199,107,.1)] px-3 py-2 text-[11.5px] font-semibold text-warn">
          ⚠ The price has left the range this manager holds its position at here, so a two-sided deposit
          isn&apos;t possible. The range is fixed when the manager is created — this clears once the price
          comes back inside it.
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <span className="text-[11px] text-tx3">You deploy</span>
        <span className={`num text-[12.5px] ${included ? "text-tx" : "text-tx3"}`}>
          {built
            ? `${fmtAmount(built.lp0, t0.decimals, 2)} ${t0.symbol} + ${fmtAmount(built.lp1, t1.decimals, 2)} ${t1.symbol}`
            : "—"}
        </span>
        <div className="flex-1" />
        {built && built.swapUsd > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-[8px] border border-[rgba(255,199,107,.28)] bg-[rgba(255,199,107,.1)] px-2.5 py-1 text-[11.5px] font-semibold text-warn">
            ⇄ Swap ~{fmtUsd(built.swapUsd)} → {built.swapShort}
          </span>
        )}
      </div>

      {/* Advanced overrides — collapsed by default; hidden when the pool is out of range. */}
      {!outOfRange && (
      <div className="mt-3 border-t border-line pt-2.5">
        <button
          type="button"
          onClick={() => setShowAdv((v) => !v)}
          aria-expanded={showAdv}
          className="text-[11px] font-semibold text-tx3 transition hover:text-tx2"
        >
          {showAdv ? "▾" : "▸"} Advanced
        </button>
        {showAdv && (
          <div className="mt-2.5 space-y-3">
            {rangeKnown && (
              <div className="flex items-center gap-2">
                {/* The floor reads this as a move of price since task_140 (the audit's R2). Its own figure,
                    not the swap's: for the owner it is the add's only price guard. */}
                <span className="w-28 text-[11.5px] text-tx3">Price tolerance</span>
                <input
                  type="number"
                  min={0}
                  max={MAX_TOLERANCE_BPS}
                  step={1}
                  aria-label="Price tolerance (bps)"
                  className="num w-20 rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-right text-[12.5px] outline-none"
                  value={floorBps}
                  onChange={(e) => setFloorBps(clampToleranceBps(Number(e.target.value)))}
                />
                <span className="text-[11.5px] text-tx3">bps · add without a swap</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className="w-28 text-[11.5px] text-tx3">Swap slippage</span>
              <input
                type="number"
                min={0}
                max={MAX_TOLERANCE_BPS}
                step={1}
                aria-label="Swap slippage (bps)"
                className="num w-20 rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-right text-[12.5px] outline-none"
                value={slippageBps}
                onChange={(e) => setSlippageBps(clampToleranceBps(Number(e.target.value)))}
              />
              <span className="text-[11.5px] text-tx3">bps · pre-swap price limit</span>
            </div>
            {!rangeKnown && (
              <p className="text-[11px] text-tx3">
                No minimum-liquidity floor is sent with this leg: the range this manager holds its position
                at isn&apos;t readable on-chain, so there is nothing to size the floor against. Swap slippage
                still bounds the pre-swap price.
              </p>
            )}

            {canManualSwap ? (
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-[11.5px] text-tx2">
                  <input type="checkbox" checked={manualSwap} onChange={(e) => setManualSwap(e.target.checked)} />
                  Manual pre-swap
                </label>
                {manualSwap && (
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    <select
                      className="rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-[12px] outline-none"
                      value={swapDir}
                      onChange={(e) => setSwapDir(Number(e.target.value) === 1 ? 1 : 0)}
                    >
                      <option value={0}>
                        {t0.symbol} → {t1.symbol}
                      </option>
                      <option value={1}>
                        {t1.symbol} → {t0.symbol}
                      </option>
                    </select>
                    <input
                      className="num w-28 rounded-[9px] border border-line2 bg-bg px-2.5 py-1.5 text-right text-[12.5px] outline-none placeholder:text-tx3"
                      placeholder={`${swapDir === 0 ? t0.symbol : t1.symbol} in`}
                      value={swapAmtStr}
                      onChange={(e) => setSwapAmtStr(e.target.value)}
                    />
                    {built && built.leg.swapAmountIn > 0n && (
                      <span className="num text-[11px] text-tx3">
                        limit {built.leg.swapPriceLimit === 0n ? "—" : built.leg.swapPriceLimit.toString()}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-tx3">Pre-swap is fixed by the single-source mode.</p>
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
}

// Single-source mode: a pool that doesn't contain the chosen source token can't be funded from it.
export function DisabledPoolRow({
  pc,
  chainId,
  get,
  sourceSym,
}: {
  pc: ManagerPool;
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  sourceSym: string;
}) {
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);
  return (
    <div className="flex items-center gap-3.5 rounded-[14px] border border-line bg-s1 p-4 opacity-45">
      <TokenGlyphStack
        tokens={[
          { address: pc.key.currency0, symbol: t0.symbol },
          { address: pc.key.currency1, symbol: t1.symbol },
        ]}
        chainId={chainId}
        size={26}
      />
      <div className="flex-1">
        <div className="font-display text-[14.5px] font-semibold">
          {t0.symbol}/{t1.symbol} <span className="num text-[11px] text-tx3">{pc.key.fee / 10000}%</span>
        </div>
        <div className="mt-0.5 text-[11.5px] text-tx3">doesn&apos;t include {sourceSym}</div>
      </div>
    </div>
  );
}
