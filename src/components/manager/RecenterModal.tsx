"use client";

import { useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { Modal } from "@/components/ui/Modal";
import { Notice } from "@/components/ui/Notice";
import { RangeSlider } from "@/components/manager/RangeSlider";
import { useRecenter } from "@/hooks/useRecenter";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { defaultRecenterRange, planRecenter, recenterPreSwap } from "@/lib/planner/recenter";
import { fmtAmount, fmtPrice, fmtUsd, priceAtTick, tickFromSqrtPriceX96 } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import { friendlyError } from "@/lib/errors";
import type { PositionView } from "@/lib/types";

// Recenter a Volatile position to a new range in one tx (remove → balancing swap → re-add), opened from
// the position card's "Recenter" button so the position is already chosen. The new range defaults to a
// band symmetric around the live price with the position's current width; the user tunes lower/upper on
// a price/tick slider. The balancing pre-swap is computed so the freed principal re-deploys efficiently.
export function RecenterModal({
  open,
  onClose,
  position,
  manager,
  chainId,
  get,
  price,
  onRecentered,
}: {
  open: boolean;
  onClose: () => void;
  position: PositionView | null;
  manager: Address;
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  price?: (a: Address) => number | undefined;
  onRecentered: () => void;
}) {
  const { recenter, isPending, isConfirming, isConfirmed, error, reset } = useRecenter(manager, chainId);
  const [lower, setLower] = useState<number>(0);
  const [upper, setUpper] = useState<number>(0);
  const [slippage, setSlippage] = useState("50");

  const spacing = position?.key.tickSpacing ?? 60;
  const curTick = position ? tickFromSqrtPriceX96(position.sqrtPriceX96) : 0;

  // Seed the default (symmetric, same-width) range whenever the modal opens on a position.
  useEffect(() => {
    if (!open || !position) return;
    const d = defaultRecenterRange(curTick, position.tickLower, position.tickUpper, spacing);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot seed of the range on open
    setLower(d.lower);
    setUpper(d.upper);
    setSlippage("50");
    reset();
  }, [open, position?.salt]); // eslint-disable-line react-hooks/exhaustive-deps

  useOnConfirmed(isConfirmed, () => {
    onRecentered();
    onClose();
  });

  const preview = useMemo(() => {
    if (!position || lower >= upper) return undefined;
    const preSwap = recenterPreSwap(position, lower, upper);
    const params = planRecenter(position, lower, upper, { slippageBps: Number(slippage) || 50, preSwap });
    return { params, preSwap };
  }, [position, lower, upper, slippage]);

  if (!position) return null;

  const t0 = get(position.key.currency0);
  const t1 = get(position.key.currency1);
  // Bind the decimals as primitives, not via t0/t1 inside the closure: a closure capturing the meta
  // OBJECTS makes the React Compiler treat them as possibly-mutated and bail out of compiling the
  // whole component (the same trap the props note further down describes).
  const dec0 = t0.decimals;
  const dec1 = t1.decimals;
  const priceAt = (tick: number) => priceAtTick(tick, dec0, dec1);

  // Slider domain: a generous band around the live price so the user can both re-center and re-width.
  const domainHalf = Math.max((position.tickUpper - position.tickLower) * 2, spacing * 50);

  const busy = isPending || isConfirming;
  const rangeValid = lower < upper;
  const swap = preview?.preSwap;
  const fromT = swap ? (swap.zeroForOne ? t0 : t1) : undefined;
  const toT = swap ? (swap.zeroForOne ? t1 : t0) : undefined;
  const fromAddr = swap ? (swap.zeroForOne ? position.key.currency0 : position.key.currency1) : undefined;
  const swapUsd = swap && fromT && fromAddr && price?.(fromAddr) !== undefined ? valueUsd(swap.swapAmountIn, fromT.decimals, price(fromAddr)!) : undefined;

  return (
    <Modal open={open} onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line px-6 py-4">
        <div>
          <h2 className="font-display text-[17px] font-semibold">Recenter position</h2>
          <div className="mt-0.5 text-[12px] text-tx3">
            {t0.symbol}/{t1.symbol} · {position.key.fee / 10000}% · live price{" "}
            <span className="num text-tx2">{fmtPrice(priceAt(curTick))}</span>
          </div>
        </div>
        <button onClick={onClose} className="text-[20px] text-tx3 hover:text-tx" aria-label="Close">
          ×
        </button>
      </div>

      <div className="space-y-5 p-6">
        <div className="rounded-[12px] border border-line2 bg-bg px-4 py-4">
          <RangeSlider
            curTick={curTick}
            tickSpacing={spacing}
            lower={lower}
            upper={upper}
            onLower={setLower}
            onUpper={setUpper}
            priceAt={priceAt}
            domainHalf={domainHalf}
          />
        </div>

        <details className="rounded-[11px] border border-line2 bg-bg px-3.5 py-2.5">
          <summary className="cursor-pointer text-[12.5px] text-tx2">Advanced — swap slippage</summary>
          <label className="mt-3 flex items-center gap-2 text-[11.5px] text-tx3">
            slippage (bps)
            <input
              inputMode="numeric"
              className="num w-24 rounded-[9px] border border-line2 bg-bg p-1.5"
              value={slippage}
              placeholder="50"
              onChange={(e) => setSlippage(e.target.value)}
            />
          </label>
        </details>

        {/* Preview */}
        {preview && (
          <div className="space-y-1 rounded-[11px] border border-line bg-s1 px-3.5 py-3 text-[12px] text-tx2">
            <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Preview</div>
            <Row k="New range (ticks)" v={<span className="num">{lower} … {upper}</span>} />
            {swap && fromT && toT ? (
              <Row
                k="Balancing swap"
                v={
                  <span className="text-accent">
                    ⇄ {swapUsd !== undefined ? `~${fmtUsd(swapUsd)}` : `${fmtAmount(swap.swapAmountIn, fromT.decimals, 6)} ${fromT.symbol}`} → {toT.symbol}
                  </span>
                }
              />
            ) : (
              <Row k="Balancing swap" v="none (already balanced)" />
            )}
            <Row k="Min liquidity re-added" v={<span className="num">{preview.params.minLiquidity.toString()}</span>} />
          </div>
        )}

        {!rangeValid && <Notice tone="danger">Lower tick must be below upper.</Notice>}
        {error && <Notice tone="danger">{friendlyError(error)}</Notice>}

        <button
          className="btn-accent w-full"
          disabled={!preview || busy}
          onClick={() => preview && recenter(preview.params)}
        >
          {isPending ? "Confirm in wallet…" : isConfirming ? "Recentering…" : "Recenter"}
        </button>
      </div>
    </Modal>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="text-tx1">{v}</span>
    </div>
  );
}
