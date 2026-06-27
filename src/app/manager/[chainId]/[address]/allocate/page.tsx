"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Address, Hex } from "viem";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { useAllocate } from "@/hooks/useAllocate";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { Notice } from "@/components/ui/Notice";
import { poolIdOf, type AllocLeg } from "@/lib/planner/allocate";
import { buildAllocLeg } from "@/lib/planner/allocateRow";
import { fmtAmount, fmtUsd, shortAddr, stableToUsd } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { PoolConfig } from "@/lib/types";

type RowState = {
  leg: AllocLeg;
  deployUsd: number;
  swapUsd: number;
  topup: boolean;
  c0: Address;
  c1: Address;
  used0: bigint;
  used1: bigint;
};

export default function AllocatePage({ params }: { params: { chainId: string; address: string } }) {
  const router = useRouter();
  const chainId = Number(params.chainId);
  const manager = params.address as Address;
  const base = `/manager/${chainId}/${manager}`;
  const toast = useToast();

  const { data: info } = useManagerInfo(manager, chainId);
  const { data: positions } = usePortfolio(manager, chainId);
  const pools = info?.pools ?? [];
  const stables = info?.managedStables ?? [];
  const { get } = useTokenMetas(stables, chainId);
  const { allocate, allocateFrom, isPending, isConfirming, isConfirmed, error } = useAllocate(manager, chainId);

  const [rows, setRows] = useState<Record<string, RowState>>({});
  // "auto" = allocate from all idle (both pool sides). An address = single-source allocateFrom mode.
  const [source, setSource] = useState<Address | "auto">("auto");

  // Switching source changes leg sizing/eligible pools — clear any pending row amounts.
  useEffect(() => {
    setRows({});
  }, [source]);

  useEffect(() => {
    if (isConfirmed) {
      toast("Allocation submitted");
      router.push(base);
    }
  }, [isConfirmed]); // eslint-disable-line react-hooks/exhaustive-deps

  const idle = useMemo(() => {
    const m: Record<string, bigint> = {};
    stables.forEach((a, i) => (m[a.toLowerCase()] = info?.idleBalances[i] ?? 0n));
    return m;
  }, [stables, info]);
  const existing = useMemo(() => {
    const set = new Set<string>();
    positions?.forEach((p) => p.liquidity > 0n && set.add(p.salt.toLowerCase()));
    return set;
  }, [positions]);

  if (!isChainDeployed(chainId)) {
    return (
      <div className="space-y-5">
        <Back />
        <Notice tone="warn" title="StableLP isn't on this network">Switch to a supported chain.</Notice>
      </div>
    );
  }

  const active = Object.values(rows).filter((r) => r.deployUsd > 0);
  const legs = active.map((r) => r.leg);
  const opens = active.filter((r) => !r.topup).length;
  const topups = active.filter((r) => r.topup).length;
  const totalDeploy = active.reduce((s, r) => s + r.deployUsd, 0);
  const totalSwap = active.reduce((s, r) => s + r.swapUsd, 0);

  // Per-token guard: aggregate each token's consumption across all rows and compare to idle.
  // (Total-USD alone would miss "enough overall but short of token X" — which reverts on-chain.)
  const consumed: Record<string, bigint> = {};
  active.forEach((r) => {
    const a0 = r.c0.toLowerCase();
    const a1 = r.c1.toLowerCase();
    consumed[a0] = (consumed[a0] ?? 0n) + r.used0;
    consumed[a1] = (consumed[a1] ?? 0n) + r.used1;
  });
  // Auto mode: every pool token must fit its idle. Single-source mode: only the source is drawn from idle
  // (the other side comes from the in-pool swap), so guard the source token alone.
  const sourceUsed = source === "auto" ? 0n : consumed[source.toLowerCase()] ?? 0n;
  const over =
    source === "auto"
      ? stables.filter((a) => (consumed[a.toLowerCase()] ?? 0n) > (idle[a.toLowerCase()] ?? 0n))
      : sourceUsed > (idle[source.toLowerCase()] ?? 0n)
        ? [source]
        : [];

  const submittable = legs.length > 0 && over.length === 0 && !isPending && !isConfirming;

  function execute() {
    if (source === "auto") allocate(legs);
    else allocateFrom(source, sourceUsed, legs);
  }

  return (
    <div className="space-y-6">
      <Back />
      <ManagerNav base={base} />

      <div>
        <h1 className="font-display text-[20px] font-semibold">Allocate</h1>
        <p className="mt-1 text-[13px] text-tx2">
          {source === "auto"
            ? "Open or top up one position per pool from idle stablecoins. Selected pools deploy in a single transaction."
            : `Deploy only ${get(source).symbol} — it's swapped into each pool's other side, so no other stablecoin is spent.`}
        </p>
      </div>

      {/* Source selector: all idle (auto) vs a single managed stable (allocateFrom). */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-tx3">From</span>
        <button
          onClick={() => setSource("auto")}
          className={`rounded-[9px] border px-3 py-1.5 text-[12.5px] font-semibold transition ${
            source === "auto" ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-s2 text-tx2 hover:text-tx"
          }`}
        >
          All idle
        </button>
        {stables.map((a) => {
          const on = source !== "auto" && source.toLowerCase() === a.toLowerCase();
          return (
            <button
              key={a}
              onClick={() => setSource(a)}
              className={`rounded-[9px] border px-3 py-1.5 text-[12.5px] font-semibold transition ${
                on ? "border-accent-line bg-accent-soft text-accent" : "border-line2 bg-s2 text-tx2 hover:text-tx"
              }`}
            >
              {get(a).symbol}
            </button>
          );
        })}
      </div>

      <IdleSummary stables={stables} idleBalances={info?.idleBalances ?? []} chainId={chainId} get={get} over={over} />

      {pools.length === 0 ? (
        <Notice>No configured pools on this manager.</Notice>
      ) : (
        <div className="space-y-3">
          {pools.map((pc) => {
            const id = poolIdOf(pc.key);
            // In single-source mode, the source must be one side of the pool (else it can't be funded).
            const side: 0 | 1 | undefined | null =
              source === "auto"
                ? undefined
                : pc.key.currency0.toLowerCase() === source.toLowerCase()
                  ? 0
                  : pc.key.currency1.toLowerCase() === source.toLowerCase()
                    ? 1
                    : null;
            if (side === null) {
              return <DisabledPoolRow key={id} pc={pc} chainId={chainId} get={get} sourceSym={get(source as Address).symbol} />;
            }
            return (
              <AllocRow
                key={`${id}-${source}`}
                pc={pc}
                poolId={id}
                chainId={chainId}
                idle0={idle[pc.key.currency0.toLowerCase()] ?? 0n}
                idle1={idle[pc.key.currency1.toLowerCase()] ?? 0n}
                topup={existing.has(id.toLowerCase())}
                get={get}
                forceSwapFrom={side}
                maxUsd={
                  source === "auto" ? undefined : stableToUsd(idle[source.toLowerCase()] ?? 0n, get(source as Address).decimals)
                }
                onChange={(state) =>
                  setRows((r) => {
                    const next = { ...r };
                    if (state) next[id] = state;
                    else delete next[id];
                    return next;
                  })
                }
              />
            );
          })}
        </div>
      )}

      {over.length > 0 && (
        <Notice tone="warn">
          Planned amounts exceed idle for {over.map((a) => get(a).symbol).join(", ")}. Reduce the inputs or
          deposit more.
        </Notice>
      )}
      {error && <Notice tone="danger">{friendlyError(error)}</Notice>}

      {/* batch bar */}
      <div className="flex flex-wrap items-center gap-5 rounded-[14px] border border-line2 bg-gradient-to-b from-s2 to-s1 px-5 py-4">
        <div>
          <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Single transaction</div>
          <div className="font-display text-[16px] font-semibold">
            {opens} to open · {topups} to top up
          </div>
        </div>
        <div className="flex gap-6">
          <div>
            <div className="text-[11px] text-tx3">Deploying</div>
            <div className="num text-[15px] font-semibold">{fmtUsd(totalDeploy)}</div>
          </div>
          <div>
            <div className="text-[11px] text-tx3">Swaps</div>
            <div className="num text-[15px] font-semibold">{fmtUsd(totalSwap)}</div>
          </div>
        </div>
        <button className="btn-accent ml-auto" disabled={!submittable} onClick={execute}>
          {isPending ? "Confirm in wallet…" : isConfirming ? "Allocating…" : `Execute · ${legs.length} position${legs.length === 1 ? "" : "s"}`}
        </button>
      </div>
    </div>
  );
}

function AllocRow({
  pc,
  poolId,
  chainId,
  idle0,
  idle1,
  topup,
  get,
  onChange,
  forceSwapFrom,
  maxUsd: maxUsdOverride,
}: {
  pc: PoolConfig;
  poolId: Hex;
  chainId: number;
  idle0: bigint;
  idle1: bigint;
  topup: boolean;
  get: (a: Address) => { symbol: string; decimals: number };
  onChange: (s: RowState | null) => void;
  forceSwapFrom?: 0 | 1; // single-source mode: always swap from this side
  maxUsd?: number; // override (single-source: capped by the source's idle)
}) {
  const [amt, setAmt] = useState("");
  const slot0 = usePoolSlot0(poolId, chainId);
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);

  const usd = Number(amt) || 0;
  const built = useMemo(
    () =>
      buildAllocLeg({
        key: pc.key,
        tickLower: pc.tickLower,
        tickUpper: pc.tickUpper,
        sqrtPriceX96: slot0.sqrtPriceX96 ?? 0n,
        usd,
        dec0: t0.decimals,
        dec1: t1.decimals,
        sym0: t0.symbol,
        sym1: t1.symbol,
        idle0,
        idle1,
        forceSwapFrom,
      }),
    [usd, idle0, idle1, slot0.sqrtPriceX96, forceSwapFrom], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    onChange(
      built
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
  }, [built, usd, topup]); // eslint-disable-line react-hooks/exhaustive-deps

  const maxUsd = maxUsdOverride ?? stableToUsd(idle0, t0.decimals) + stableToUsd(idle1, t1.decimals);
  const included = usd > 0;

  return (
    <div className={`rounded-[14px] border bg-s1 p-4 transition ${included ? "border-accent-line" : "border-line"}`}>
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
          <div className={`mt-0.5 text-[11.5px] font-semibold ${topup ? "text-accent" : "text-tx3"}`}>
            {topup ? `Top up · #${shortAddr(poolId, 5, 4)}` : "Open new position"}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-[10px] border border-line2 bg-bg px-3 py-2">
            <span className="num text-[14px] text-tx3">$</span>
            <input
              className="num w-24 bg-transparent text-right text-[14px] outline-none placeholder:text-tx3"
              placeholder="0.00"
              value={amt}
              onChange={(e) => setAmt(e.target.value)}
            />
          </div>
          <button className="btn px-2.5 py-2 text-[11px]" onClick={() => setAmt(String(Math.floor(maxUsd * 100) / 100))}>
            MAX
          </button>
        </div>
      </div>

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
    </div>
  );
}

// Single-source mode: a pool that doesn't contain the chosen source token can't be funded from it.
function DisabledPoolRow({
  pc,
  chainId,
  get,
  sourceSym,
}: {
  pc: PoolConfig;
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

function Back() {
  return (
    <Link href="/" className="text-[12.5px] text-tx2 hover:text-tx">
      ← all managers
    </Link>
  );
}
