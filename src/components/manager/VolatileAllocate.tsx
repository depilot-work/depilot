"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { parseUnits, type Address } from "viem";
import { Notice } from "@/components/ui/Notice";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useVolatileAllocate } from "@/hooks/useVolatileAllocate";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { poolIdOf } from "@/lib/planner/allocate";
import { planVolatileAllocLeg, saltForRange, rangeMatchesPosition } from "@/lib/planner/volatileAllocate";
import { rangeAroundTick } from "@/lib/data/pools";
import { fmtAmount } from "@/lib/format";
import type { ManagerView, PoolConfig } from "@/lib/types";

// Volatile allocate: pick a configured pool, choose a per-call tick range, and deploy desired amounts
// from idle. Sizing uses the live pool price (StateView). Single-leg for v1 (one pool/range per tx);
// the salt is deterministic per (pool, range) so re-allocating the same range tops up the position.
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
  const { data: positions } = usePortfolio(manager, chainId);

  const idle = useMemo(() => {
    const m: Record<string, bigint> = {};
    (info?.managedStables ?? []).forEach((a, i) => (m[a.toLowerCase()] = info?.idleBalances[i] ?? 0n));
    return m;
  }, [info]);

  // Range seeded around the live tick (editable). Reset when the pool or live tick changes.
  const seed = useMemo(
    () => (tick !== undefined && pool ? rangeAroundTick(pool.key.tickSpacing, tick) : undefined),
    [tick, pool],
  );
  const [lower, setLower] = useState<string>("");
  const [upper, setUpper] = useState<string>("");
  const tl = Number.parseInt(lower, 10);
  const tu = Number.parseInt(upper, 10);
  const effLower = Number.isFinite(tl) ? tl : seed?.tickLower;
  const effUpper = Number.isFinite(tu) ? tu : seed?.tickUpper;
  const rangeValid = effLower !== undefined && effUpper !== undefined && effLower < effUpper;

  const [amt0, setAmt0] = useState("");
  const [amt1, setAmt1] = useState("");
  const t0 = pool ? get(pool.key.currency0) : undefined;
  const t1 = pool ? get(pool.key.currency1) : undefined;
  const a0 = pool && t0 ? safeParse(amt0, t0.decimals) : 0n;
  const a1 = pool && t1 ? safeParse(amt1, t1.decimals) : 0n;

  const { allocate, isPending, isConfirming, isConfirmed, hash, error } = useVolatileAllocate(manager, chainId);
  useOnConfirmed(isConfirmed, () => router.push(base));

  const leg = useMemo(() => {
    if (!pool || !rangeValid || sqrtPriceX96 === undefined || (a0 === 0n && a1 === 0n)) return undefined;
    return planVolatileAllocLeg({
      key: pool.key,
      tickLower: effLower!,
      tickUpper: effUpper!,
      sqrtPriceX96,
      amount0Desired: a0,
      amount1Desired: a1,
    });
  }, [pool, effLower, effUpper, sqrtPriceX96, a0, a1, rangeValid]);

  // Top-up detection: does an open position already hold this exact (pool, range)?
  const topup = useMemo(
    () => !!poolId && !!positions?.some((p) => p.liquidity > 0n && rangeMatchesPosition(p, poolId, effLower ?? 0, effUpper ?? 0)),
    [positions, poolId, effLower, effUpper],
  );

  const over0 = pool ? a0 > (idle[pool.key.currency0.toLowerCase()] ?? 0n) : false;
  const over1 = pool ? a1 > (idle[pool.key.currency1.toLowerCase()] ?? 0n) : false;
  const busy = isPending || isConfirming;
  const submittable = !!leg && !over0 && !over1 && !busy;

  if (pools.length === 0) return <Notice>No configured pools on this manager.</Notice>;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-[20px] font-semibold">Allocate (volatile)</h1>
        <p className="mt-1 text-[13px] text-tx2">
          Deploy idle balances into a pool at a price range you choose. Many positions per pool are allowed;
          the same range tops up an existing one.
        </p>
      </div>

      <section className="space-y-2">
        <label className="text-sm font-semibold text-muted">Pool</label>
        <select
          className="w-full rounded-md border border-border bg-panel-2 p-2 text-sm"
          value={poolIdx}
          onChange={(e) => {
            setPoolIdx(Number(e.target.value));
            setLower("");
            setUpper("");
          }}
        >
          {pools.map((pc, i) => (
            <option key={poolIdOf(pc.key)} value={i}>
              {get(pc.key.currency0).symbol}/{get(pc.key.currency1).symbol} · {pc.key.fee / 10000}%
            </option>
          ))}
        </select>
      </section>

      <section className="space-y-2">
        <label className="text-sm font-semibold text-muted">Range (ticks)</label>
        <div className="flex items-center gap-3">
          <Field label="lower" value={lower} placeholder={seed ? String(seed.tickLower) : "…"} onChange={setLower} />
          <Field label="upper" value={upper} placeholder={seed ? String(seed.tickUpper) : "…"} onChange={setUpper} />
          <span className="text-xs text-muted">live tick {tick ?? "…"}</span>
        </div>
        {!rangeValid && <p className="text-xs text-danger">Enter ticks with lower &lt; upper (defaults center on the live tick).</p>}
      </section>

      <section className="space-y-2">
        <label className="text-sm font-semibold text-muted">Amounts</label>
        <AmountRow
          sym={t0?.symbol ?? "?"}
          value={amt0}
          onChange={setAmt0}
          idle={pool ? (idle[pool.key.currency0.toLowerCase()] ?? 0n) : 0n}
          decimals={t0?.decimals ?? 18}
          over={over0}
        />
        <AmountRow
          sym={t1?.symbol ?? "?"}
          value={amt1}
          onChange={setAmt1}
          idle={pool ? (idle[pool.key.currency1.toLowerCase()] ?? 0n) : 0n}
          decimals={t1?.decimals ?? 18}
          over={over1}
        />
      </section>

      <div className="panel space-y-2 p-4 text-sm">
        <div className="text-muted">
          {topup ? "Tops up an existing position at this range." : "Opens a new position."}
          {leg && <span className="num ml-2 text-tx3">salt {leg.salt.slice(0, 10)}…</span>}
        </div>
        {leg && (
          <div className="text-muted">
            min liquidity: <span className="num text-fg">{leg.minLiquidity.toString()}</span>
          </div>
        )}
        {(over0 || over1) && <div className="text-xs text-danger">Amount exceeds idle balance.</div>}
        <button className="btn btn-accent" disabled={!submittable} onClick={() => leg && allocate([leg])}>
          {isPending ? "Confirm in wallet…" : isConfirming ? "Allocating…" : "Allocate"}
        </button>
        {hash && <div className="num text-xs text-muted">tx: {hash}</div>}
        {error && <div className="text-xs text-danger">{(error as Error).message}</div>}
      </div>

      {/* salt shown for transparency (deterministic per pool+range) */}
      {leg && (
        <p className="num text-[11px] text-tx3">
          poolId {leg.poolId.slice(0, 10)}… · range salt {saltForRange(leg.poolId, leg.tickLower, leg.tickUpper).slice(0, 10)}…
        </p>
      )}
    </div>
  );
}

function safeParse(v: string, decimals: number): bigint {
  try {
    return v.trim() ? parseUnits(v.trim(), decimals) : 0n;
  } catch {
    return 0n;
  }
}

function AmountRow({
  sym,
  value,
  onChange,
  idle,
  decimals,
  over,
}: {
  sym: string;
  value: string;
  onChange: (v: string) => void;
  idle: bigint;
  decimals: number;
  over: boolean;
}) {
  return (
    <div className={`panel flex items-center gap-2 p-2 ${over ? "border-danger" : ""}`}>
      <span className="w-16 text-xs text-muted">{sym}</span>
      <input
        inputMode="decimal"
        className="flex-1 bg-transparent num text-sm outline-none"
        placeholder="0.0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button className="text-xs text-muted underline" onClick={() => onChange(fmtAmount(idle, decimals, 8))}>
        max {fmtAmount(idle, decimals, 4)}
      </button>
    </div>
  );
}

function Field({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-1 text-xs text-muted">
      {label}
      <input
        inputMode="numeric"
        className="w-24 rounded-md border border-border bg-panel-2 p-1.5 num"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
