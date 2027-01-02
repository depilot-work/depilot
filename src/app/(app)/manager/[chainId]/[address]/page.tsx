"use client";

import { BackLink } from "@/components/BackLink";
import { use, useMemo, useState } from "react";
import type { Address } from "viem";
import { useManagerView } from "@/hooks/useManagerView";
import { useFeeActions } from "@/hooks/useFeeActions";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useManagerNft } from "@/hooks/useManagerNft";
import { useMode } from "@/mode/ModeProvider";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { PositionCard } from "@/components/manager/PositionCard";
import { allExpanded, flipsForAll, isExpanded, useDetailFlips } from "@/components/manager/cardDetails";
import { poolIdOf } from "@/lib/planner/allocate";
import { ClaimFeesModal } from "@/components/manager/ClaimFeesModal";
import { RecenterModal } from "@/components/manager/RecenterModal";
import { WatchAdviceCard } from "@/components/manager/WatchAdviceCard";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DescriptorNotice } from "@/components/manager/DescriptorNotice";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { AvailablePools } from "@/components/manager/AvailablePools";
import { CopyButton } from "@/components/CopyButton";
import { ChainIcon } from "@/components/ChainIcon";
import { useAvgApr } from "@/hooks/useAvgApr";
import { useRealisedYield } from "@/hooks/useRealisedYield";
import { useHistorySource } from "@/hooks/useHistorySource";
import { historySourceLabel, historySourceShort } from "@/lib/data/historySource";
import { earnedNetUsd } from "@/lib/data/realisedYield";
import { deploymentAddresses } from "@/lib/contracts";
import { chainShort } from "@config/chainMeta";
import { fmtDate, fmtUsd, inRange, shortAddr } from "@/lib/format";
import { InfoHint } from "@/components/ui/InfoHint";
import { POSITION_HINTS } from "@/components/manager/positionHints";
import { planReinvestLeg } from "@/lib/planner/allocate";
import { TxFeedback, hasTxFeedback } from "@/components/ui/TxFeedback";
import { Notice } from "@/components/ui/Notice";
import type { PositionView } from "@/lib/types";
import { poolLiquidityFor } from "@/lib/managerView";
import { MoveModal } from "@/components/manager/MoveModal";
import { useMoveSupport } from "@/hooks/useMove";
import { useManagerBindings } from "@/hooks/useManagerBindings";
import { useManagerRole } from "@/hooks/useManagerRole";
import { useManagerLedger } from "@/hooks/useManagerLedger";
import { vsHold } from "@/lib/data/vsHold";
import { managerIlUsd, managerResult } from "@/lib/data/managerResult";
import { ManagerResult } from "@/components/manager/ManagerResult";

