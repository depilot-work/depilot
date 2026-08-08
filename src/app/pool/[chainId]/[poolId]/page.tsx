import type { Hex } from "viem";
import { TokenIcon } from "@/components/TokenIcon";
import { BackButton } from "@/components/BackButton";
import { Copyable } from "@/components/CopyButton";
import { Stat, Field } from "@/components/ui/DataRow";
import { SUPPORTED_CHAINS } from "@config/chains";
import { V4_SUBGRAPH_IDS } from "@config/subgraphs";
import { aprWindowSuffix, fmtDate, fmtUsd, shortAddr } from "@/lib/format";
import { feeAprPct } from "@/lib/valuation";
import { fetchPool, type PoolStats } from "@/lib/data/pools";

// Server-rendered read-only pool card: stats come from the V4 subgraph on the server (the API key
// stays server-side), so the client ships only the small interactive islands (copy, token icons,
// back button) instead of the whole react-query fetch. Suspends on loading.tsx while fetching.
export default async function PoolCardPage(props: { params: Promise<{ chainId: string; poolId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const poolId = params.poolId as Hex;
  const hasSource = !!V4_SUBGRAPH_IDS[chainId];

  let pool: PoolStats | null = null;
  let failed = false;
  if (hasSource) {
    try {
      pool = await fetchPool(chainId, poolId);
    } catch {
      failed = true;
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackButton />
      <h1 className="text-lg font-semibold">Pool</h1>
      {!hasSource ? (
        <div className="panel p-6 text-warn">No pool index (subgraph) for this chain.</div>
      ) : failed ? (
        <div className="panel p-6 text-danger">Failed to load pool.</div>
      ) : !pool ? (
        <div className="panel p-6 text-muted">Pool not found.</div>
      ) : (
        <PoolCard chainId={chainId} pool={pool} />
      )}
    </div>
  );
}

function PoolCard({ chainId, pool }: { chainId: number; pool: PoolStats }) {
  const explorer = SUPPORTED_CHAINS.find((c) => c.id === chainId)?.blockExplorers?.default?.url;

  // Fee APR from the average daily fees over the loaded window (today's partial day alone is noisy).
  const feeApr = feeAprPct(pool.days, pool.tvlUsd);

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
        <Stat label="Fee APR" value={feeApr !== undefined ? `${feeApr.toFixed(2)}%${aprWindowSuffix(pool.days.length)}` : "—"} />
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
