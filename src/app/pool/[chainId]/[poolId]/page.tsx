import type { Hex } from "viem";
import { TokenIcon } from "@/components/TokenIcon";
import { BackButton } from "@/components/BackButton";
import { Copyable } from "@/components/CopyButton";
import { Stat, Field } from "@/components/ui/DataRow";
import { unstable_cache } from "next/cache";
import { SUPPORTED_CHAINS } from "@config/chains";
import { POOLS_REVALIDATE_SECONDS } from "@config/discovery";
import { V4_SUBGRAPH_IDS } from "@config/subgraphs";
import { aprWindowSuffix, fmtDate, fmtUsd, shortAddr } from "@/lib/format";
import { feeAprLast24h, feeAprWindowAvg } from "@/lib/valuation";
import { type PoolStats } from "@/lib/data/pools";
import { discoverPools } from "@/lib/data/discover";
import { fetchGatewayPoolAprs } from "@/lib/data/exploreGateway";
import { loadPoolView, type PoolFacts, type PoolView, feeHistoryUnavailableCopy, fmtDayTvl, indexAgeNotice, poolUnavailableCopy } from "@/lib/data/poolView";
import { cachedPoolLoader } from "@/lib/data/poolCache";
import { tokenPricesUsd } from "@/lib/server/tokenPrices";
import type { PoolApr } from "@/lib/data/poolApr";
import { e2ePoolView } from "@/lib/server/e2ePoolPage";

// Server-rendered read-only pool card: stats come from the V4 subgraph on the server (the API key
// stays server-side), so the client ships only the small interactive islands (copy, token icons,
// back button) instead of the whole react-query fetch. Suspends on loading.tsx while fetching.
//
// Degrades in steps rather than to an error page (task_066). Until then this page gated on
// `V4_SUBGRAPH_IDS[chainId]` and turned any subgraph failure into a red panel — so the card never
// rendered at all on Ethereum, Arbitrum and Sepolia, which have no subgraph by design, and spent 29
// hours saying "Failed to load pool." on Unichain while the gateway was answering fine. The API
// route for the same pool degraded correctly the whole time; the shared logic now lives in
// `lib/data/poolView.ts` so there is one implementation instead of two.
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
    // Тот же кэш и тот же TTL, что у /api/pools/<chain>: две поверхности не должны показывать разные
    // числа по одному пулу в один момент — ради этого же в роуте выровнен TTL гейтвейного APR.
    loadCandidates: (c) =>
      unstable_cache(async () => (await discoverPools(c)).pools, ["discovery", String(c)], {
        revalidate: POOLS_REVALIDATE_SECONDS,
        tags: [`discovery-${c}`],
      })(),
    }));

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackButton />
      <h1 className="text-lg font-semibold">Pool</h1>
      {view.pool ? (
        <PoolCard chainId={chainId} pool={view.pool} apr={view.apr} />
      ) : view.facts ? (
        <PartialPoolCard
          chainId={chainId}
          poolId={poolId}
          facts={view.facts}
          apr={view.apr}
          indexFailed={!!view.poolError}
          reason={view.reason}
        />
      ) : view.poolError ? (
        // The index was asked and did not answer, and nothing else knows this pool — a pool below
        // the gateway's cutoff on a chain whose subgraph is red. "Failed to load pool." blamed the
        // page; the page is fine, the source is not (task_116, same fork as task_080).
        <div className="panel p-6 text-muted" data-testid="pool-index-unavailable">
          {poolUnavailableCopy(chainId in V4_SUBGRAPH_IDS, view.reason)}
        </div>
      ) : (
        <div className="panel p-6 text-muted">Pool not found.</div>
      )}
    </div>
  );
}

/**
 * Карточка по тому, что известно без сабграфа: пара, fee, tickSpacing, TVL и APR с гейтвея.
 *
 * Это не «ошибка пожиже», а честный ответ: на трёх сетях из пяти сабграфа нет по устройству
 * (`config/subgraphs.ts`), и другого источника у них не будет никогда. Раньше здесь показывалась
 * панель «No pool index (subgraph) for this chain.» — формально правдивая и практически бесполезная,
 * потому что данные для половины карточки всё это время лежали в гейтвее.
 */
