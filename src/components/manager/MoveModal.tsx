"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { Modal } from "@/components/ui/Modal";
import { Notice } from "@/components/ui/Notice";
import { RangeSlider } from "@/components/manager/RangeSlider";
import { useMove } from "@/hooks/useMove";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useOracleReference } from "@/hooks/useOracleReference";
import { rangeOffReference, spotOffsetBps, sqrtPriceTick } from "@/lib/oracleReference";
import { swapOverOracleBudget } from "@/lib/planner/spotGuard";
import { StaleOracleNotice, SwapDeviationNotice } from "@/components/manager/OracleNotices";
import { MoveRefused, moveDestinations, planMove, type MoveRefusal } from "@/lib/planner/move";
import { defaultRecenterRange } from "@/lib/planner/recenter";
import { fmtAmount, fmtPrice, priceAtTick, tickFromSqrtPriceX96 } from "@/lib/format";
import { TxFeedback } from "@/components/ui/TxFeedback";
import { poolIdOf } from "@/lib/planner/allocate";
import { poolLiquidityFor, poolPriceFor } from "@/lib/managerView";
import type { ManagerPool, PositionView } from "@/lib/types";
import { DEFAULT_SLIPPAGE_BPS, clampToleranceBps } from "@/lib/planner/constants";

