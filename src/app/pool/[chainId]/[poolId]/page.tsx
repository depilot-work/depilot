import type { Hex } from "viem";
import { TokenIcon } from "@/components/TokenIcon";
import { BackButton } from "@/components/BackButton";
import { Copyable } from "@/components/CopyButton";
import { Stat, Field } from "@/components/ui/DataRow";
import { unstable_cache } from "next/cache";
import { SUPPORTED_CHAINS } from "@config/chains";
import { GATEWAY_CHAINS, POOLS_REVALIDATE_SECONDS } from "@config/discovery";
import { aprWindowSuffix, fmtDate, fmtUsd, shortAddr } from "@/lib/format";
import { feeAprLast24h } from "@/lib/valuation";
import { type PoolDay, type PoolStats } from "@/lib/data/pools";
import { discoverPools } from "@/lib/data/discover";
import { fetchGatewayPool, fetchGatewayPoolAprs } from "@/lib/data/exploreGateway";
import { loadPoolView, type PoolFacts, feeHistoryUnavailableCopy, fmtDayTvl, indexAgeNotice, poolUnavailableCopy } from "@/lib/data/poolView";
import { cachedPoolLoader } from "@/lib/data/poolCache";
import { tokenPricesUsd } from "@/lib/server/tokenPrices";
import type { PoolApr } from "@/lib/data/poolApr";
import { e2ePoolView } from "@/lib/server/e2ePoolPage";

// Server-rendered read-only pool card. Since task_189 its primary source is the Uniswap gateway's
// per-pool record (pair, verified fee, tickSpacing, TVL, 24h volume and fees, tx count, age, daily
// history); the V4 subgraph (The Graph) is a reserve, asked only when the gateway does not know the
// pool and a key is configured (its key stopped being paid for on 2026-10-22). The client ships only
// the small interactive islands (copy, token icons, back button). Suspends on loading.tsx.
//
// Degrades in steps rather than to an error page (task_066): the shared logic lives in
// `lib/data/poolView.ts`, one implementation for this page and /api/pool.
export default async function PoolCardPage(props: { params: Promise<{ chainId: string; poolId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const poolId = params.poolId as Hex;

  // The visual suite's build renders a recorded pool instead of asking the index (task_085); every
  // other build takes the live path below.
  const view =
    e2ePoolView() ??
    (await loadPoolView(chainId, poolId, {
    // Кэш и конвертация `bigint` -> строка живут одной функцией (task_074): `unstable_cache` пишет
    // запись через `JSON.stringify`, а `PoolStats.liquidity` — `bigint`, на котором тот бросает.
    // Здесь это уже ломалось — молча, потому что ответ оставался корректным, а не наполнялся кэш.
    // TVL by our prices, like the shelf (task_155); the map is the shelf's own cache entry. A map
    // that cannot be had prices only the allowlisted stables — "—" elsewhere, not the index's figure.
    loadPool: cachedPoolLoader(unstable_cache, {
      keyPrefix: "page-pool",
      revalidate: 300,
      prices: (c) => tokenPricesUsd(c).catch(() => ({})),
    }),
    loadGatewayAprs: (c) =>
      unstable_cache(() => fetchGatewayPoolAprs(c), ["gateway-aprs", String(c)], {
        revalidate: POOLS_REVALIDATE_SECONDS,
        tags: [`gateway-aprs-${c}`],
      })(),
    // The same cache entry /api/pool fills: one gateway request per pool per five minutes.
    loadGatewayPool: (c, id) =>
      unstable_cache(() => fetchGatewayPool(c, id), ["gateway-pool", String(c), id.toLowerCase()], {
        revalidate: 300,
        tags: [`pool-${c}-${id.toLowerCase()}`],
      })(),
    // Тот же кэш и тот же TTL, что у /api/pools/<chain>: две поверхности не должны показывать разные
    // числа по одному пулу в один момент — ради этого же в роуте выровнен TTL гейтвейного APR.
    loadCandidates: (c) =>
      unstable_cache(async () => (await discoverPools(c)).pools, ["discovery", String(c)], {
        revalidate: POOLS_REVALIDATE_SECONDS,
        tags: [`discovery-${c}`],
      })(),
    }));

  const gatewayServed = GATEWAY_CHAINS.has(chainId);
  const sourceState = { gatewayServed, gatewayFailed: view.gatewayError !== undefined, reserve: view.reserve, reason: view.reason };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackButton />
      <h1 className="text-lg font-semibold">Pool</h1>
      {view.pool ? (
        // The reserve's full record: the gateway did not know the pool, The Graph did.
        <PoolCard chainId={chainId} pool={view.pool} apr={view.apr} />
      ) : view.facts ? (
        <FactsPoolCard
          chainId={chainId}
          poolId={poolId}
          facts={view.facts}
          apr={view.apr}
          days={view.daysSource === "gateway" ? view.days : undefined}
          historyUnavailable={feeHistoryUnavailableCopy(sourceState)}
        />
      ) : view.poolError !== undefined || view.gatewayError !== undefined || view.reserve ? (
        // Asked, and nothing knows this pool. "Failed to load pool." blamed the page; the page is
        // fine, the sources are not (task_116).
        <div className="panel p-6 text-muted" data-testid="pool-index-unavailable">
          {poolUnavailableCopy(sourceState)}
        </div>
      ) : (
        <div className="panel p-6 text-muted">Pool not found.</div>
      )}
    </div>
  );
}

const ZERO_HOOKS = "0x0000000000000000000000000000000000000000";
const fmtAmount = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 2 });