export default function ManagerPage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const toast = useToast();

  // Cards flipped against the global mode by a click on their top row (task_185). Scoped to the mode
  // and the manager: switching either drops every flip.
  // task_231: positions bound to a Think Tank strategy, by salt — this browser's and, since task_234, the shared ones.
  const boundBySalt = new Map(useManagerBindings(chainId, manager).map((b) => [b.salt, { slug: b.strategy, title: b.title }]));
  const { flipped, toggle: toggleCard, setAll: setFlips } = useDetailFlips(`${mode}:${chainId}:${manager.toLowerCase()}`);

  const { info, positions, idle, isOwner, tvl, unpriced, pricesLoading, get, priceGet, product, refetch } = useManagerView(manager, chainId, { poll: true });
  const isVol = product === "volatile";
  // task_248: what the connected wallet may do here. `isOwner` above stays as it was — the recenter and
  // move popups read it to decide whether the oracle bounds apply (an operator's call), not to gate.
  const role = useManagerRole(chainId, manager);
  const nft = useManagerNft(manager, chainId);
  const fees = useFeeActions(manager, chainId, product);
  const [claimTarget, setClaimTarget] = useState<PositionView | null>(null);
  const [recenterTarget, setRecenterTarget] = useState<PositionView | null>(null);
  // task_232: a Watcher message links here with ?recenter=<salt> — that position's recenter opens on
  // arrival, built against the price of this moment. Derived, not set in an effect; closing it drops the
  // parameter so a reload does not open it again.
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const intentSalt = search.get("recenter")?.toLowerCase();
  const intentTarget = role.canOperate && isVolatileIntent(product, intentSalt) ? (positions?.find((p) => p.salt.toLowerCase() === intentSalt) ?? null) : null;
  const recenterOpen = recenterTarget ?? intentTarget;
  const closeRecenter = () => {
    setRecenterTarget(null);
    if (intentSalt) {
      const rest = new URLSearchParams(search.toString());
      rest.delete("recenter");
      const q = rest.toString();
      router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
    }
  };
  const [moveTarget, setMoveTarget] = useState<PositionView | null>(null);
  // Whether this manager's own code carries moveLiquidity, and the bridge overload (v2.2). Read off the
  // implementation's code, not inferred from the deployment list: clones keep the implementation they
  // were made from, and that list moves on every release.
  const moveSupport = useMoveSupport(manager, chainId, isVol);
  // task_337: a move bridges idle of a currency its destination does not trade together with the freed side.
  const moveIdle = useMemo(
    () => info?.managedStables.map((currency, i) => ({ currency, amount: info.idleBalances[i] ?? 0n })),
    [info],
  );
  const supportsMove = moveSupport?.move;
  // Position-value-weighted mean fee APR for the hero tile: the gateway's 24h figure per pool, the
  // Graph's only in reserve (task_189). Undefined only where no source knows the pools (testnets).
  // This is the PLAN half of the hero: what the pools pay, not what this manager got.
  const avgApr = useAvgApr(positions, chainId, get, priceGet);
  // …and the FACT half: fees this manager actually earned, in dollars and in percent a year.
  const earned = useRealisedYield(chainId, manager, positions, get, priceGet, info);
  const dataSource = useHistorySource(chainId, manager);
  // Округление то же, что на карточке позиции: у менеджера с одной позицией эти два числа
  // стоят на одном экране и обязаны совпасть.
  const earnedNet = earnedNetUsd(earned.data);
  // Everything the manager holds against simply holding what was put in (task_289) — the honest
  // answer to "did I lose money?", where a position's IL alone can mislead after a recenter.
  const ledger = useManagerLedger(chainId, manager);
  // A ledger behind this tab's last transaction (task_326) has the deposits from before it, against
  // balances from after: no comparison until it catches up.
  const hold =
    !ledger.behind && ledger.data && ledger.data.status !== "unavailable" && ledger.data.status !== "scanning" && info
      ? vsHold({
          flows: ledger.data.flows,
          positions,
          idleTokens: idle.tokens,
          idleBalances: idle.balances,
          protocolFeeBps: info.protocolFeeBps,
          get,
          price: priceGet,
        })
      : undefined;
  // task_300: the result against what was put in, and what it is made of.
  const ilUsd =
    ledger.data && info && positions ? managerIlUsd({ ledger: ledger.data, positions, pools: info.pools, get, price: priceGet }) : undefined;
  const result = managerResult({
    ledger: ledger.data,
    loading: ledger.isPending || ledger.behind || !info || !positions || earned.isPending || pricesLoading,
    hold,
    todayUnpriced: unpriced,
    feesUsd: earnedNet,
    feesLowerBound: !!earned.data?.lowerBound,
    ilUsd,
    symbol: (c) => get(c as Address).symbol,
  });

  // Active liquidity per configured pool, keyed by poolId — it rides along on the same lens read that
  // produced `info.pools`, so a position card can show its share of the pool without another request.
  const poolLiquidity = useMemo(() => {
    const m = new Map<string, bigint>();
    info?.pools.forEach((pool) => {
      if (pool.liquidity !== undefined) m.set(poolIdOf(pool.key).toLowerCase(), pool.liquidity);
    });
    return m;
  }, [info?.pools]);

  // Descriptor health: missing, or pointing at an older descriptor than the app's current one.
  const appDescriptor = deploymentAddresses(chainId).descriptor;
  const descriptorStale =
    nft.hasDescriptor && !!appDescriptor && nft.descriptor?.toLowerCase() !== appDescriptor.toLowerCase();

  useOnConfirmed(fees.isConfirmed, () => {
    toast(fees.pendingFn === "reinvest" ? "Reinvested" : "Fees collected");
    setClaimTarget(null);
    refetch();
  });

  function confirmClaim(mode: "collect" | "reinvest", floorBps: number) {
    if (!claimTarget) return;
    // Volatile has no reinvest — always collect. Stable can reinvest.
    if (!isVol && mode === "reinvest") {
      fees.reinvest(planReinvestLeg(claimTarget, info?.protocolFeeBps ?? 0, floorBps));
    } else {
      fees.claimFees(claimTarget.salt);
    }
  }

  const inRangeCount = positions?.filter((p) => inRange(p)).length ?? 0;
  const salts = positions?.map((p) => p.salt) ?? [];
  const everyExpanded = allExpanded(salts, flipped, advanced);
  const busy = fees.isPending || fees.isConfirming;
  const feesWhat = fees.pendingFn === "reinvest" ? "the reinvest" : "collecting fees";

  // A new target is a new attempt: the last one's error or revert belongs to another position (or
  // an earlier try), and it used to greet the reopened popup as if it were this one's (audit U3).
  // Never while a write is in flight — the cards are disabled then anyway, and dropping the hash
  // would lose the only handle on that transaction.
  function openClaim(p: PositionView) {
    if (!busy) fees.reset();
    setClaimTarget(p);
  }

  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} chainId={chainId} manager={manager} />

      {/* Hero */}
      <div className="relative overflow-hidden rounded-[20px] border border-line bg-gradient-to-b from-s1 to-[#0C0F14] px-7 py-6">
        <div className="pointer-events-none absolute -top-36 left-[6%] h-64 w-[520px] rounded-full bg-accent-soft blur-[8px]" />
        <div className="relative flex flex-wrap items-start gap-7">
          {nft.image && (
            // Large NFT artwork — the manager's on-chain SVG, given a prominent square.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={nft.image}
              alt={nft.name ?? "Manager NFT"}
              className="aspect-square w-full max-w-[280px] flex-none rounded-[18px] border border-line2 bg-bg sm:w-[260px]"
            />
          )}
          <div className="min-w-[260px] flex-1 space-y-5">
            <div>
              <div className="mb-2 flex items-center gap-2.5">
                <span className="font-display text-[15px] font-semibold" data-testid="manager-name">{nft.name ?? "Manager"}</span>
                <span className="pill inline-flex items-center gap-1.5">
                  <ChainIcon id={chainId} size={14} />
                  {chainShort(chainId)}
                </span>
                {product && <span className="pill">{isVol ? "Volatile" : "Stable"}</span>}
                {/* Which source the numbers on this page came from. It was only ever visible inside an
                    expanded position, after the user clicked Load — so the page's own provenance was
                    the one thing you had to dig for. This reads the request `useRealisedYield` already
                    makes; it costs nothing and is never the reason a request happens. */}
                {dataSource.source && (
                  <span className="pill" title={historySourceLabel(dataSource.source, dataSource.indexedToBlock)}>
                    Data · {historySourceShort(dataSource.source)}
                  </span>
                )}
              </div>
              <div className="num flex items-center gap-2 text-[13px] text-tx2">
                <span data-testid="manager-address">{advanced ? manager : shortAddr(manager, 6, 4)}</span>
                <CopyButton value={manager} />
              </div>
              {info && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-tx3">
                  <span>Owner</span>
                  <span className="num text-tx2" data-testid="manager-owner">{advanced ? info.owner : shortAddr(info.owner, 6, 4)}</span>
                  <CopyButton value={info.owner} />
                </div>
              )}
            </div>

            <div>
              <div className="text-[12.5px] text-tx3">Total value managed</div>
              <div className="num font-display text-[42px] font-semibold tabular-nums leading-none tracking-[-.025em]">
                {unpriced.length ? "≥ " : ""}
                {fmtUsd(tvl)}
              </div>
              {/* A sum that skips a leg must say so where the sum is read (task_078). "≥" alone
                  reads as rounding; the names say which money is missing and why. */}
              {unpriced.length > 0 && (
                <div className="mt-1 text-[12px] text-warn" data-testid="unpriced-note">
                  No USD price for {unpriced.map((a) => get(a).symbol).join(", ")} — not counted
                </div>
              )}
            </div>

            {/* Plan and fact, named and adjacent. Three different yield figures used to sit on this
                product — two pool APRs and the on-chain one drawn inside the NFT — and nothing on
                screen said which answered which question; the tooltip did, but a tooltip has to be
                aimed at. Left is what has been earned, right is what the pools pay. */}
            <div className={`grid gap-2.5 ${hold?.pct !== undefined ? "max-w-[690px] grid-cols-2 sm:grid-cols-3" : "max-w-[460px] grid-cols-2"}`}>
              <HeroStat
                label="Earned"
                value={`${earned.data?.lowerBound ? "≥ " : ""}${earnedNet !== undefined ? fmtUsd(earnedNet) : "—"}`}
                sub={
                  earned.data?.pct !== undefined
                    ? `${earned.data.pct.toFixed(2)}% a year${earned.data.sinceMs ? ` · since ${fmtDate(earned.data.sinceMs / 1000)}` : ""}`
                    : earned.data
                      ? "after protocol fee"
                      : undefined
                }
                accent
                hint={earned.data?.lowerBound ? POSITION_HINTS.earnedLowerBound : POSITION_HINTS.earned}
              />
              <HeroStat
                label="Pool APR · plan"
                value={avgApr ? `${avgApr.pct.toFixed(2)}%` : "—"}
                // Own line, not an inline suffix: this tile is half of a 460px grid, and
                // "9.25% · 24h" wraps mid-value there — an orphaned "·" under the number. One window on
                // every source since task_083, and no 14-day average beside it since task_189.
                sub={avgApr ? `over ${avgApr.windowDays === 1 ? "24h" : `${avgApr.windowDays}d`}` : undefined}
                hint={POSITION_HINTS.avgApr}
              />
              {hold && hold.pct !== undefined && (
                <HeroStat
                  label="vs holding"
                  value={`${hold.deltaUsd >= 0 ? "+" : "−"}${fmtUsd(Math.abs(hold.deltaUsd))}`}
                  sub={`${hold.pct >= 0 ? "+" : ""}${(hold.pct * 100).toFixed(2)}% · deposits worth ${fmtUsd(hold.hodlUsd)} today`}
                  hint={POSITION_HINTS.vsHold}
                />
              )}
            </div>

            <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11.5px] text-tx3">
              <span>
                Pools <span className="num text-tx2">{info?.pools.length ?? 0}</span>
              </span>
              <span>
                In range{" "}
                <span className="num text-tx2">
                  {inRangeCount}/{positions?.length ?? 0}
                </span>
              </span>
              <span>
                Positions <span className="num text-tx2">{positions?.length ?? 0}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      {role.isOwner && (!nft.hasDescriptor || descriptorStale) && (
        <DescriptorNotice
          manager={manager}
          chainId={chainId}
          isOwner={isOwner}
          current={nft.descriptor}
          onConnected={() => nft.refetch()}
        />
      )}

      <ManagerResult result={result} />

      <IdleSummary
        stables={idle.tokens}
        idleBalances={idle.balances}
        chainId={chainId}
        get={get}
        price={priceGet}
        withdrawBase={role.isOwner ? base : undefined}
      />

      <AvailablePools pools={info?.pools ?? []} chainId={chainId} get={get} positions={positions} />

      {isVol && <WatchAdviceCard chainId={chainId} manager={manager} positions={positions} canAct={role.canOperate} onRecenter={setRecenterTarget} />}

      <section data-testid="open-positions">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-[17px] font-semibold">
            Open positions {positions ? <span className="text-tx3">· {positions.length}</span> : null}
          </h2>
          {/* Only this list, not the global mode: the switch in the header keeps meaning what it says. */}
          {positions && positions.length > 1 && (
            <button
              type="button"
              className="text-[12px] font-semibold text-tx2 hover:text-tx"
              onClick={() => setFlips(flipsForAll(salts, advanced, !everyExpanded))}
            >
              {everyExpanded ? "Collapse all" : "Expand all"}
            </button>
          )}
        </div>
        {positions?.length ? (
          <div className="space-y-3">
            {positions.map((p) => (
              <PositionCard
                key={p.salt}
                p={p}
                chainId={chainId}
                manager={manager}
                get={get}
                price={priceGet}
                poolLiquidity={poolLiquidity.get(poolIdOf(p.key).toLowerCase())}
                protocolFeeBps={info?.protocolFeeBps ?? 0}
                advanced={isExpanded(p.salt, flipped, advanced)}
                onToggleDetails={toggleCard}
                busy={busy}
                onCollect={role.canOperate ? () => openClaim(p) : undefined}
                onRecenter={role.canOperate && isVol ? () => setRecenterTarget(p) : undefined}
                onMove={role.canOperate && isVol && supportsMove ? () => setMoveTarget(p) : undefined}
                strategy={boundBySalt.get(p.salt.toLowerCase())}
              />
            ))}
          </div>
        ) : (
          <Notice>No open positions yet.{role.canOperate ? " Use Allocate to deploy idle balances into pools." : ""}</Notice>
        )}
        {/* The popup shows its own outcome while it is open; this is for the one that lands after it
            was closed mid-flight — a revert then would otherwise have nowhere to be said. */}
        {!claimTarget && hasTxFeedback(fees) && (
          <div className="mt-2">
            <TxFeedback status={fees} what={feesWhat} chainId={chainId} />
          </div>
        )}
      </section>

      <ClaimFeesModal
        open={!!claimTarget}
        onClose={() => setClaimTarget(null)}
        position={claimTarget}
        get={get}
        price={priceGet}
        protocolFeeBps={info?.protocolFeeBps ?? 0}
        advanced={advanced}
        tx={fees}
        what={feesWhat}
        chainId={chainId}
        onConfirm={confirmClaim}
        canReinvest={!isVol}
      />

      <MoveModal
        open={!!moveTarget}
        onClose={() => setMoveTarget(null)}
        position={moveTarget}
        manager={manager}
        chainId={chainId}
        pools={info?.pools}
        bridge={!!moveSupport?.bridge}
        idle={moveIdle}
        get={get}
        isOwner={isOwner}
        onMoved={refetch}
      />

      <RecenterModal
        open={!!recenterOpen}
        onClose={closeRecenter}
        position={recenterOpen}
        manager={manager}
        chainId={chainId}
        get={get}
        price={priceGet}
        poolLiquidity={recenterOpen ? poolLiquidityFor(info?.pools, recenterOpen.key) : undefined}
        isOwner={isOwner}
        onRecentered={refetch}
      />
    </div>
  );
}

function HeroStat({
  label,
  value,
  sub,
  accent,
  mono,
  hint,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
  mono?: boolean;
  hint?: string;
}) {
  return (
    <div className="rounded-[13px] border border-line bg-white/[.025] px-4 py-3.5">
      <div className="flex items-center gap-1.5 text-[11.5px] text-tx3">
        {label}
        {hint && <InfoHint label={label} text={hint} />}
      </div>
      <div className={`mt-1.5 font-display text-[19px] font-semibold ${mono ? "num" : ""} ${accent ? "text-accent" : ""}`}>
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[10.5px] text-tx3">{sub}</div>}
    </div>
  );
}

/** Only a Volatile manager has a recenter; a salt is 32 bytes. */
function isVolatileIntent(product: string | undefined, salt: string | undefined): salt is string {
  return product === "volatile" && !!salt && /^0x[0-9a-f]{64}$/.test(salt);
}
