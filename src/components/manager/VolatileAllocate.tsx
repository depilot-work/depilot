"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { formatUnits, type Address } from "viem";
import { Notice } from "@/components/ui/Notice";
import { IdleSummary } from "@/components/manager/IdleSummary";
import { RangeSlider } from "@/components/manager/RangeSlider";
import { OptimizeChip } from "@/components/ai/OptimizeChip";
import { useMode } from "@/mode/ModeProvider";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { usePortfolio } from "@/hooks/usePortfolio";
import { usePricesUsd } from "@/hooks/usePricesUsd";
import { useVolatileAllocate } from "@/hooks/useVolatileAllocate";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { poolIdOf } from "@/lib/planner/allocate";
import { buildVolatileAllocRow, saltForRange, rangeMatchesPosition } from "@/lib/planner/volatileAllocate";
import { rangeAroundTick } from "@/lib/data/pools";
import { fmtAmount, fmtUsd } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { ManagerView, PoolConfig } from "@/lib/types";

// Volatile allocate — mirrors the Stable allocate UX: enter ONE USD figure, the planner splits it
// half/half by value at live prices and pre-swaps the short side in-pool when idle is single-sided
// (so you can deploy even holding just one token). The per-call price range (volatile-only) defaults to
// a band centered on the live tick and is tweakable under Advanced, alongside swap slippage. Idle summary
// + Optimize match Stable. Single leg per tx; the salt is deterministic per (pool, range) → same range
// tops up the existing position.
export function VolatileAllocate({
  manager,
  chainId,
  base,
  info,
  get,
}: {
  manager: Address;
  chainId: number;
  base: string;
  info: ManagerView | undefined;
  get: (a: Address) => { symbol: string; decimals: number };
}) {
  const router = useRouter();
  const pools = useMemo(() => info?.pools ?? [], [info]);
  const [poolIdx, setPoolIdx] = useState(0);
  const pool: PoolConfig | undefined = pools[poolIdx];
  const poolId = pool ? poolIdOf(pool.key) : undefined;
  const { sqrtPriceX96, tick } = usePoolSlot0(poolId, chainId);
  const sqrt = sqrtPriceX96 ?? 0n; // degrade gracefully (no hard block when StateView is absent)
  const { data: positions } = usePortfolio(manager, chainId);
  const { get: priceGet } = usePricesUsd(chainId);
  const { mode } = useMode();
  const advanced = mode === "advanced"; // the single global Lite/Advanced switch gates the range + slippage

  const idle = useMemo(() => {
    const m: Record<string, bigint> = {};
    (info?.managedStables ?? []).forEach((a, i) => (m[a.toLowerCase()] = info?.idleBalances[i] ?? 0n));
    return m;
  }, [info]);

  // Per-call range, seeded around the live tick (editable under Advanced). Reset when the pool changes.
  const seed = useMemo(
    () => (tick !== undefined && pool ? rangeAroundTick(pool.key.tickSpacing, tick) : undefined),
    [tick, pool],
  );
  const [lower, setLower] = useState<number | undefined>(undefined);
  const [upper, setUpper] = useState<number | undefined>(undefined);
  const effLower = lower ?? seed?.tickLower;
  const effUpper = upper ?? seed?.tickUpper;
  const rangeValid = effLower !== undefined && effUpper !== undefined && effLower < effUpper;

  const [usd, setUsd] = useState("");
  const [slippage, setSlippage] = useState("50");
  const usdNum = Number(usd) || 0;
  const slippageBps = Number(slippage) || 50;

  const t0 = pool ? get(pool.key.currency0) : undefined;
  const t1 = pool ? get(pool.key.currency1) : undefined;
  const price0 = pool ? priceGet(pool.key.currency0) : undefined;
  const price1 = pool ? priceGet(pool.key.currency1) : undefined;
  const idle0 = pool ? (idle[pool.key.currency0.toLowerCase()] ?? 0n) : 0n;
  const idle1 = pool ? (idle[pool.key.currency1.toLowerCase()] ?? 0n) : 0n;

  const { allocate, isPending, isConfirming, isConfirmed, hash, error } = useVolatileAllocate(manager, chainId);
  useOnConfirmed(isConfirmed, () => router.push(base));

  const row = useMemo(() => {
    if (!pool || !t0 || !t1 || !rangeValid || effLower === undefined || effUpper === undefined) return null;
    return buildVolatileAllocRow({
      key: pool.key,
      tickLower: effLower,
      tickUpper: effUpper,
      sqrtPriceX96: sqrt,
      usd: usdNum,
      dec0: t0.decimals,
      dec1: t1.decimals,
      sym0: t0.symbol,
      sym1: t1.symbol,
      price0,
      price1,
      idle0,
      idle1,
      slippageBps,
    });
  }, [pool, t0, t1, rangeValid, effLower, effUpper, sqrt, usdNum, price0, price1, idle0, idle1, slippageBps]);
  const leg = row?.leg;

  // Total idle value in this pool's two tokens — the deploy ceiling (a single side can fully fund a
  // position via the balancing swap), used for MAX and the Optimize auto-fill.
  const maxUsd = useMemo(() => {
    const v0 = price0 && t0 ? Number(formatUnits(idle0, t0.decimals)) * price0 : 0;
    const v1 = price1 && t1 ? Number(formatUnits(idle1, t1.decimals)) * price1 : 0;
    return v0 + v1;
  }, [idle0, idle1, price0, price1, t0, t1]);

  const over0 = !!row && row.used0 > idle0;
  const over1 = !!row && row.used1 > idle1;
  const over = [...(over0 && pool ? [pool.key.currency0] : []), ...(over1 && pool ? [pool.key.currency1] : [])] as Address[];
  const topup = useMemo(
    () => !!poolId && !!positions?.some((p) => p.liquidity > 0n && rangeMatchesPosition(p, poolId, effLower ?? 0, effUpper ?? 0)),
    [positions, poolId, effLower, effUpper],
  );

  const pricesReady = !!price0 && !!price1;
  const busy = isPending || isConfirming;
  const submittable = !!leg && usdNum > 0 && !over0 && !over1 && !busy;

  if (pools.length === 0) return <Notice>No configured pools on this manager.</Notice>;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-[20px] font-semibold">Allocate</h1>
          <p className="mt-1 text-[13px] text-tx2">
            Deploy idle into a pool. Enter one amount — it&apos;s split across the pair and, if you hold only
            one side, the other is swapped in-pool automatically. Same range tops up an existing position.
          </p>
        </div>
        <OptimizeChip
          context="allocate"
          className="shrink-0"
          ready={!!pool && maxUsd > 0}
          onOptimize={() => setUsd(String(Math.floor(maxUsd * 100) / 100))}
        />
      </div>

      <IdleSummary
        stables={info?.managedStables ?? []}
        idleBalances={info?.idleBalances ?? []}
        chainId={chainId}
        get={get}
        over={over}
      />

      <section className="space-y-2">
        <label className="text-[12.5px] font-semibold text-tx2">Pool</label>
        <select
          className="w-full rounded-[11px] border border-line2 bg-bg p-2.5 text-sm"
          value={poolIdx}
          onChange={(e) => {
            setPoolIdx(Number(e.target.value));
            setLower(undefined);
            setUpper(undefined);
            setUsd("");
          }}
        >
          {pools.map((pc, i) => (
            <option key={poolIdOf(pc.key)} value={i}>
              {get(pc.key.currency0).symbol}/{get(pc.key.currency1).symbol} · {pc.key.fee / 10000}%
            </option>
          ))}
        </select>
      </section>

      {/* Amount (USD) */}
      <div className="rounded-[12px] border border-line2 bg-bg p-3.5">
        <div className="mb-2 flex items-center justify-between text-[11.5px] text-tx3">
          <span>Amount to deploy</span>
          {maxUsd > 0 && <span className="num">Idle available: {fmtUsd(maxUsd)}</span>}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[22px] text-tx3">$</span>
          <input
            inputMode="decimal"
            className="num min-w-0 flex-1 bg-transparent text-[22px] outline-none placeholder:text-tx3"
            placeholder="0.00"
            value={usd}
            onChange={(e) => setUsd(e.target.value)}
          />
          {maxUsd > 0 && (
            <button className="btn px-2.5 py-1.5 text-[11px]" onClick={() => setUsd(String(Math.floor(maxUsd * 100) / 100))}>
              MAX
            </button>
          )}
        </div>
        {row && row.swapUsd > 0 && (
          <div className="mt-2 inline-flex items-center gap-1 rounded-[8px] border border-accent-line bg-accent-soft px-2 py-1 text-[11px] text-accent">
            ⇄ Swap ~{fmtUsd(row.swapUsd)} → {row.swapShort}
          </div>
        )}
      </div>

      {/* Advanced (the single global Lite/Advanced switch): tune the price range on a slider + slippage.
          In Lite the range defaults to a band centered on the live price and slippage stays at 50 bps. */}
      {advanced && (
        <div className="space-y-3 rounded-[12px] border border-line2 bg-bg px-4 py-4">
          {tick !== undefined && effLower !== undefined && effUpper !== undefined && pool ? (
            <RangeSlider
              curTick={tick}
              tickSpacing={pool.key.tickSpacing}
              lower={effLower}
              upper={effUpper}
              onLower={setLower}
              onUpper={setUpper}
              priceAt={(t) => 1.0001 ** t * 10 ** ((t0?.decimals ?? 18) - (t1?.decimals ?? 18))}
              domainHalf={Math.max((seed ? seed.tickUpper - seed.tickLower : pool.key.tickSpacing * 200) * 2, pool.key.tickSpacing * 50)}
            />
          ) : (
            <div className="text-[11.5px] text-tx3">Fetching live price for the range…</div>
          )}
          <Field label="slippage (bps)" value={slippage} placeholder="50" onChange={setSlippage} />
        </div>
      )}

      {/* Preview */}
      {usdNum > 0 && !pricesReady && <Notice tone="warn">Fetching live prices for this pair…</Notice>}
      {row && (
        <div className="space-y-1 rounded-[11px] border border-line bg-s1 px-3.5 py-3 text-[12px] text-tx2">
          <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Preview</div>
          <PreviewRow k="Deploy" v={`${fmtAmount(row.lp0, t0?.decimals ?? 18, 4)} ${t0?.symbol ?? ""} + ${fmtAmount(row.lp1, t1?.decimals ?? 18, 4)} ${t1?.symbol ?? ""}`} />
          {row.swapUsd > 0 && <PreviewRow k="Balancing swap" v={`~${fmtUsd(row.swapUsd)} → ${row.swapShort}`} />}
          <PreviewRow k="Position" v={topup ? "tops up existing (same range)" : "opens new"} />
          <PreviewRow k="Min liquidity" v={<span className="num">{leg!.minLiquidity.toString()}</span>} />
        </div>
      )}

      {over.length > 0 && <Notice tone="danger">Amount exceeds idle available for this pool.</Notice>}
      {error && <Notice tone="danger">{friendlyError(error)}</Notice>}

      <button className="btn-accent w-full" disabled={!submittable} onClick={() => leg && allocate([leg])}>
        {isPending ? "Confirm in wallet…" : isConfirming ? "Allocating…" : "Allocate"}
      </button>

      {leg && (
        <p className="num text-[11px] text-tx3">
          poolId {leg.poolId.slice(0, 10)}… · salt {saltForRange(leg.poolId, leg.tickLower, leg.tickUpper).slice(0, 10)}…
        </p>
      )}
      {hash && <p className="num text-[11px] text-tx3">tx: {hash}</p>}
    </div>
  );
}

function PreviewRow({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="text-tx1">{v}</span>
    </div>
  );
}

function Field({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-[11.5px] text-tx3">
      {label}
      <input
        inputMode="numeric"
        className="num w-24 rounded-[9px] border border-line2 bg-bg p-1.5"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