/**
 * The card from what the gateway knows — since task_189 the primary card, not a degraded one. Shows
 * each field only when a source has it: a dash in place of a tx count reads as "zero transactions".
 * The stat row keeps TVL and APR always (a dash there is meaningful: "no source has it").
 */
function FactsPoolCard({
  chainId,
  poolId,
  facts,
  apr,
  days,
  historyUnavailable,
}: {
  chainId: number;
  poolId: Hex;
  facts: PoolFacts;
  apr?: PoolApr;
  /** The gateway's daily history, newest first; undefined when there is none. */
  days?: PoolDay[];
  /** What to say in place of the day table. */
  historyUnavailable: string;
}) {
  const explorer = SUPPORTED_CHAINS.find((c) => c.id === chainId)?.blockExplorers?.default?.url;
  const sym0 = facts.symbol0 ?? (facts.currency0 ? shortAddr(facts.currency0) : "?");
  const sym1 = facts.symbol1 ?? (facts.currency1 ? shortAddr(facts.currency1) : "?");
  const details: { label: string; value: string }[] = [
    ...(facts.tvlToken0 !== undefined ? [{ label: `TVL ${sym0}`, value: fmtAmount(facts.tvlToken0) }] : []),
    ...(facts.tvlToken1 !== undefined ? [{ label: `TVL ${sym1}`, value: fmtAmount(facts.tvlToken1) }] : []),
    ...(facts.tickSpacing !== undefined ? [{ label: "Tick spacing", value: String(facts.tickSpacing) }] : []),
    ...(facts.txCount !== undefined ? [{ label: "Tx count", value: facts.txCount.toLocaleString() }] : []),
    ...(facts.createdAt !== undefined ? [{ label: "Created", value: fmtDate(facts.createdAt) }] : []),
    ...(facts.hooks !== undefined ? [{ label: "Hooks", value: facts.hooks.toLowerCase() === ZERO_HOOKS ? "none" : shortAddr(facts.hooks) }] : []),
  ];

  return (
    <div className="space-y-4">
      <div className="panel p-4">
        <div className="flex items-center gap-3">
          <div className="flex -space-x-2">
            <TokenIcon address={(facts.currency0 ?? "0x") as `0x${string}`} symbol={sym0} chainId={chainId} size={28} />
            <TokenIcon address={(facts.currency1 ?? "0x") as `0x${string}`} symbol={sym1} chainId={chainId} size={28} />
          </div>
          <div>
            <div className="text-base font-bold">
              {sym0}/{sym1}
              {facts.fee !== undefined && <span className="ml-2 text-sm text-muted">{facts.fee / 10000}%</span>}
            </div>
            <div className="num text-xs text-muted">
              <Copyable value={poolId}>poolId {shortAddr(poolId, 10, 6)}</Copyable>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="TVL" value={facts.tvlUsd !== undefined ? fmtUsd(facts.tvlUsd) : "—"} />
        <Stat label="Fee APR" value={apr ? `${apr.pct.toFixed(2)}%${aprWindowSuffix(apr.windowDays)}` : "—"} />
        {facts.volume24hUsd !== undefined && <Stat label="Volume 24h" value={fmtUsd(facts.volume24hUsd)} />}
        {facts.fees24hUsd !== undefined && <Stat label="Fees 24h" value={fmtUsd(facts.fees24hUsd)} />}
      </div>

      {details.length > 0 && (
        <div className="panel grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-3">
          {details.map((d) => (
            <Field key={d.label} label={d.label} value={d.value} />
          ))}
        </div>
      )}

      {days && days.length > 0 ? (
        <DayTable days={days} />
      ) : (
        // Say what is missing and why. An empty table would read as "no fees were paid".
        <div className="panel p-4 text-sm text-muted" data-testid="fee-history-unavailable">
          {historyUnavailable}
        </div>
      )}

      <div className="flex flex-wrap gap-3 text-xs">
        {explorer && facts.currency0 && (
          <a className="text-accent hover:underline" target="_blank" rel="noopener noreferrer" href={`${explorer}/address/${facts.currency0}`}>
            {sym0} ↗
          </a>
        )}
        {explorer && facts.currency1 && (
          <a className="text-accent hover:underline" target="_blank" rel="noopener noreferrer" href={`${explorer}/address/${facts.currency1}`}>
            {sym1} ↗
          </a>
        )}
      </div>
    </div>
  );
}

