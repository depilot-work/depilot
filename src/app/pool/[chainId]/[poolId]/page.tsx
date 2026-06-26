"use client";

import type { Hex } from "viem";
import { usePool } from "@/hooks/usePool";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { TokenIcon } from "@/components/TokenIcon";
import { BackButton } from "@/components/BackButton";
import { Copyable } from "@/components/CopyButton";
import { SUPPORTED_CHAINS } from "@config/chains";
import { fmtDate, fmtUsd, shortAddr } from "@/lib/format";
import type { PoolStats } from "@/lib/data/pools";

export default function PoolCardPage({ params }: { params: { chainId: string; poolId: string } }) {
  const chainId = Number(params.chainId);
  const poolId = params.poolId as Hex;
  const { data: pool, isLoading, error, hasSource } = usePool(chainId, poolId);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackButton />
      <h1 className="text-lg font-semibold">Pool</h1>
      {!hasSource ? (
        <div className="panel p-6 text-warn">No pool index (subgraph) for this chain.</div>
      ) : isLoading ? (
        <div className="panel p-6 text-muted">Loading pool…</div>
      ) : error ? (
        <div className="panel p-6 text-danger">Failed to load: {String(error)}</div>
      ) : !pool ? (
        <div className="panel p-6 text-muted">Pool not found.</div>
      ) : (
        <PoolCard chainId={chainId} pool={pool} />
      )}
    </div>
  );
}

function PoolCard({ chainId, pool }: { chainId: number; pool: PoolStats }) {
  const { get } = useTokenMetas([pool.currency0, pool.currency1], chainId);
  const t0 = get(pool.currency0);
  const t1 = get(pool.currency1);
  const explorer = SUPPORTED_CHAINS.find((c) => c.id === chainId)?.blockExplorers?.default?.url;

  // Fee APR from the average daily fees over the loaded window (today's partial day alone is noisy).
  const avgDailyFees = pool.days.length ? pool.days.reduce((s, d) => s + d.feesUsd, 0) / pool.days.length : 0;
  const feeApr = pool.tvlUsd > 0 ? (avgDailyFees / pool.tvlUsd) * 365 * 100 : undefined;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="panel p-4">
        <div className="flex items-center gap-3">
          <div className="flex -space-x-2">
            <TokenIcon address={pool.currency0} symbol={pool.symbol0} chainId={chainId} size={28} />
            <TokenIcon address={pool.currency1} symbol={pool.symbol1} chainId={chainId} size={28} />
          </div>
          <div>
            <div className="text-base font-bold">
              {pool.symbol0}/{pool.symbol1}
              <span className="ml-2 text-sm text-muted">{pool.fee / 10000}%</span>
            </div>
            <div className="num text-xs text-muted">
              <Copyable value={pool.poolId}>poolId {shortAddr(pool.poolId, 10, 6)}</Copyable>
            </div>
          </div>
        </div>
      </div>

      {/* Key stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="TVL" value={fmtUsd(pool.tvlUsd)} />
        <Stat label="Fee APR" value={feeApr !== undefined ? `${feeApr.toFixed(2)}%` : "—"} />
        <Stat label="Volume (all)" value={fmtUsd(pool.volumeUsd)} />
        <Stat label="Fees (all)" value={fmtUsd(pool.feesUsd)} />
      </div>

      {/* Detail */}
      <div className="panel grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-3">
        <Field label={`TVL ${pool.symbol0}`} value={`${pool.tvlToken0.toLocaleString(undefined, { maximumFractionDigits: 2 })}`} />
        <Field label={`TVL ${pool.symbol1}`} value={`${pool.tvlToken1.toLocaleString(undefined, { maximumFractionDigits: 2 })}`} />
        <Field label="Price" value={`${pool.token0Price.toFixed(6)} ${pool.symbol1}/${pool.symbol0}`} />
        <Field label="Current tick" value={String(pool.tick)} />
        <Field label="Tick spacing" value={String(pool.tickSpacing)} />
        <Field label="Liquidity" value={pool.liquidity.toString()} />
        <Field label="Tx count" value={pool.txCount.toLocaleString()} />
        <Field label="Created" value={fmtDate(pool.createdAt)} />
        <Field label="Hooks" value={pool.hooks === "0x0000000000000000000000000000000000000000" ? "none" : shortAddr(pool.hooks)} />
      </div>

      {/* Recent daily activity */}
      {pool.days.length > 0 && (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr className="border-b border-border">
                <th className="p-3">Date</th>
                <th className="p-3 text-right">Volume</th>
                <th className="p-3 text-right">Fees</th>
                <th className="p-3 text-right">TVL</th>
              </tr>
            </thead>
            <tbody>
              {pool.days.map((d) => (
                <tr key={d.date} className="border-b border-border/50">
                  <td className="num p-3">{fmtDate(d.date)}</td>
                  <td className="num p-3 text-right">{fmtUsd(d.volumeUsd)}</td>
                  <td className="num p-3 text-right text-muted">{fmtUsd(d.feesUsd)}</td>
                  <td className="num p-3 text-right text-muted">{fmtUsd(d.tvlUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Links */}
      <div className="flex flex-wrap gap-3 text-xs">
        {explorer && (
          <a className="text-accent hover:underline" target="_blank" rel="noopener noreferrer" href={`${explorer}/address/${pool.currency0}`}>
            {pool.symbol0} ↗
          </a>
        )}
        {explorer && (
          <a className="text-accent hover:underline" target="_blank" rel="noopener noreferrer" href={`${explorer}/address/${pool.currency1}`}>
            {pool.symbol1} ↗
          </a>
        )}
        {chainId === 130 && (
          <a
            className="text-accent hover:underline"
            target="_blank"
            rel="noopener noreferrer"
            href={`https://revert.finance/#/pool/unichain/uniswapv4/${pool.poolId}`}
          >
            View on revert.finance ↗
          </a>
        )}
      </div>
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