// Move a position into ANOTHER of the manager's pools, in one transaction: free it here, swap what
// the destination range needs, add it there — all inside one Uniswap v4 unlock.
//
// The alternative available until now was withdraw-then-allocate: two transactions, two oracle checks
// at two different prices, and a window in between where the capital earned nothing.
//
// Destinations are the manager's OWN pools and nothing else. The set is fixed when the manager is
// created and the contract reverts `UnknownPool` for anything outside it, so a picker offering more
// would be offering reverts.
//
// On a v2.2 manager (`bridge`) a destination that shares nothing with what the position frees is
// offered too, when another of the manager's pools connects the two: the planner adds a bridge swap
// there between the pull and the add (task_058), and the call goes out as the four-argument overload.
export function MoveModal({
  open,
  onClose,
  position,
  manager,
  chainId,
  pools,
  bridge = false,
  idle: managerIdle,
  get,
  isOwner,
  onMoved,
}: {
  open: boolean;
  onClose: () => void;
  position: PositionView | null;
  manager: Address;
  chainId: number;
  /** Every pool this manager was configured with, as the lens reported them. */
  pools: readonly ManagerPool[] | undefined;
  /** This manager's code has the bridge overload of `moveLiquidity` (v2.2; see useMoveSupport). */
  bridge?: boolean;
  /**
   * The manager's idle balances (task_337): a currency the destination does not trade is bridged with
   * what the position frees of it, so the move also clears a balance an earlier move left behind.
   */
  idle?: readonly { currency: Address; amount: bigint }[];
  get: (a: Address) => { symbol: string; decimals: number };
  isOwner: boolean;
  onMoved: () => void;
}) {
  const { move, isPending, isSimulating, isConfirming, isConfirmed, error, reverted, receiptError, hash, reset } = useMove(manager, chainId);
  const [toPoolId, setToPoolId] = useState<string>("");
  const [lower, setLower] = useState(0);
  const [upper, setUpper] = useState(0);
  const [slippage, setSlippage] = useState(String(DEFAULT_SLIPPAGE_BPS));

  // Pools that share a currency with the position, and of those the ones it would carry something into
  // right now. They differ when the position is out of range: all of it sits in one currency, and a pool
  // that trades only the other one would be entered with nothing — a `ZeroLiquidity` revert (task_132).
  const sharing = useMemo(
    () => (position ? moveDestinations(pools, position.key, poolIdOf, undefined, { bridge }) : []),
    [pools, position, bridge],
  );
  const destinations = useMemo(
    () => (position ? moveDestinations(pools, position.key, poolIdOf, position, { bridge }) : []),
    [pools, position, bridge],
  );
  const destination = destinations.find((p) => poolIdOf(p.key).toLowerCase() === toPoolId);

  const destSpacing = destination?.key.tickSpacing ?? 60;
  const destTick = destination?.sqrtPriceX96 ? tickFromSqrtPriceX96(destination.sqrtPriceX96) : 0;

  // An operator's range is measured against the oracle reference, not against the pool (task_054).
  const ref = useOracleReference(manager, chainId, destination?.key.currency0, destination?.key.currency1);
  const centreOn = !isOwner ? ref.tick : undefined;

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot seed when the modal opens
    setToPoolId(destinations[0] ? poolIdOf(destinations[0].key).toLowerCase() : "");
    setSlippage(String(DEFAULT_SLIPPAGE_BPS));
    reset();
  }, [open, position?.salt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seeding the range waits for the destination, and re-seeds when the destination changes: a range
  // from the pool being left behind means nothing in the pool being entered.
  //
  // Once per destination, not once per tick (task_108). The manager page re-reads managerConfig when
  // the tab regains focus (task_104), so the destination's live tick moves under the modal, and a
  // seed keyed on it threw away whatever the user had dragged the range to. The tick is read at seed
  // time and is not a dependency — the way Recenter treats curTick. The operator's `centreOn` stays
  // a key: their range is anchored to the oracle reference (task_054) and following it is deliberate.
  const hasDestPrice = destination?.sqrtPriceX96 !== undefined;
  const seededFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open) {
      seededFor.current = undefined;
      return;
    }
    if (!destination || !hasDestPrice) return;
    const seedKey = `${toPoolId}:${centreOn ?? ""}`;
    if (seededFor.current === seedKey) return;
    seededFor.current = seedKey;
    const width = position ? position.tickUpper - position.tickLower : destSpacing * 20;
    const d = defaultRecenterRange(destTick, 0, width, destSpacing, centreOn);
    setLower(d.lower);
    setUpper(d.upper);
  }, [open, toPoolId, centreOn, hasDestPrice]); // eslint-disable-line react-hooks/exhaustive-deps

  useOnConfirmed(isConfirmed, () => {
    onMoved();
    onClose();
  });

  // Clamped, not taken as typed: a figure past 10 000 bps crashed the planner in render (task_154).
  const slippageBps = clampToleranceBps(Number(slippage)) || DEFAULT_SLIPPAGE_BPS;
  const planned = useMemo((): { plan?: ReturnType<typeof planMove>; refusal?: MoveRefusal; failure?: string } => {
    if (!position || !destination?.sqrtPriceX96 || lower >= upper) return {};
    try {
      const plan = planMove(
        position,
        {
          key: destination.key,
          tickLower: lower,
          tickUpper: upper,
          sqrtPriceX96: destination.sqrtPriceX96,
          liquidity: poolLiquidityFor(pools, destination.key),
          // Only an operator is measured against the spot bound; the owner's own swap is not gated, so
          // capping theirs would just leave the new position unbalanced for no reason.
          spotToleranceBps: isOwner ? undefined : ref.maxSpotDeviationBps,
          // Measured from the reference, so the budget counts where the pool already sits (R9).
          spotReferenceTick: isOwner ? undefined : ref.tickExact,
        },
        { slippageBps: slippageBps, autoBalance: true, bridge: bridge ? { pools: pools ?? [], idle: managerIdle } : undefined },
      );
      return { plan };
    } catch (e) {
      // The planner refuses impossible moves (nothing to move, nothing carried into this pool, a
      // balancing swap larger than the position frees, a range the carried side cannot fill). That is a
      // disabled button with the reason below, not a thrown render. Anything else is a fault, not a
      // refusal: it is shown as what it is instead of being passed off as "zero liquidity" (task_154).
      if (e instanceof MoveRefused) return { refusal: e.reason };
      return { failure: e instanceof Error ? e.message : String(e) };
    }
  }, [position, destination, lower, upper, slippageBps, pools, isOwner, ref.maxSpotDeviationBps, ref.tickExact, bridge, managerIdle]);

  const { plan, refusal, failure } = planned;

  // An operator's bridge swap is judged by the oracle on the BRIDGE pool's pair (task_058): it needs a
  // fresh feed for both of its currencies, or the call fails closed (OperatorSwapUnverified).
  const bridgeKey = plan?.bridgeKey;
  const bridgeRef = useOracleReference(manager, chainId, bridgeKey?.currency0, bridgeKey?.currency1);

  if (!position) return null;

  const from0 = get(position.key.currency0);
  const from1 = get(position.key.currency1);
  const to0 = destination ? get(destination.key.currency0) : undefined;
  const to1 = destination ? get(destination.key.currency1) : undefined;
  const destDec0 = to0?.decimals ?? 18;
  const destDec1 = to1?.decimals ?? 18;
  const priceAt = (tick: number) => priceAtTick(tick, destDec0, destDec1);

  const busy = isPending || isConfirming;
  const rangeValid = lower < upper;
  // Truncated midpoint, unrounded reference, floored bps — the contract's own arithmetic (the audit's M5).
  const offsetBps = !isOwner && rangeValid ? rangeOffReference(lower, upper, ref) : undefined;
  const offsetTooFar = offsetBps !== undefined;
  const noOracle = !isOwner && !ref.isLoading && !ref.oracle;
  // A feed past its heartbeat: the oracle declines to judge and the operator's call fails closed (U6).
  const stale = !isOwner && !noOracle && ref.stale;
  // Where the destination pool already sits against the reference: the add there is checked on the
  // price after the balancing swap, and that swap starts from here (the audit's R9).
  const destPoolTick = destination?.sqrtPriceX96 !== undefined ? sqrtPriceTick(destination.sqrtPriceX96) : undefined;
  const spotOff =
    !isOwner && ref.tickExact !== undefined && destPoolTick !== undefined ? spotOffsetBps(destPoolTick, ref.tickExact) : undefined;
  const spotBlocked =
    spotOff !== undefined && ref.maxSpotDeviationBps !== undefined && Math.abs(spotOff) > ref.maxSpotDeviationBps;
  // Belt and braces next to the move's pre-simulation: an operator's move the modal already knows will
  // be refused keeps the button disabled, and so does one whose guards are still loading (R8).
  const bridgeUnpriced = !isOwner && !!bridgeKey && !noOracle && !bridgeRef.isLoading && bridgeRef.tick === undefined;
  const bridgeStale = !isOwner && !!bridgeKey && !noOracle && bridgeRef.stale;
  const operatorBlocked =
    !isOwner && (ref.isLoading || noOracle || stale || offsetTooFar || (!!bridgeKey && (bridgeRef.isLoading || bridgeUnpriced || bridgeStale)));
  const swap = plan?.add.swapAmountIn && plan.add.swapAmountIn > 0n ? plan.add : undefined;
  // The oracle's check on the swap itself — fee included — for an operator. A warning only (U6).
  const swapOver =
    isOwner || !destination?.sqrtPriceX96
      ? undefined
      : swapOverOracleBudget({
          feePips: destination.key.fee,
          sqrtPriceX96: destination.sqrtPriceX96,
          referenceTick: ref.tickExact,
          maxDeviationBps: ref.maxDeviationBps,
          swap,
          liquidity: poolLiquidityFor(pools, destination.key),
          slippageBps: slippageBps,
        });
  const bridgeSwap = plan?.bridge;
  const bridgeFrom = bridgeSwap && bridgeKey ? get(bridgeSwap.zeroForOne ? bridgeKey.currency0 : bridgeKey.currency1) : undefined;
  const bridgeTo = bridgeSwap && bridgeKey ? get(bridgeSwap.zeroForOne ? bridgeKey.currency1 : bridgeKey.currency0) : undefined;
  const bridgeOver =
    isOwner || !bridgeSwap || !bridgeKey
      ? undefined
      : swapOverOracleBudget({
          feePips: bridgeKey.fee,
          sqrtPriceX96: poolPriceFor(pools, bridgeKey) ?? 0n,
          referenceTick: bridgeRef.tickExact,
          maxDeviationBps: bridgeRef.maxDeviationBps,
          swap: { zeroForOne: bridgeSwap.zeroForOne, swapAmountIn: bridgeSwap.amountIn },
          liquidity: poolLiquidityFor(pools, bridgeKey),
          slippageBps: slippageBps,
        });
  const swapFrom = swap ? (swap.zeroForOne ? to0 : to1) : undefined;
  const swapTo = swap ? (swap.zeroForOne ? to1 : to0) : undefined;

  // A destination that shares only one currency re-deploys only that side. The other is not lost — the
  // unlock leaves it as a credit and the manager takes it onto its own balance — but it stops earning,
  // and on a pair that overlaps in the small side that can be nearly the whole position. Valued in the
  // SOURCE pool's token1, so the share needs no external price feed.
  const srcPrice = (Number(position.sqrtPriceX96) / 2 ** 96) ** 2;
  const freedValue = Number(position.amount1) + Number(position.amount0) * srcPrice;
  const idleValue = plan ? Number(plan.idle1) + Number(plan.idle0) * srcPrice : 0;
  const carriedPct = plan && freedValue > 0 ? Math.max(0, 1 - idleValue / freedValue) * 100 : undefined;
  // Through a bridge both sides can be left over: the side not bridged, and the part of the bridged side
  // the swap could not take. The notice names the larger of the two by value.
  const idle = !plan
    ? undefined
    : plan.idle0 > 0n && (plan.idle1 === 0n || Number(plan.idle0) * srcPrice >= Number(plan.idle1))
      ? { amount: plan.idle0, token: from0 }
      : plan.idle1 > 0n
        ? { amount: plan.idle1, token: from1 }
        : undefined;

  // Out of range and nothing to carry anywhere: say which currency the position is in, and what to do.
  const heldOnly =
    position.amount0 > 0n && position.amount1 === 0n
      ? from0
      : position.amount1 > 0n && position.amount0 === 0n
        ? from1
        : undefined;
  const refusalText: Record<MoveRefusal, string> = {
    "nothing-to-move": "This position has no liquidity to move.",
    "no-shared-currency": "The destination pool trades neither of this position's currencies.",
    "no-bridge-pool":
      "The destination pool trades neither of this position's currencies, and none of this manager's other pools connects them for a bridge swap.",
    "round-trip":
      "The balancing swap would buy back a currency the bridge just sold. An operator's move is refused for that (OperatorSwapRoundTrip); pick another range.",
    "nothing-carried": `The position is entirely in ${heldOnly?.symbol ?? "one currency"} right now, and this pool does not trade it — the move would re-deploy nothing and revert.`,
    "swap-exceeds": "The balancing swap would be larger than what the position frees on that side. Pick a range closer to the pool price.",
    "zero-liquidity": "What this move carries can't be added to the chosen range — it would mint zero liquidity and revert. Widen the range or centre it on the pool price.",
  };

  return (
    <Modal open={open} onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line px-6 py-4">
        <div>
          <h2 className="font-display text-[17px] font-semibold">Move to another pool</h2>
          <div className="mt-0.5 text-[12px] text-tx3">
            From {from0.symbol}/{from1.symbol} · {position.key.fee / 10000}% — one transaction: out, swap, in
          </div>
        </div>
        <button onClick={onClose} className="text-[20px] text-tx3 hover:text-tx" aria-label="Close">
          ×
        </button>
      </div>

      <div className="space-y-5 p-6">
        {destinations.length === 0 && sharing.length > 0 ? (
          <Notice>
            This position is out of range and holds only {heldOnly?.symbol ?? "one of its currencies"}, and none
            of this manager&apos;s other pools trades it — a move would re-deploy nothing. Recenter it inside
            its own pool instead: that swaps into the pair and re-opens the range around the price.
          </Notice>
        ) : destinations.length === 0 ? (
          <Notice>
            This manager has no other pool that trades {from0.symbol} or {from1.symbol} and has a
            readable price{bridge ? ", nor one reachable through a bridge swap in another of its pools" : ""}.
            A move re-deploys what this position frees, so the destination has to share a currency with it
            {bridge ? " or be one swap away from it" : ""} — and pools are fixed when a manager is created.
          </Notice>
        ) : (
          <>
            <div className="space-y-2">
              <label className="text-[12.5px] font-semibold text-tx2">Destination pool</label>
              <select
                className="w-full rounded-[11px] border border-line2 bg-bg px-3 py-2.5 text-[13px] outline-none"
                value={toPoolId}
                onChange={(e) => setToPoolId(e.target.value)}
              >
                {destinations.map((p) => {
                  const id = poolIdOf(p.key).toLowerCase();
                  return (
                    <option key={id} value={id}>
                      {get(p.key.currency0).symbol}/{get(p.key.currency1).symbol} · {p.key.fee / 10000}%
                    </option>
                  );
                })}
              </select>
            </div>

            {destination && (
              <div className="rounded-[12px] border border-line2 bg-bg px-4 py-4">
                <RangeSlider
                  curTick={destTick}
                  tickSpacing={destSpacing}
                  lower={lower}
                  upper={upper}
                  onLower={setLower}
                  onUpper={setUpper}
                  priceAt={priceAt}
                  domainHalf={Math.max((upper - lower) * 2, destSpacing * 50)}
                />
              </div>
            )}

            <details className="rounded-[11px] border border-line2 bg-bg px-3.5 py-2.5">
              <summary className="cursor-pointer text-[12.5px] text-tx2">Advanced — swap slippage</summary>
              <label className="mt-3 flex items-center gap-2 text-[11.5px] text-tx3">
                slippage (bps)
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

            {plan && destination && (
              <div className="space-y-1 rounded-[11px] border border-line bg-s1 px-3.5 py-3 text-[12px] text-tx2">
                <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Preview</div>
                <Row
                  k="Moving"
                  v={<span className="num">{plan.liquidity.toString()} liquidity</span>}
                />
                <Row
                  k="Into"
                  v={
                    <span>
                      {to0?.symbol}/{to1?.symbol} · {destination.key.fee / 10000}% at{" "}
                      <span className="num">{fmtPrice(priceAt(destTick))}</span>
                    </span>
                  }
                />
                <Row k="New range (ticks)" v={<span className="num">{lower} … {upper}</span>} />
                {carriedPct !== undefined && (
                  <Row
                    k="Carrying"
                    v={<span className="num">{carriedPct.toFixed(carriedPct >= 99.95 ? 0 : 1)}% of the position</span>}
                  />
                )}
                {bridgeSwap && bridgeFrom && bridgeTo && bridgeKey && (
                  <Row
                    k="Bridge swap"
                    v={
                      <span className="text-accent">
                        ⇄ {fmtAmount(bridgeSwap.amountIn, bridgeFrom.decimals, 6)} {bridgeFrom.symbol} → {bridgeTo.symbol} in{" "}
                        {get(bridgeKey.currency0).symbol}/{get(bridgeKey.currency1).symbol} · {bridgeKey.fee / 10000}%
                      </span>
                    }
                  />
                )}
                {swap && swapFrom && swapTo ? (
                  <Row
                    k="Balancing swap"
                    v={
                      <span className="text-accent">
                        ⇄ {fmtAmount(swap.swapAmountIn, swapFrom.decimals, 6)} {swapFrom.symbol} → {swapTo.symbol}
                      </span>
                    }
                  />
                ) : (
                  <Row k="Balancing swap" v="none (already balanced)" />
                )}
                {plan.bridgeClamped && (
                  <p className="pt-1 text-[11.5px] text-tx3">
                    Bridge capped: a larger swap would move the bridge pool past its own price limit and the
                    whole move would revert. The rest of {bridgeFrom?.symbol ?? "that side"} stays on the
                    manager as idle.
                  </p>
                )}
                {plan.swapClamped && (
                  <p className="pt-1 text-[11.5px] text-tx3">
                    Capped: a larger swap would move the destination pool past its own price limit
                    {isOwner ? "" : " or the price the oracle accepts for the add that follows it"}, and the
                    whole move would revert. The new position is only partly rebalanced; the unused side stays
                    on the manager as idle.
                  </p>
                )}
                <p className="pt-1 text-[11.5px] text-tx3">
                  The position is closed and re-opened inside one transaction, so nothing sits idle in
                  between. Fees it has earned are realised on the way out and stay on the manager.
                </p>
              </div>
            )}
          </>
        )}

        {!rangeValid && destinations.length > 0 && <Notice tone="danger">Lower tick must be below upper.</Notice>}

        {idle && (
          <Notice tone="warn">
            {plan?.bridge ? "Not carried by the bridge: " : `The destination does not trade ${idle.token.symbol}, so `}
            <span className="num">{fmtAmount(idle.amount, idle.token.decimals, 6)}</span> {idle.token.symbol}
            {carriedPct !== undefined && <> — {(100 - carriedPct).toFixed(1)}% of the position</>} stays on
            the manager as an idle balance instead of being re-deployed. The next allocate picks it up, or
            swap it into a destination currency first.
          </Notice>
        )}

        {noOracle && (
          <Notice tone="warn">
            This manager has no price oracle, so an operator can&apos;t move liquidity — the call fails
            closed. The owner connects one under Operators → Price oracle.
          </Notice>
        )}
        {stale && <StaleOracleNotice action="move liquidity" />}
        {bridgeUnpriced && (
          <Notice tone="warn">
            The oracle has no feed for both currencies of the bridge pool, so an operator&apos;s bridge swap
            fails closed (OperatorSwapUnverified). The owner sets the missing feed; until then only the owner
            can make this move.
          </Notice>
        )}
        {bridgeStale && <StaleOracleNotice action="bridge into this pool" />}
        {bridgeOver !== undefined && <SwapDeviationNotice bps={bridgeOver} maxDeviationBps={bridgeRef.maxDeviationBps!} />}
        {offsetTooFar && (
          <Notice tone="warn">
            This range sits {offsetBps!.toFixed(0)} bps from the oracle reference, and an operator&apos;s
            range may sit at most {ref.maxMidOffsetBps} bps from it — the manager will reject it. Centre
            the range on the fair price, which is where it opens by default.
          </Notice>
        )}
        {spotBlocked && (
          <Notice tone="warn">
            The destination pool trades <span className="num">{Math.abs(spotOff!).toFixed(0)}</span> bps{" "}
            {spotOff! > 0 ? "above" : "below"} the oracle reference, and an operator may add only within{" "}
            <span className="num">{ref.maxSpotDeviationBps}</span> bps of it — checked on the price after the
            balancing swap. Unless that swap brings the pool back inside, the manager will reject this with
            SpotPriceOutOfBounds. The owner is not gated.
          </Notice>
        )}
        {swapOver !== undefined && <SwapDeviationNotice bps={swapOver} maxDeviationBps={ref.maxDeviationBps!} />}
        {!isOwner && ref.tick !== undefined && !offsetTooFar && (
          <p className="text-[12px] text-tx3">
            Centred on the oracle reference (<span className="num">{fmtPrice(priceAt(ref.tick))}</span>),
            which is what an operator&apos;s range is measured against.
          </p>
        )}

        {refusal && rangeValid && <Notice tone="danger">{refusalText[refusal]}</Notice>}
        {failure && rangeValid && <Notice tone="danger">Couldn&apos;t plan this move: {failure}</Notice>}

        <TxFeedback status={{ error, reverted, receiptError, hash }} what="the move" chainId={chainId} />

        <button className="btn-accent w-full" disabled={!plan || busy || operatorBlocked} onClick={() => plan && move(plan)}>
          {isSimulating ? "Checking…" : isPending ? "Confirm in wallet…" : isConfirming ? "Moving…" : "Move liquidity"}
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