/** Daily volume and fees, newest first. The TVL column only when the source has per-day TVL (the reserve). */
function DayTable({ days }: { days: readonly PoolDay[] }) {
  const withTvl = days.some((d) => d.tvlUsd !== undefined);
  return (
    <div className="panel overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr className="border-b border-border">
            <th className="p-3">Date</th>
            <th className="p-3 text-right">Volume</th>
            <th className="p-3 text-right">Fees</th>
            {withTvl && <th className="p-3 text-right">TVL</th>}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.date} className="border-b border-border/50">
              <td className="num p-3">{fmtDate(d.date)}</td>
              <td className="num p-3 text-right">{fmtUsd(d.volumeUsd)}</td>
              <td className="num p-3 text-right text-muted">{fmtUsd(d.feesUsd)}</td>
              {withTvl && <td className="num p-3 text-right text-muted">{fmtDayTvl(d.tvlUsd)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The reserve's full record (The Graph) — shown only when the gateway does not know the pool. */
function PoolCard({ chainId, pool, apr }: { chainId: number; pool: PoolStats; apr?: PoolApr }) {
  const explorer = SUPPORTED_CHAINS.find((c) => c.id === chainId)?.blockExplorers?.default?.url;

  // Headline: the gateway's 24h figure when the gateway has one for this pool (task_189 — the same
  // number every other screen prints), else the reserve's last COMPLETE day, by the index's own clock
  // (task_083/121). `pool.tvlUsd` is never negative here: `fetchPool` refuses such a record (task_125);
  // it is absent when a token has no price (task_155), and then the reserve figure is "—" — never fees
  // over the index's opinion of the TVL.
  const feeApr = apr?.source === "gateway" ? apr.pct : feeAprLast24h(pool.days, pool.tvlUsd, pool.indexedAt);
  // When the index is not today's, every number on this card is as old as it — say so once, above
  // the figures, instead of letting a frozen index's yesterday read as "24h".
  const indexNotice = indexAgeNotice(pool.indexedAt);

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
              {pool.fee !== undefined && <span className="ml-2 text-sm text-muted">{pool.fee / 10000}%</span>}
            </div>
            <div className="num text-xs text-muted">
              <Copyable value={pool.poolId}>poolId {shortAddr(pool.poolId, 10, 6)}</Copyable>
            </div>
          </div>
        </div>
      </div>

      {indexNotice && (
        <div className="panel p-3 text-sm text-muted" data-testid="index-age-notice">
          {indexNotice}
        </div>
      )}

      {/* Key stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label="TVL"
          value={pool.tvlUsd !== undefined ? fmtUsd(pool.tvlUsd) : "—"}
          note={pool.tvlUsd === undefined && pool.unpriced?.length ? `no price for ${pool.unpriced.join(", ")}` : undefined}
        />
        <Stat label="Fee APR" value={feeApr !== undefined ? `${feeApr.toFixed(2)}%${aprWindowSuffix(1)}` : "—"} />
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
      {pool.days.length > 0 && <DayTable days={pool.days} />}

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