function PartialPoolCard({
  chainId,
  poolId,
  facts,
  apr,
  indexFailed,
  reason,
}: {
  chainId: number;
  poolId: Hex;
  facts: PoolFacts;
  apr?: PoolApr;
  /** The chain's index was asked and did not answer (`poolError`), as opposed to there being none. */
  indexFailed?: boolean;
  /** …or it answered, and the record was refused (task_125). */
  reason?: PoolView["reason"];
}) {
  const explorer = SUPPORTED_CHAINS.find((c) => c.id === chainId)?.blockExplorers?.default?.url;
  // This card was written for chains with no index and became, through task_066, the degraded path
  // for chains whose index is failing too. One wording for both blamed the chain for a broken source
  // (task_080). The fork is by configuration — computed on the server already — with `poolError` as
  // the proof when the index is configured: an index that is configured and did not answer is a
  // temporary state, and the copy must say so instead of "this chain has no index".
  const indexConfigured = chainId in V4_SUBGRAPH_IDS;
  const sym0 = facts.symbol0 ?? (facts.currency0 ? shortAddr(facts.currency0) : "?");
  const sym1 = facts.symbol1 ?? (facts.currency1 ? shortAddr(facts.currency1) : "?");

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
        <Stat
          label="Fee APR"
          value={apr ? `${apr.pct.toFixed(2)}%${aprWindowSuffix(apr.windowDays)}` : "—"}
        />
        <Stat label="Tick spacing" value={facts.tickSpacing !== undefined ? String(facts.tickSpacing) : "—"} />
        <Stat
          label="Hooks"
          value={
            facts.hooks === undefined
              ? "—"
              : facts.hooks === "0x0000000000000000000000000000000000000000"
                ? "none"
                : shortAddr(facts.hooks)
          }
        />
      </div>

      {/* Прямо сказать, чего здесь нет и почему. Пустая таблица истории читалась бы как «комиссий не
          было», а это другое утверждение: гейтвей отдаёт только сегодняшний объём, дневных точек у
          него нет вовсе. */}
      <div className="panel p-4 text-sm text-muted" data-testid="fee-history-unavailable">
        {feeHistoryUnavailableCopy(indexConfigured, !!indexFailed, reason)}
      </div>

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

function PoolCard({ chainId, pool, apr }: { chainId: number; pool: PoolStats; apr?: PoolApr }) {
  const explorer = SUPPORTED_CHAINS.find((c) => c.id === chainId)?.blockExplorers?.default?.url;

  // Headline: the last COMPLETE day, the same figure resolvePoolApr serves the manager screens
  // (task_083) — complete by the index's own clock, not by position in the array (task_121).
  // `pool.tvlUsd` is never negative here: `fetchPool` refuses such a record (task_125), so both APRs
  // below divide by a TVL the page is willing to print — they used to go "—" on a negative
  // denominator without saying why, and the day rows' own TVL is not a denominator of either.
  // It is absent when a token has no price (task_155): then the headline is the gateway's, if it has
  // one, and "—" otherwise — never fees over the index's opinion of the TVL.
  const feeApr = feeAprLast24h(pool.days, pool.tvlUsd, pool.indexedAt) ?? (pool.tvlUsd === undefined && apr?.source === "gateway" ? apr.pct : undefined);
  // And the fortnight beside it, in the detail grid: one day of fees annualised is a jumpy number,
  // and the fee-bar chart below is exactly the evidence for how jumpy this pool's is. Calendar days
  // to the index's clock, by the helper the shelf and resolvePoolApr use (task_156).
  const feeAprAvg = feeAprWindowAvg(pool.days, pool.tvlUsd, pool.indexedAt);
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
        <Field
          label={`Fee APR · ${feeAprAvg?.windowDays ?? pool.days.length}d avg`}
          value={feeAprAvg?.pct !== undefined ? `${feeAprAvg.pct.toFixed(2)}%` : "—"}
        />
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
                  <td className="num p-3 text-right text-muted">{fmtDayTvl(d.tvlUsd)}</td>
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
