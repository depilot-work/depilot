"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Address } from "viem";
import { SITE_URL } from "@config/app";
import { usePool } from "@/hooks/usePool";
import { usePositionHistory } from "@/hooks/usePositionHistory";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { Spinner } from "@/components/ui/Spinner";
import { InfoHint, type HintAlign } from "@/components/ui/InfoHint";
import { CopyButton } from "@/components/CopyButton";
import { ChevronRight } from "@/components/ui/Icon";
import { rowClickToggles } from "@/components/manager/cardDetails";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import { PriceRangeBar } from "@/components/manager/PriceRangeBar";
import { SplitBar } from "@/components/charts/SplitBar";
import { DivergingBars } from "@/components/charts/DivergingBars";
import { EarnedBreakdown } from "@/components/manager/EarnedBreakdown";
import { CumulativeFeesPanel } from "@/components/manager/CumulativeFeesPanel";
import { PoolFeesPanel } from "@/components/manager/PoolFeesPanel";
import { feesPanelState } from "@/lib/charts/poolFees";
import { Swatch } from "@/components/charts/Swatch";
import { SERIES } from "@/components/charts/tokens";
import { poolIdOf } from "@/lib/planner/allocate";
import { fmtAge, fmtAmount, fmtAprWindow, fmtDate, fmtDateTime, fmtPoolSharePct, fmtUsd, inRange, priceAtTick, shortAddr, stableToUsd, tickFromSqrtPriceX96 } from "@/lib/format";
import { poolSharePct } from "@/lib/valuation";
import { valueUsd } from "@/lib/pricing/usd";
import { earnedRows, realisedYield } from "@/lib/data/realisedYield";
import { historySourceLabel } from "@/lib/data/historySource";
import { positionIl } from "@/lib/data/positionIl";
import { useManagerLedger } from "@/hooks/useManagerLedger";
import type { PositionView } from "@/lib/types";

