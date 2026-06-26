"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { Address, Hex } from "viem";
import { usePosition } from "@/hooks/usePosition";
import { usePool } from "@/hooks/usePool";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { TokenIcon } from "@/components/TokenIcon";
import { BackButton } from "@/components/BackButton";
import { Copyable } from "@/components/CopyButton";
import { poolIdOf } from "@/lib/planner/allocate";
import { fmtAmount, fmtDate, fmtUsd, inRange, shortAddr, stableToUsd } from "@/lib/format";

// price of token1 in token0 at a given tick (1.0001^tick).
function priceAtTick(tick: number): number {
  return 1.0001 ** tick;
}

export default function PositionCardPage({
  params,
}: {
  params: { chainId: string; manager: string; salt: string };
}) {
  const chainId = Number(params.chainId);
  const manager = params.manager as Address;
  const salt = params.salt as Hex;
  const { data: p, isLoading, error } = usePosition(manager, salt, chainId);
  const poolId = useMemo(() => (p ? poolIdOf(p.key) : undefined), [p]);
  const { data: pool } = usePool(chainId, poolId);
  const { get } = useTokenMetas(p ? [p.key.currency0, p.key.currency1] : [], chainId);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackButton fallback={`/manager/${chainId}/${manager}`} />
      <h1 className="text-lg font-semibold">Position</h1>
      {isLoading ? (
        <div className="panel p-6 text-muted">Loading position…</div>
      ) : error ? (
        <div className="panel p-6 text-danger">Failed to load: {String(error)}</div>
      ) : !p || p.liquidity === 0n ? (
        <div className="panel p-6 text-muted">Position not found or closed.</div>
      ) : (
        (() => {
          const t0 = get(p.key.currency0);
          const t1 = get(p.key.currency1);
          const ok = inRange(p);
          const principalUsd = stableToUsd(p.amount0, t0.decimals) + stableToUsd(p.amount1, t1.decimals);
          const feesUsd = stableToUsd(p.fees0, t0.decimals) + stableToUsd(p.fees1, t1.decimals);
          const ageDays = (Date.now() / 1000 - Number(p.openedAt)) / 86400;
          const avgDailyFees = pool?.days.length ? pool.days.reduce((s, d) => s + d.feesUsd, 0) / pool.days.length : 0;
          const poolApr = pool && pool.tvlUsd > 0 ? (avgDailyFees / pool.tvlUsd) * 365 * 100 : undefined;
          return (
            <div className="space-y-4">
              {/* Header */}
              <div className="panel p-4">
                <div className="flex items-center gap-3">
                  <div className="flex -space-x-2">
                    <TokenIcon address={p.key.currency0} symbol={t0.symbol} chainId={chainId} size={28} />
                    <TokenIcon address={p.key.currency1} symbol={t1.symbol} chainId={chainId} size={28} />
                  </div>
                  <div>
                    <div className="text-base font-bold">
                      {t0.symbol}/{t1.symbol}
                      <span className="ml-2 text-sm text-muted">{p.key.fee / 10000}%</span>
                      <span className={`ml-3 text-sm ${ok ? "text-up" : "text-down"}`}>{ok ? "in range" : "out of range"}</span>
                    </div>
                    <div className="num text-xs text-muted">
                      <Copyable value={p.salt}>salt {shortAddr(p.salt, 10, 6)}</Copyable>
                    </div>
                  </div>
                </div>
              </div>

              {/* Stats */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Principal" value={fmtUsd(principalUsd)} />
                <Stat label="Uncollected fees" value={fmtUsd(feesUsd)} />
                <Stat label="Pool fee APR" value={poolApr !== undefined ? `${poolApr.toFixed(2)}%` : "—"} />
                <Stat label="Age" value={`${ageDays.toFixed(1)}d`} />
              </div>

              {/* Detail */}
              <div className="panel grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-3">
                <Field label={`Principal ${t0.symbol}`} value={fmtAmount(p.amount0, t0.decimals, 4)} />
                <Field label={`Principal ${t1.symbol}`} value={fmtAmount(p.amount1, t1.decimals, 4)} />
                <Field label="Liquidity" value={p.liquidity.toString()} />
                <Field label={`Fees ${t0.symbol}`} value={fmtAmount(p.fees0, t0.decimals, 6)} />
                <Field label={`Fees ${t1.symbol}`} value={fmtAmount(p.fees1, t1.decimals, 6)} />
                <Field label="Opened" value={fmtDate(Number(p.openedAt))} />
                <Field
                  label="Range (ticks)"
                  value={`${p.tickLower} … ${p.tickUpper}`}
                />
                <Field
                  label={`Range (${t1.symbol}/${t0.symbol})`}
                  value={`${priceAtTick(p.tickLower).toFixed(4)} … ${priceAtTick(p.tickUpper).toFixed(4)}`}
                />
              </div>

              {/* Links */}
              <div className="flex flex-wrap gap-3 text-xs">
                {poolId && (
                  <Link className="text-accent hover:underline" href={`/pool/${chainId}/${poolId}`} target="_blank">
                    Pool card ↗
                  </Link>
                )}
                <Link className="text-muted hover:text-fg" href={`/manager/${chainId}/${manager}`}>
                  ← back to manager
                </Link>
              </div>
            </div>
          );
        })()
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="panel p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="num mt-1 text-lg text-fg">{value}</div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="num text-fg">{value}</div>
    </div>
  );
}
