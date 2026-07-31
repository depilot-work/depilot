"use client";

import { BackLink } from "@/components/BackLink";
import Link from "next/link";
import { use, useMemo, useState } from "react";
import type { Address } from "viem";
import { useManagerView } from "@/hooks/useManagerView";
import { useFeeActions } from "@/hooks/useFeeActions";
import { useVolatileFeeActions } from "@/hooks/useVolatileFeeActions";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useManagerNft } from "@/hooks/useManagerNft";
import { useMode } from "@/mode/ModeProvider";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { PositionCard } from "@/components/manager/PositionCard";
import { poolIdOf } from "@/lib/planner/allocate";
import { ClaimFeesModal } from "@/components/manager/ClaimFeesModal";
import { RecenterModal } from "@/components/manager/RecenterModal";
import { DescriptorNotice } from "@/components/manager/DescriptorNotice";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { AvailablePools } from "@/components/manager/AvailablePools";
import { CopyButton } from "@/components/CopyButton";
import { ChainIcon } from "@/components/ChainIcon";
import { useAvgApr } from "@/hooks/useAvgApr";
import { deploymentAddresses, isChainDeployed } from "@/lib/contracts";
import { chainShort } from "@config/chainMeta";
import { fmtUsd, inRange, shortAddr } from "@/lib/format";
import { planReinvestLeg } from "@/lib/planner/allocate";
import { friendlyError } from "@/lib/errors";
import { Notice } from "@/components/ui/Notice";
import type { PositionView } from "@/lib/types";

export default function ManagerPage(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = use(props.params);
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const { mode } = useMode();
  const advanced = mode === "advanced";
  const toast = useToast();

  const { info, positions, idle, isOwner, idleUsd, tvl, get, priceGet, product, refetch } = useManagerView(manager, chainId);
  const isVol = product === "volatile";
  const nft = useManagerNft(manager, chainId);
  const stableFees = useFeeActions(manager, chainId);
  const volFees = useVolatileFeeActions(manager, chainId);
  const fees = isVol ? volFees : stableFees; // shared surface: isPending/isConfirming/isConfirmed/error
  const [claimTarget, setClaimTarget] = useState<PositionView | null>(null);
  const [recenterTarget, setRecenterTarget] = useState<PositionView | null>(null);
  // Position-value-weighted mean fee APR for the hero tile (undefined off Unichain — subgraph-only).
  const avgApr = useAvgApr(positions, chainId, get, priceGet);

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
    toast(!isVol && stableFees.pendingFn === "reinvest" ? "Reinvested" : "Fees collected");
    setClaimTarget(null);
    refetch();
  });

  function confirmClaim(mode: "collect" | "reinvest", slippageBps: number) {
    if (!claimTarget) return;
    // Volatile has no reinvest — always collect. Stable can reinvest.
    if (!isVol && mode === "reinvest") {
      stableFees.reinvest(planReinvestLeg(claimTarget, info?.protocolFeeBps ?? 0, slippageBps));
    } else if (isVol) {
      volFees.claimFees(claimTarget.salt);
    } else {
      stableFees.claimFees(claimTarget.salt);
    }
  }

  if (!isChainDeployed(chainId)) {
    return (
      <div className="space-y-5">
        <BackLink />
        <Notice tone="warn" title="StableLP isn't on this network">Switch to a supported chain.</Notice>
      </div>
    );
  }

  const inRangeCount = positions?.filter((p) => inRange(p)).length ?? 0;
  const busy = fees.isPending || fees.isConfirming;

  return (
    <div className="space-y-6">
      <BackLink />
      <ManagerNav base={base} />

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
                <span className="font-display text-[15px] font-semibold">{nft.name ?? "Manager"}</span>
                <span className="pill inline-flex items-center gap-1.5">
                  <ChainIcon id={chainId} size={14} />
                  {chainShort(chainId)}
                </span>
                {product && <span className="pill">{isVol ? "Volatile" : "Stable"}</span>}
              </div>
              <div className="num flex items-center gap-2 text-[13px] text-tx2">
                {advanced ? manager : shortAddr(manager, 6, 4)}
                <CopyButton value={manager} />
              </div>
              {info && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[12px] text-tx3">
                  <span>Owner</span>
                  <span className="num text-tx2">{advanced ? info.owner : shortAddr(info.owner, 6, 4)}</span>
                  <CopyButton value={info.owner} />
                </div>
              )}
            </div>

            <div>
              <div className="text-[12.5px] text-tx3">Total value managed</div>
              <div className="num font-display text-[42px] font-semibold tabular-nums leading-none tracking-[-.025em]">{fmtUsd(tvl)}</div>
            </div>

            <div className="grid max-w-[460px] grid-cols-2 gap-2.5 sm:grid-cols-4">
              <HeroStat label="Pools" value={String(info?.pools.length ?? 0)} />
              <HeroStat label="In range" value={`${inRangeCount}/${positions?.length ?? 0}`} />
              <HeroStat label="Avg APR" value={avgApr !== undefined ? `${avgApr.toFixed(2)}%` : "—"} accent />
              <HeroStat label="Positions" value={String(positions?.length ?? 0)} />
            </div>
          </div>
        </div>
      </div>

      {(!nft.hasDescriptor || descriptorStale) && (
        <DescriptorNotice
          manager={manager}
          chainId={chainId}
          isOwner={isOwner}
          current={nft.descriptor}
          onConnected={() => nft.refetch()}
        />
      )}

      <IdleSummary
        stables={idle.tokens}
        idleBalances={idle.balances}
        chainId={chainId}
        get={get}
        price={priceGet}
        withdrawBase={base}
      />

      <AvailablePools pools={info?.pools ?? []} chainId={chainId} get={get} />

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-[17px] font-semibold">
            Open positions {positions ? <span className="text-tx3">· {positions.length}</span> : null}
          </h2>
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
                advanced={advanced}
                busy={busy}
                onCollect={() => setClaimTarget(p)}
                onRecenter={isVol ? () => setRecenterTarget(p) : undefined}
              />
            ))}
          </div>
        ) : (
          <Notice>No open positions yet. Use Allocate to deploy idle stablecoins into pools.</Notice>
        )}
        {fees.error && <div className="mt-2 text-[12px] text-danger">{friendlyError(fees.error)}</div>}
      </section>

      <ClaimFeesModal
        open={!!claimTarget}
        onClose={() => setClaimTarget(null)}
        position={claimTarget}
        get={get}
        price={priceGet}
        protocolFeeBps={info?.protocolFeeBps ?? 0}
        advanced={advanced}
        busy={busy}
        onConfirm={confirmClaim}
        canReinvest={!isVol}
      />

      <RecenterModal
        open={!!recenterTarget}
        onClose={() => setRecenterTarget(null)}
        position={recenterTarget}
        manager={manager}
        chainId={chainId}
        get={get}
        price={priceGet}
        onRecentered={refetch}
      />
    </div>
  );
}

function HeroStat({ label, value, accent, mono }: { label: string; value: string; accent?: boolean; mono?: boolean }) {
  return (
    <div className="rounded-[13px] border border-line bg-white/[.025] px-4 py-3.5">
      <div className="text-[11.5px] text-tx3">{label}</div>
      <div className={`mt-1.5 font-display text-[19px] font-semibold ${mono ? "num" : ""} ${accent ? "text-accent" : ""}`}>
        {value}
      </div>
    </div>
  );
}
