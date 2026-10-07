"use client";

import { useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { Modal } from "@/components/ui/Modal";
import { Notice } from "@/components/ui/Notice";
import { RangeSlider } from "@/components/manager/RangeSlider";
import { useRecenter } from "@/hooks/useRecenter";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { defaultRecenterRange, planRecenter, recenterPreSwap } from "@/lib/planner/recenter";
import { useOracleReference } from "@/hooks/useOracleReference";
import { rangeOffReference, spotOffsetBps, sqrtPriceTick } from "@/lib/oracleReference";
import { swapOverOracleBudget } from "@/lib/planner/spotGuard";
import { StaleOracleNotice, SwapDeviationNotice } from "@/components/manager/OracleNotices";
import { fmtAmount, fmtPrice, fmtUsd, priceAtTick, tickFromSqrtPriceX96 } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import { TxFeedback } from "@/components/ui/TxFeedback";
import type { PositionView } from "@/lib/types";
import { DEFAULT_SLIPPAGE_BPS, clampToleranceBps } from "@/lib/planner/constants";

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
  poolLiquidity,
  isOwner,
  onRecentered,
}: {
  open: boolean;
  onClose: () => void;
  position: PositionView | null;
  manager: Address;
  chainId: number;
  get: (a: Address) => { symbol: string; decimals: number };
  price?: (a: Address) => number | undefined;
  /** The pool's active liquidity, when the manager read produced it — bounds the balancing swap. */
  poolLiquidity?: bigint;
  isOwner: boolean;
  onRecentered: () => void;
}) {
  const { recenter, isPending, isSimulating, isConfirming, isConfirmed, error, reverted, receiptError, hash, reset } = useRecenter(
    manager,
    chainId,
  );
  const [lower, setLower] = useState<number>(0);
  const [upper, setUpper] = useState<number>(0);
  const [slippage, setSlippage] = useState(String(DEFAULT_SLIPPAGE_BPS));

  const spacing = position?.key.tickSpacing ?? 60;
  const curTick = position ? tickFromSqrtPriceX96(position.sqrtPriceX96) : 0;

  // An operator's range must be centred on the oracle reference, not on the pool (task_054). The owner
  // is not gated and keeps the pool price, which is what they will actually trade at.
  const ref = useOracleReference(manager, chainId, position?.key.currency0, position?.key.currency1);
  const centreOn = !isOwner ? ref.tick : undefined;

  // Clear the last attempt and the slippage once per opening, not on every re-seed below. They used to
  // share the range's effect, so the oracle reference landing a moment after the modal opened (and
  // `centreOn` changing with it) reset the write — a click in that first second lost its hash and the
  // button came back for a second recenter (the audit's R8). The same split MoveModal has.
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot reset on open
    setSlippage(String(DEFAULT_SLIPPAGE_BPS));
    reset();
  }, [open, position?.salt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seed the default (symmetric, same-width) range whenever the modal opens on a position, and again
  // when an operator's reference arrives: their range is anchored to it (task_054), deliberately.
  useEffect(() => {
    if (!open || !position) return;
    const d = defaultRecenterRange(curTick, position.tickLower, position.tickUpper, spacing, centreOn);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot seed of the range on open
    setLower(d.lower);
    setUpper(d.upper);
  }, [open, position?.salt, centreOn]); // eslint-disable-line react-hooks/exhaustive-deps

  useOnConfirmed(isConfirmed, () => {
    onRecentered();
    onClose();
  });

  // Clamped, not taken as typed: a figure past 10 000 bps crashed the planner in render (task_154).
  const slippageBps = clampToleranceBps(Number(slippage)) || DEFAULT_SLIPPAGE_BPS;
  const preview = useMemo(() => {
    if (!position || lower >= upper) return undefined;
    const preSwap = recenterPreSwap(position, lower, upper, {
      poolLiquidity,
      // Only an operator is measured against the spot bound; the owner's own swap is not gated, so
      // capping theirs would just leave their position unbalanced for no reason.
      spotToleranceBps: isOwner ? undefined : ref.maxSpotDeviationBps,
      // Measured from the reference, so the budget counts where the pool already sits (the audit's R9).
      spotReferenceTick: isOwner ? undefined : ref.tickExact,
      // The leg's `swapPriceLimit` comes from the same slippage figure, for everyone. Without this bound
      // an owner's rebalance in a thin pool partially filled and the manager answered SwapSlippage —
      // with no pre-simulation on this path, a mined revert (the audit's R4).
      priceLimitBps: slippageBps,
    });
    const params = planRecenter(position, lower, upper, { slippageBps: slippageBps, preSwap, poolLiquidity });
    return { params, preSwap };
  }, [position, lower, upper, slippageBps, poolLiquidity, isOwner, ref.maxSpotDeviationBps, ref.tickExact]);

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

  // What the guard will say, computed the way the contract computes it. Only shown to an operator: the
  // owner passes regardless, and a warning they cannot act on is noise.
  // Truncated midpoint, unrounded reference, floored bps — the contract's own arithmetic (the audit's M5).
  const offsetBps = !isOwner && rangeValid ? rangeOffReference(lower, upper, ref) : undefined;
  const offsetTooFar = offsetBps !== undefined;
  const noOracle = !isOwner && !ref.isLoading && !ref.oracle;
  // A feed past its heartbeat: the oracle declines to judge and the operator's call fails closed (U6).
  const stale = !isOwner && !noOracle && ref.stale;
  // Where the pool already sits against the reference. The spot guard checks the price after the
  // balancing swap, but that swap starts from here, and the clamp above budgets from here too — so a
  // pool already past the bound is a revert the preview cannot size its way out of (the audit's R9).
  const poolTick = sqrtPriceTick(position.sqrtPriceX96);
  const spotOff = !isOwner && ref.tickExact !== undefined && poolTick !== undefined ? spotOffsetBps(poolTick, ref.tickExact) : undefined;
  const spotBlocked =
    spotOff !== undefined && ref.maxSpotDeviationBps !== undefined && Math.abs(spotOff) > ref.maxSpotDeviationBps;
  // An operator's call the modal already knows the manager will refuse. Recenter has no pre-simulation,
  // so letting the button through meant a paid, predictable revert (R8). While the reference is still
  // loading the guards cannot be evaluated at all — wait for it rather than guess. The owner is not
  // gated by any of these.
  const operatorBlocked = !isOwner && (ref.isLoading || noOracle || stale || offsetTooFar);
  const swap = preview?.preSwap;
  // The oracle's check on the swap itself — fee included — for an operator. A warning only (U6).
  const swapOver = isOwner
    ? undefined
    : swapOverOracleBudget({
        feePips: position.key.fee,
        sqrtPriceX96: position.sqrtPriceX96,
        referenceTick: ref.tickExact,
        maxDeviationBps: ref.maxDeviationBps,
        swap,
        liquidity: poolLiquidity,
        slippageBps: slippageBps,
      });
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
          <summary className="cursor-pointer text-[12.5px] text-tx2">Advanced — price tolerance</summary>
          {/* One figure for the swap limit, its minimum output and the liquidity floor — and the floor reads
              it as a move of price, so that is what it is called (task_140, as task_133 did for allocate). */}
          <label className="mt-3 flex items-center gap-2 text-[11.5px] text-tx3">
            price tolerance (bps)
            <input
              inputMode="numeric"
              className="num w-24 rounded-[9px] border border-line2 bg-bg p-1.5"
              value={slippage}
              placeholder={String(DEFAULT_SLIPPAGE_BPS)}
              onChange={(e) => setSlippage(e.target.value)}
              onBlur={() => setSlippage(String(slippageBps))}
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
            {swap?.clamped && (
              <p className="pt-1 text-[11.5px] text-tx3">
                Capped: a larger swap would move the pool past its own price limit
                {isOwner ? "" : " or the price the oracle accepts for the add that follows it"}, and the
                whole operation would revert. This one rebalances part of the way — run it again to go
                further.
              </p>
            )}
            <Row k="Min liquidity re-added" v={<span className="num">{preview.params.minLiquidity.toString()}</span>} />
          </div>
        )}

        {!rangeValid && <Notice tone="danger">Lower tick must be below upper.</Notice>}

        {/* Operator-only guards, stated before the wallet opens rather than after the revert. */}
        {noOracle && (
          <Notice tone="warn">
            This manager has no price oracle, so an operator can&apos;t recenter at all — the call fails
            closed. The owner connects one under Operators → Price oracle.
          </Notice>
        )}
        {stale && <StaleOracleNotice action="recenter" />}
        {offsetTooFar && (
          <Notice tone="warn">
            This range sits {offsetBps!.toFixed(0)} bps from the oracle reference, and an operator&apos;s
            range may sit at most {ref.maxMidOffsetBps} bps from it — the manager will reject it. Centre
            the range on the fair price (the default when this modal opens does exactly that), or
            pre-swap first and re-add centred.
          </Notice>
        )}
        {spotBlocked && (
          <Notice tone="warn">
            The pool trades <span className="num">{Math.abs(spotOff!).toFixed(0)}</span> bps{" "}
            {spotOff! > 0 ? "above" : "below"} the oracle reference, and an operator may re-add only within{" "}
            <span className="num">{ref.maxSpotDeviationBps}</span> bps of it — checked on the price after the
            balancing swap. Unless that swap brings the pool back inside, the manager will reject this with
            SpotPriceOutOfBounds. The owner is not gated.
          </Notice>
        )}
        {swapOver !== undefined && <SwapDeviationNotice bps={swapOver} maxDeviationBps={ref.maxDeviationBps!} />}
        {!isOwner && ref.tick !== undefined && !offsetTooFar && (
          <p className="text-[12px] text-tx3">
            Centred on the oracle reference (<span className="num">{fmtPrice(priceAt(ref.tick))}</span>),
            which is what an operator&apos;s range is measured against — not on the live pool price.
          </p>
        )}

        <TxFeedback status={{ error, reverted, receiptError, hash }} what="the recenter" chainId={chainId} />

        <button
          className="btn-accent w-full"
          disabled={!preview || busy || operatorBlocked}
          onClick={() => preview && recenter(preview.params)}
        >
          {isSimulating ? "Checking…" : isPending ? "Confirm in wallet…" : isConfirming ? "Recentering…" : "Recenter"}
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