export function PositionCard({
  p,
  chainId,
  manager,
  get,
  price,
  poolLiquidity,
  protocolFeeBps,
  advanced,
  onToggleDetails,
  busy,
  onCollect,
  onRecenter,
  onMove,
  strategy,
}: {
  /** task_231: the Think Tank strategy this browser bound the position to. */
  strategy?: { slug: string; title: string };
  p: PositionView;
  chainId: number;
  manager: Address;
  get: (a: Address) => { symbol: string; decimals: number };
  price?: (a: Address) => number | undefined; // real USD (Uniswap API → pool → oracle); $1-par fallback
  // The pool's currently-active liquidity (UniLens.managerConfig → getLiquidity). Undefined ⇒ not read
  // for this chain/pool, which is why "Pool share" shows an em dash rather than 0%.
  poolLiquidity?: bigint;
  /** Доля протокола от комиссий, из конфига менеджера. «Earned» ниже показано уже за её вычетом. */
  protocolFeeBps: number;
  /** This card's effective mode: the global one, unless the user flipped this card (task_185). */
  advanced: boolean;
  /** Flips this card against the global mode. Takes the salt so the page can pass one stable function. */
  onToggleDetails?: (salt: string) => void;
  busy: boolean;
  onCollect?: () => void; // undefined ⇒ hidden: the wallet may not collect here (task_248)
  onRecenter?: () => void; // volatile only — opens the Recenter modal (undefined ⇒ button hidden)
  // Volatile managers created from the 2026-09-08 release onward. Older clones have no moveLiquidity
  // at all, so the button is absent rather than present and reverting.
  onMove?: () => void;
}) {
  const t0 = get(p.key.currency0);
  const t1 = get(p.key.currency1);
  const ok = inRange(p);
  const poolId = useMemo(() => poolIdOf(p.key), [p.key]);
  // The fees panel needs every one of these to tell "no analytics on this chain" from "loading", from
  // "the source did not answer" and from "this pool is not listed" — and, since task_189, to say when
  // the backup index (The Graph) is off rather than suggest waiting.
  const { apr, days, isPending, isError, hasSource, gatewayFailed, reserve } = usePool(chainId, poolId);

  // Real USD when the pricing service knows the token. Without a price lookup at all (the stable
  // screens), the legacy $1-par model. With a lookup that does not know the token: `undefined` —
  // not $1 (a volatile token faked at par) and not $0 (task_078). The card then shows what it can
  // price as a floor and names the leg it cannot.
  const usd = (raw: bigint, token: Address, decimals: number): number | undefined => {
    if (!price) return stableToUsd(raw, decimals);
    const px = price(token);
    return px !== undefined ? valueUsd(raw, decimals, px) : undefined;
  };
  const usd0raw = usd(p.amount0, p.key.currency0, t0.decimals);
  const usd1raw = usd(p.amount1, p.key.currency1, t1.decimals);
  const unpricedLegs = [usd0raw === undefined && p.amount0 > 0n ? t0.symbol : null, usd1raw === undefined && p.amount1 > 0n ? t1.symbol : null].filter(
    (x): x is string => !!x,
  );
  const usd0 = usd0raw ?? 0;
  const usd1 = usd1raw ?? 0;
  const totalUsd = usd0 + usd1;
  const feesUsd = (usd(p.fees0, p.key.currency0, t0.decimals) ?? 0) + (usd(p.fees1, p.key.currency1, t1.decimals) ?? 0);

  const feesState = feesPanelState({ hasSource, isPending, isError, days, poolResolved: !isPending && !isError, gatewayFailed, reserve });

  // Human price (token1 per token0) accounting for decimals; tick→price.
  // Bind the decimals as primitives, not via t0/t1 inside the closure: a closure capturing the meta
  // OBJECTS makes the React Compiler treat them as possibly-mutated and bail out of compiling the
  // whole component (the same trap the props note further down describes).
  const dec0 = t0.decimals;
  const dec1 = t1.decimals;
  const priceAt = (tick: number) => priceAtTick(tick, dec0, dec1);
  // `undefined` rather than the tick-0 that `tickFromSqrtPriceX96` returns for an unread pool: a
  // marker on a fabricated tick is worse than no marker.
  const curTick = p.sqrtPriceX96 === 0n ? undefined : tickFromSqrtPriceX96(p.sqrtPriceX96);

  // Trader metrics (decimal-independent: the 10**dec factor cancels in the ratios below).
  const pLower = priceAt(p.tickLower);
  const pUpper = priceAt(p.tickUpper);
  // Headroom needs a live price to be headroom *from*. With the pool unread there is none, so the
  // field shows an em dash — the previous version measured against a fabricated tick 0 and printed a
  // confident percentage derived from a price the pool never had.
  const pCur = curTick !== undefined ? priceAt(curTick) : undefined;
  const downPct = pCur !== undefined && pCur > 0 ? (1 - pLower / pCur) * 100 : undefined; // headroom to the lower bound
  const upPct = pCur !== undefined && pCur > 0 ? (pUpper / pCur - 1) * 100 : undefined; // headroom to the upper bound
  // Concentration vs full-range v2: 1 / (1 − (Pa/Pb)^¼) (Uniswap v3 whitepaper capital-efficiency).
  const boundRatio = pUpper > 0 ? pLower / pUpper : 0;
  const capEff = boundRatio > 0 && boundRatio < 1 ? 1 / (1 - Math.pow(boundRatio, 0.25)) : undefined;
  const pct0 = totalUsd > 0 ? (usd0 / totalUsd) * 100 : undefined; // token0 share of position value

  // On-demand history + IL (no RPC until the user clicks "Load history").
  const history = usePositionHistory(manager, chainId, p.salt, p.openedAt);
  // No manual useMemo here on purpose. The hand-written dependency list could not survive `dec0`/`dec1`
  // being locals rather than property reads (react-hooks/preserve-manual-memoization), and the React
  // Compiler — enabled in next.config.mjs — infers the correct dependencies for this itself. This is a
  // pure call over values already in scope, which is exactly what it memoizes well.
  // IL by segment (task_289): the open stretch of the position against what went into IT, from the
  // manager ledger. Without a ledger, the opening deposit is a basis only while nothing has changed the
  // position; after a recenter part of that deposit sits in the manager's idle balance, and measuring
  // against it showed −73% on a position that was ahead of holding.
  const ledger = useManagerLedger(chainId, manager);
  const ledgerPos = ledger.data?.positions.get(p.salt.toLowerCase());
  const ilInfo = positionIl({
    segments: ledgerPos?.verified ? ledgerPos.segments : undefined,
    entry: history.data?.entry,
    events: history.data?.events,
    now: { amount0: p.amount0, amount1: p.amount1 },
    dec0,
    dec1,
    price0: price?.(p.key.currency0),
    price1: price?.(p.key.currency1),
  });
  const ilDetail = ilInfo.current;
  const il = ilDetail?.pct;
  // `now` is read on the client after mount (keeps render pure + avoids an SSR hydration mismatch); the
  // "open for" label is a snapshot, it needn't tick every second.
  const [nowSec, setNowSec] = useState(0);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot client clock read on mount
    setNowSec(Math.floor(Date.now() / 1000));
  }, []);

  // Everything this position has earned, at today's prices, AFTER the protocol fee: unclaimed plus
  // already collected, less the cut. The diverging chart needs the lifetime figure — comparing only
  // *unclaimed* fees against lifetime divergence would understate the fee side by however much has
  // already been taken out.
  //
  // Since task_075 the sum lives in `lib/data/realisedYield.ts` rather than here, because the manager
  // hero needs the same number over every position and two copies of one formula is how this
  // repository keeps breaking (audit 2026-08, finding 1.2). The module also answers the three things
  // this card could not: the figure in percent a year, what the cut takes, and whether it is a lower
  // bound.
  const earned = realisedYield(
    [
      {
        currency0: p.key.currency0,
        currency1: p.key.currency1,
        decimals0: t0.decimals,
        decimals1: t1.decimals,
        fees0: p.fees0,
        fees1: p.fees1,
        openedAt: Number(p.openedAt),
        ...(history.data ? { history: history.data } : {}),
      },
    ],
    (a) => price?.(a),
    // Before mount the clock reads 0, so the annualised figure is simply absent for one render
    // rather than computed against 1970 — the dollars are exact either way.
    nowSec * 1000,
    protocolFeeBps,
  );
  // Всё, что показывает деньги на этой карточке, берёт их отсюда — из строк, округлённых так, чтобы
  // сходиться между собой. Иначе плитка, разбор и столбик чарта печатают три версии одного числа.
  const rows = earnedRows(earned);
  const earnedUsd = rows?.net ?? feesUsd;
  const glyphs = [
    { address: p.key.currency0, symbol: t0.symbol },
    { address: p.key.currency1, symbol: t1.symbol },
  ];
  const noFees = p.fees0 === 0n && p.fees1 === 0n;
  const feesBreakdown = `${fmtAmount(p.fees0, t0.decimals, 4)} ${t0.symbol} + ${fmtAmount(p.fees1, t1.decimals, 4)} ${t1.symbol}`;
  const openedSec = Number(p.openedAt);

  // Per-card disclosure (task_185). The row click and the chevron both call the page with the salt;
  // the page owns the state, so "Expand all" and a global mode change can reset it.
  const detailsId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  // Set when the user collapses this card, read after the commit that collapsed it. A collapse that
  // came from the global switch or "Collapse all" does not scroll.
  const scrollOnCollapse = useRef(false);
  const salt = p.salt;
  const pairLabel = `${t0.symbol}/${t1.symbol} ${p.key.fee / 10000}%`;
  const toggleDetails = () => {
    if (!onToggleDetails) return;
    scrollOnCollapse.current = advanced;
    onToggleDetails(salt);
  };
  const onRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onToggleDetails) return;
    if (!rowClickToggles(e.target, e.currentTarget, window.getSelection()?.toString())) return;
    toggleDetails();
  };
  // Collapsing a long Advanced card from its bottom button leaves the viewport somewhere in the next
  // card. Bring this one's top back under the sticky header — only if it went above it.
  useEffect(() => {
    if (advanced || !scrollOnCollapse.current) return;
    scrollOnCollapse.current = false;
    const id = requestAnimationFrame(() => {
      const el = cardRef.current;
      if (!el) return;
      const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
      if (el.getBoundingClientRect().top >= headerBottom) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [advanced]);

  // scroll-mt = the sticky Header's height, measured: 71px from `sm` up, 91px below it, where the
  // network name wraps onto two lines.
  return (
    <div ref={cardRef} className="card scroll-mt-[91px] p-4 transition hover:border-accent-line sm:scroll-mt-[71px]">
      {/* Top row — both modes: identity · value/APR · unclaimed fees · actions. In Lite this is the
          whole card (compact); Advanced adds the charts/breakdowns + lifetime below. Clicking it
          (outside its controls) opens or closes this card's details; the chevron at the end of the
          actions is the keyboard and screen-reader way to do the same, so the row itself is not a
          button — it holds buttons. */}
      <div
        className={`flex flex-wrap items-center gap-x-4 gap-y-3 ${onToggleDetails ? "group/pos cursor-pointer" : ""}`}
        onClick={onRowClick}
      >
        <TokenGlyphStack tokens={glyphs} chainId={chainId} size={26} />
        <span className="font-display text-[15px] font-semibold">
          {t0.symbol}/{t1.symbol}
        </span>
        <span className="num text-[11.5px] text-tx3">{p.key.fee / 10000}%</span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
            ok ? "border-accent-line bg-accent-soft text-accent" : "border-[rgba(255,199,107,.34)] bg-[rgba(255,199,107,.14)] text-warn"
          }`}
        >
          <span className={ok ? "dot-live" : "h-[7px] w-[7px] rounded-full bg-warn"} />
          {ok ? "in range" : "out of range"}
        </span>
        {strategy && (
          <Link
            href={`${SITE_URL}/strategies/${strategy.slug}`}
            onClick={(e) => e.stopPropagation()}
            title={strategy.title}
            data-testid="position-strategy"
            className="rounded-full border border-accent-line px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-accent-soft"
          >
            Strategy
          </Link>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2.5">
          <div className="text-right">
            <div
              className="num font-display text-[18px] font-semibold leading-none"
              title={unpricedLegs.length ? `No USD price for ${unpricedLegs.join(", ")} — not counted` : undefined}
            >
              {unpricedLegs.length ? "≥ " : ""}
              {fmtUsd(totalUsd)}
            </div>
            {/* The window rides along with the figure (fmtAprWindow → "4.11% APR · 24h"). Since
                task_083 the headline is one day on every source, so the suffix no longer separates
                two meanings — it states the one they now share. The fortnight is the fee-bar chart
                below, not a second percentage (task_189 removed the 14-day average). */}
            <div
              className={`num mt-1 cursor-help text-[12px] leading-none ${apr ? "text-accent" : "text-tx3"}`}
              title={
                apr
                  ? `Fee APR of the pool: its fees over the last ${apr.windowDays === 1 ? "24 hours" : `${apr.windowDays} days`}, over its total value locked, annualized. One day moves several-fold on a single large swap — the daily fee bars below show how jumpy this pool is. It describes the pool, not this position — a position outside its range earns nothing while this number stays positive.`
                  : "Fee APR needs pool analytics — no source has data for this pool"
              }
            >
              {apr ? `${fmtAprWindow(apr.pct, apr.windowDays)} · plan` : "APR —"}
            </div>
          </div>
          {/* Plan and fact, side by side and named. The number on the left is what the POOL pays; the
              one here is what THIS position has actually earned. They are allowed to disagree, and
              until task_075 nothing on the screen said which was which — the tooltip did, but a
              tooltip has to be aimed at, while the mismatch is visible at a glance. */}
          <div
            className="text-right"
            title={
              earned?.lowerBound
                ? `Earned so far, after the ${protocolFeeBps / 100}% protocol fee. Before it: ${feesBreakdown} unclaimed, plus everything already collected. At least — recenter and reinvest realise fees without recording the amount, so part of what this position earned is missing from the total (task_047).`
                : `Earned so far, after the ${protocolFeeBps / 100}% protocol fee. Before it: ${feesBreakdown} unclaimed, plus everything already collected.`
            }
          >
            <div className="text-[10.5px] text-tx3">Earned · fact</div>
            <div className="num mt-1 text-[13px] font-semibold leading-none text-accent">
              {earned?.lowerBound ? "≥ " : ""}
              {fmtUsd(earnedUsd)}
            </div>
            {/* Without an entry deposit there is no percent — and repeating the dollars here, as this
                line used to, printed the same number twice under itself. */}
            <div className="num mt-0.5 text-[10.5px] leading-none text-tx3">
              {earned?.pct !== undefined ? `${earned.pct.toFixed(2)}% a year` : "collected and uncollected"}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onCollect && (
              <button className="btn-soft" disabled={busy || noFees} onClick={onCollect}>
                Collect fees
              </button>
            )}
            {onMove && (
              <button className="btn-soft" disabled={busy} onClick={onMove} title="Move this position into another of the manager's pools, in one transaction">
                Move
              </button>
            )}
            {onRecenter && (
              <button className="btn" disabled={busy} onClick={onRecenter}>
                Recenter
              </button>
            )}
            {onToggleDetails && (
              <button
                type="button"
                aria-expanded={advanced}
                aria-controls={detailsId}
                aria-label={`${advanced ? "Hide" : "Show"} details for ${pairLabel}`}
                title={advanced ? "Hide details" : "Show details"}
                onClick={toggleDetails}
                className="inline-flex h-8 w-8 flex-none items-center justify-center rounded-[8px] border border-line2 text-tx3 transition hover:bg-s2 hover:text-tx group-hover/pos:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <ChevronRight
                  size={16}
                  aria-hidden
                  className={`transition-transform motion-reduce:transition-none ${advanced ? "-rotate-90" : "rotate-90"}`}
                />
              </button>
            )}
          </div>
        </div>
      </div>

      <div id={detailsId}>
      {!advanced ? null : (
      <>
      {/* What the figure above is made of. It sits directly under it on purpose: the two halves used
          to live in separate fields further down, named differently, and nothing said they added up. */}
      <EarnedBreakdown
        unclaimedUsd={rows?.unclaimed ?? feesUsd}
        unclaimedText={feesBreakdown}
        collectedUsd={rows?.collected ?? 0}
        collectedText={
          history.data
            ? `${fmtAmount(history.data.lifetimeFees0, t0.decimals, 4)} ${t0.symbol} + ${fmtAmount(history.data.lifetimeFees1, t1.decimals, 4)} ${t1.symbol}`
            : undefined
        }
        collectedKnown={history.data !== undefined}
        silentOps={earned?.silentOps ?? 0}
        protocolFeeUsd={rows?.protocolFee ?? 0}
        protocolFeeBps={protocolFeeBps}
      />

      {/* body: composition + range */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded-[12px] border border-line bg-bg px-4 py-3.5">
          <div className="mb-2.5 flex items-center gap-1.5 text-[11px] text-tx3">
            Composition
            <InfoHint label="Composition" text={POSITION_HINTS.composition} />
          </div>
          {[
            { amt: p.amount0, m: t0, addr: p.key.currency0, color: SERIES.primary },
            { amt: p.amount1, m: t1, addr: p.key.currency1, color: SERIES.secondary },
          ].map((r, i) => (
            <div key={i} className="mb-1.5 flex items-center justify-between last:mb-0">
              {/* The swatch is what lets the split bar below go unlabelled-by-colour: the token→hue
                  mapping is learned once, here, next to the amounts. */}
              <span className="num inline-flex items-center gap-2 text-[13.5px]">
                <Swatch color={r.color} />
                {fmtAmount(r.amt, r.m.decimals, 4)} {r.m.symbol}
              </span>
              {(() => {
                const v = usd(r.amt, r.addr, r.m.decimals);
                return (
                  <span className="num text-[12px] text-tx3" title={v === undefined ? "No USD price for this token" : undefined}>
                    {v === undefined ? "—" : fmtUsd(v)}
                  </span>
                );
              })()}
            </div>
          ))}
          {/* Raw scalars, not a prebuilt model — see the header comment in SplitBar. */}
          <SplitBar usd0={usd0} usd1={usd1} sym0={t0.symbol} sym1={t1.symbol} />
        </div>
        <PriceRangeBar tickLower={p.tickLower} tickUpper={p.tickUpper} curTick={curTick} priceAt={priceAt} pair={`${t0.symbol}/${t1.symbol}`} />
      </div>

      <div className="mt-3">
        <PoolFeesPanel chainId={chainId} poolId={poolId} state={feesState} />
      </div>

      {/* details: lifetime + fee breakdown + technical fields */}
      <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-line pt-4 text-[11.5px] sm:grid-cols-3">
        <Field
          label="Open for"
          hint={POSITION_HINTS.openFor}
          value={
            openedSec > 0 ? (
              <span className="num cursor-help" title={`Opened ${fmtDateTime(openedSec)}`}>
                {nowSec > 0 ? fmtAge(openedSec, nowSec) : "…"}
              </span>
            ) : (
              <span className="text-tx3">—</span>
            )
          }
        />
        <Field
          label="Position salt"
          hint={POSITION_HINTS.positionSalt}
          hintAlign="start-sm-end"
          value={<span className="num inline-flex items-center gap-1">{shortAddr(p.salt, 8, 6)}<CopyButton value={p.salt} /></span>}
        />
        <Field label="Pool ID" hint={POSITION_HINTS.poolId} hintAlign="end-sm-start" value={<span className="num inline-flex items-center gap-1">{shortAddr(poolId, 8, 6)}<CopyButton value={poolId} /></span>} />
        <Field label="Liquidity" hint={POSITION_HINTS.liquidity} value={<span className="num">{p.liquidity.toString()}</span>} />
        <Field
          label="Pool share"
          hint={POSITION_HINTS.poolShare}
          hintAlign="end-sm-start"
          // `inRange(p)` rather than the `ok` above, deliberately: handing the React Compiler an
          // already-bound value derived from `p` into an opaque call makes it assume `p` may be
          // mutated, and it then refuses to preserve the manual deps of the `il` useMemo — the whole
          // component drops out of compilation. Recomputing the comparison costs nothing.
          value={<span className="num">{fmtPoolSharePct(poolSharePct(p.liquidity, poolLiquidity, inRange(p)))}</span>}
        />
        <Field label="Tick range" hint={POSITION_HINTS.tickRange} hintAlign="end" value={<span className="num">{p.tickLower} … {p.tickUpper}</span>} />
        <Field label="sqrtPriceX96" hint={POSITION_HINTS.sqrtPriceX96} value={<span className="num">{shortAddr(p.sqrtPriceX96.toString(), 8, 4)}</span>} />
        <Field
          label="Range width"
          hint={POSITION_HINTS.rangeWidth}
          hintAlign="end-sm-start"
          value={
            downPct !== undefined && upPct !== undefined ? (
              <span className="num">
                −{downPct.toFixed(1)}% / +{upPct.toFixed(1)}%
              </span>
            ) : (
              <span className="text-tx3">—</span>
            )
          }
        />
        <Field
          label="Capital efficiency"
          hint={POSITION_HINTS.capitalEfficiency}
          hintAlign="start-sm-end"
          value={<span className="num">{capEff !== undefined ? `~${capEff.toFixed(0)}×` : "—"}</span>}
        />
        <Field
          label="Value split"
          hint={POSITION_HINTS.valueSplit}
          hintAlign="end-sm-start"
          value={
            <span className="num">
              {pct0 !== undefined ? `${pct0.toFixed(0)}% ${t0.symbol} / ${(100 - pct0).toFixed(0)}% ${t1.symbol}` : "—"}
            </span>
          }
        />
      </div>

      {/* On-demand history + impermanent loss — fetched only when the user asks (spares RPC). */}
      <div className="mt-4 border-t border-line pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-tx2">
            History &amp; impermanent loss
            <InfoHint label="History &amp; impermanent loss" text={POSITION_HINTS.history} />
          </span>
          {!history.loaded && (
            <button className="btn-soft px-2.5 py-1 text-[11px]" disabled={history.loading} onClick={history.load}>
              {history.loading ? (
                <span className="inline-flex items-center gap-1.5">
                  <Spinner size={11} /> Loading…
                </span>
              ) : (
                "Load history"
              )}
            </button>
          )}
          {history.loaded && il !== undefined && (
            <span
              className={`num text-[12px] font-semibold ${il < 0 ? "text-warn" : "text-accent"}`}
              title={
                ilInfo.source === "ledger" && ilInfo.since
                  ? `Since the range was last set (${fmtDate(ilInfo.since)}): position value vs holding what went into it, at current prices (excludes fees)`
                  : "Position value vs holding the deposited tokens, at current prices (excludes fees)"
              }
            >
              ≈ IL {il >= 0 ? "+" : ""}
              {(il * 100).toFixed(2)}%
            </span>
          )}
        </div>

        {history.error && <div className="mt-2 text-[11px] text-danger">Couldn&apos;t load history — {history.error.message}</div>}

        {/* Where the numbers came from. The three paths do not promise the same thing: the index has the
            whole history, the oracle's own indexer has what it recorded, and a browser scan has what it
            could reach before the RPC cut it off. Saying which one answered is the difference between a
            figure and a figure you can weigh. */}
        {history.loaded && history.data && history.source && (
          <div className="mt-2 text-[11px] text-tx3">{historySourceLabel(history.source, history.indexedToBlock)}</div>
        )}

        {history.loaded && history.data && ilDetail && (
          <DivergingBars
            title="Fees vs impermanent loss"
            hint={POSITION_HINTS.feesVsIl}
            feesUsd={earnedUsd}
            ilUsd={ilInfo.lifetimeUsd ?? ilDetail.deltaUsd}
            // A capped scan means `lifetimeFees` is missing whatever fell outside the window, which
            // understates the fee side and can flip the net to "behind" on a position that is not.
            // The event list says the same thing below, but a list is descriptive where this chart
            // makes a quantitative claim, so the caveat has to travel with the claim.
            note={
              history.data.truncated
                ? "fee side incomplete (scan window capped) · excludes gas · loss side is approximate and excludes fees"
                : "excludes gas · loss side is approximate and excludes fees"
            }
            {...(earned?.silentOps
              ? {
                  unattributed:
                    "Sides not comparable: fees this position put back into itself are missing from the fee bar and counted as a gain on the other.",
                }
              : {})}
          />
        )}

        {history.loaded && history.data && (
          <div className="mt-2.5 space-y-1.5">
            <CumulativeFeesPanel
              events={history.data.events}
              dec0={t0.decimals}
              dec1={t1.decimals}
              price0={price?.(p.key.currency0)}
              price1={price?.(p.key.currency1)}
              now={nowSec}
              unclaimedUsd={feesUsd}
            />
            {history.data.events.length === 0 ? (
              <div className="text-[11.5px] text-tx3">No on-chain events recorded for this position yet.</div>
            ) : (
              <ul className="space-y-1">
                {history.data.events.map((e, i) => (
                  <li key={i} className="flex items-baseline gap-2 text-[11.5px]">
                    <span className="num w-[128px] shrink-0 text-tx3">{e.time ? fmtDateTime(e.time) : "—"}</span>
                    <span className="text-tx2">{historyLabel(e, t0, t1)}</span>
                  </li>
                ))}
              </ul>
            )}
            {history.data.truncated && (
              <div className="text-[11px] text-tx3">Some earlier history may be omitted (scan window capped).</div>
            )}
            {ilInfo.source === "ledger" && ilInfo.closed.length > 0 && (
              <div className="mt-1 space-y-1 border-t border-line pt-2" data-testid="il-segments">
                <div className="text-[11px] font-semibold text-tx2">Impermanent loss by range</div>
                <ul className="space-y-0.5">
                  {ilInfo.closed.map((c, i) => (
                    <li key={i} className="flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
                      <span className="num text-tx3">
                        {c.from ? fmtDate(c.from) : "—"} – {c.to ? fmtDate(c.to) : "—"}
                      </span>
                      <span className={`num ${c.ilUsd !== undefined && c.ilUsd < 0 ? "text-warn" : "text-tx2"}`}>
                        {c.ilUsd !== undefined ? `${c.ilUsd >= 0 ? "+" : "−"}${fmtUsd(Math.abs(c.ilUsd))}` : "—"}
                      </span>
                      {(c.toIdle0 ?? 0n) > 0n || (c.toIdle1 ?? 0n) > 0n ? (
                        <span className="text-tx3">
                          · back to idle{" "}
                          {[
                            (c.toIdle0 ?? 0n) > 0n ? `${fmtAmount(c.toIdle0!, dec0, 4)} ${t0.symbol}` : undefined,
                            (c.toIdle1 ?? 0n) > 0n ? `${fmtAmount(c.toIdle1!, dec1, 4)} ${t1.symbol}` : undefined,
                          ]
                            .filter(Boolean)
                            .join(" + ")}
                        </span>
                      ) : null}
                    </li>
                  ))}
                  {ilDetail && (
                    <li className="flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
                      <span className="num text-tx3">{ilInfo.since ? fmtDate(ilInfo.since) : "—"} – now</span>
                      <span className={`num ${ilDetail.deltaUsd < 0 ? "text-warn" : "text-tx2"}`}>
                        {ilDetail.deltaUsd >= 0 ? "+" : "−"}
                        {fmtUsd(Math.abs(ilDetail.deltaUsd))}
                      </span>
                    </li>
                  )}
                </ul>
                {ilInfo.lifetimeUsd !== undefined && (
                  <div className="text-[11px] text-tx3">
                    Over the position&apos;s life: {ilInfo.lifetimeUsd >= 0 ? "+" : "−"}
                    {fmtUsd(Math.abs(ilInfo.lifetimeUsd))}
                  </div>
                )}
              </div>
            )}
            {il === undefined && (
              <div className="text-[11px] text-tx3">
                {ilInfo.source === "none" && history.data.events.some((e) => e.kind === "recenter" || e.kind === "move" || e.kind === "reinvest")
                  ? "Impermanent loss is measured from the last range change, and that range's deposit is not available yet — part of the opening deposit may now sit in the manager's idle balance, so it is not compared against."
                  : "Impermanent loss needs the entry deposit + live prices — unavailable for this position."}
              </div>
            )}
          </div>
        )}
      </div>
      {onToggleDetails && (
        <button type="button" className="btn-ghost mt-3 px-2.5 py-1 text-[11.5px] text-tx2" onClick={toggleDetails}>
          Hide details
        </button>
      )}
      </>
      )}
      </div>
    </div>
  );
}

type Meta = { symbol: string; decimals: number };
function historyLabel(
  e: { kind: string; fees0?: bigint; fees1?: bigint; tickLower?: number; tickUpper?: number; direction?: "in" | "out"; counterpartSalt?: string },
  t0: Meta,
  t1: Meta,
): string {
  switch (e.kind) {
    case "open":
      return "Opened";
    case "fees":
      return `Collected fees · ${fmtAmount(e.fees0 ?? 0n, t0.decimals, 4)} ${t0.symbol} + ${fmtAmount(e.fees1 ?? 0n, t1.decimals, 4)} ${t1.symbol}`;
    case "reinvest":
      return "Reinvested fees";
    case "recenter":
      return `Recentered → ticks ${e.tickLower} … ${e.tickUpper}`;
    case "move": {
      const other = e.counterpartSalt ? ` ${e.counterpartSalt.slice(0, 10)}…` : "";
      return e.direction === "out" ? `Moved out to position${other}` : `Moved in from position${other}`;
    }
    default:
      return e.kind;
  }
}

// `hint` adds the "?" toggletip after the label. `hintAlign="end"` is for the right-hand grid
// column, where a left-anchored popup would hang off the card.
function Field({
  label,
  value,
  hint,
  hintAlign,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  hintAlign?: HintAlign;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 text-tx3">
        {label}
        {hint && <InfoHint label={label} text={hint} align={hintAlign} />}
      </div>
      <div className="mt-0.5 text-tx">{value}</div>
    </div>
  );
}

