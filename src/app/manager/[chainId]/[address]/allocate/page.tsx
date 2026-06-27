"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { parseUnits, type Address, type Hex } from "viem";
import { isChainDeployed } from "@/lib/contracts";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePoolSlot0 } from "@/hooks/usePoolSlot0";
import { useAllocate } from "@/hooks/useAllocate";
import { useToast } from "@/components/ui/Toast";
import { ManagerNav } from "@/components/ManagerNav";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { TokenIcon } from "@/components/TokenIcon";
import { Notice } from "@/components/ui/Notice";
import { poolIdOf, planAllocLeg, swapPriceLimit, type AllocLeg } from "@/lib/planner/allocate";
import { fmtAmount, fmtUsd, shortAddr, stableToUsd } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { PoolConfig } from "@/lib/types";

type RowState = { leg: AllocLeg; deployUsd: number; swapUsd: number; topup: boolean };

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
  const { allocate, isPending, isConfirming, isConfirmed, error } = useAllocate(manager, chainId);

  const [rows, setRows] = useState<Record<string, RowState>>({});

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
  const idleUsd = stables.reduce((s, a) => s + stableToUsd(idle[a.toLowerCase()] ?? 0n, get(a).decimals), 0);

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
  const submittable = legs.length > 0 && !isPending && !isConfirming;

  return (
    <div className="space-y-6">
      <Back />
      <ManagerNav base={base} />

      <div>
        <h1 className="font-display text-[20px] font-semibold">Allocate</h1>
        <p className="mt-1 text-[13px] text-tx2">
          Open or top up one position per pool from idle stablecoins. Selected pools deploy in a single transaction.
        </p>
      </div>

      {/* idle summary */}
      <div className="card flex flex-wrap items-center gap-3 p-4">
        <span className="text-[11px] uppercase tracking-[.06em] text-tx3">Idle on manager</span>
        <span className="num text-[13px] font-semibold">{fmtUsd(idleUsd)}</span>
        <div className="ml-1 flex flex-wrap items-center gap-2">
          {stables.map((a) => {
            const m = get(a);
            const bal = idle[a.toLowerCase()] ?? 0n;
            return (
              <span key={a} className="flex items-center gap-1.5 rounded-[8px] border border-line bg-s2 py-1 pl-1.5 pr-2.5">
                <TokenIcon address={a} symbol={m.symbol} chainId={chainId} size={18} />
                <span className="num text-[11.5px] text-tx2">{fmtAmount(bal, m.decimals, 2)}</span>
              </span>
            );
          })}
        </div>
      </div>

      {pools.length === 0 ? (
        <Notice>No configured pools on this manager.</Notice>
      ) : (
        <div className="space-y-3">
          {pools.map((pc) => {
            const id = poolIdOf(pc.key);
            return (
              <AllocRow
                key={id}
                pc={pc}
                poolId={id}
                chainId={chainId}
                idle0={idle[pc.key.currency0.toLowerCase()] ?? 0n}
                idle1={idle[pc.key.currency1.toLowerCase()] ?? 0n}
                topup={existing.has(id.toLowerCase())}
                get={get}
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
        <button className="btn-accent ml-auto" disabled={!submittable} onClick={() => allocate(legs)}>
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
}: {
  pc: PoolConfig;
  poolId: Hex;
  chainId: number;
  idle0: bigint;
  idle1: bigint;
  topup: boolean;
  get: (a: Address) => { symbol: string; decimals: number };
  onChange: (s: RowState | null) => void;
}) {
  const [amt, setAmt] = useState("");
  const slot0 = usePoolSlot0(poolId, chainId);
  const t0 = get(pc.key.currency0);
  const t1 = get(pc.key.currency1);

  const usd = Number(amt) || 0;
  // $1-par sizing, half/half. LP at 97% to leave a settle buffer; swap the short side from the abundant one.
  const built = useMemo(() => {
    if (usd <= 0) return null;
    const halfStr = (usd / 2).toString();
    const need0 = parseUnits(trim(halfStr), t0.decimals);
    const need1 = parseUnits(trim(halfStr), t1.decimals);
    const lp0 = (need0 * 97n) / 100n;
    const lp1 = (need1 * 97n) / 100n;

    let zeroForOne = false;
    let swapAmountIn = 0n;
    let swapUsd = 0;
    if (idle1 < need1 && idle0 >= need0 + need1) {
      // short token1 → swap token0 → token1
      zeroForOne = true;
      swapAmountIn = need0; // ~half-value of token0 to produce token1
      swapUsd = usd / 2;
    } else if (idle0 < need0 && idle1 >= need0 + need1) {
      // short token0 → swap token1 → token0
      zeroForOne = false;
      swapAmountIn = need1;
      swapUsd = usd / 2;
    }

    let leg = planAllocLeg({
      key: pc.key,
      tickLower: pc.tickLower,
      tickUpper: pc.tickUpper,
      sqrtPriceX96: slot0.sqrtPriceX96 ?? 0n,
      amount0Desired: lp0,
      amount1Desired: lp1,
      slippageBps: 50,
    });
    if (swapAmountIn > 0n) {
      const limit = slot0.sqrtPriceX96 ? swapPriceLimit(slot0.sqrtPriceX96, zeroForOne, 50) : 0n;
      leg = { ...leg, zeroForOne, swapAmountIn, swapPriceLimit: limit, minLiquidity: 0n };
    }
    return { leg, swapUsd, lp0, lp1, swapShort: swapUsd > 0 ? (zeroForOne ? t1.symbol : t0.symbol) : "" };
  }, [usd, idle0, idle1, slot0.sqrtPriceX96]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onChange(built ? { leg: built.leg, deployUsd: usd, swapUsd: built.swapUsd, topup } : null);
  }, [built, usd, topup]); // eslint-disable-line react-hooks/exhaustive-deps

  const maxUsd = stableToUsd(idle0, t0.decimals) + stableToUsd(idle1, t1.decimals);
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

function trim(s: string): string {
  // parseUnits needs a sane decimal string; cap fractional digits.
  const [i, f = ""] = s.split(".");
  return f ? `${i}.${f.slice(0, 6)}` : i;
}

function Back() {
  return (
    <Link href="/" className="text-[12.5px] text-tx2 hover:text-tx">
      ← all managers
    </Link>
  );
}
