import type { Metadata } from "next";
import Link from "next/link";
import { StrategyDetails } from "@/components/strategies/StrategyDetails";
import { StrategyFilters } from "@/components/strategies/StrategyFilters";
import { StrategyModeView } from "@/components/strategies/StrategyModeView";
import { StrategyTile } from "@/components/strategies/StrategyTile";
import { ModeSwitch } from "@/components/ModeSwitch";
import { compareStrategies, getShelf } from "@/lib/data/thinkTank";
import { chainName, facets, stageName, strategyAnchor } from "@/lib/strategyView";
import { strategySlug } from "@/lib/strategyTemplate";
import { SITE_URL } from "@config/app";

// The Envelop Think Tank shelf, whole (task_223, stage 1 of the integration): every strategy the factory has
// released, as server-rendered tiles with their playbook and metrics underneath. Each tile leads to the
// strategy's own page, /strategies/<slug>, where "Use this strategy" starts a manager (task_225). The canonical is required: the root layout's would point this page at "/".
export const metadata: Metadata = {
  title: "Uniswap v4 LP strategies tested by Envelop Think Tank",
  description:
    "Concentrated-liquidity strategies for Uniswap v4 pools, backtested on held-out history and run on paper for 30 days against live pools. Fee APR, return vs HODL and the full playbook, net of costs.",
  alternates: { canonical: "/strategies" },
  openGraph: {
    type: "website",
    url: `${SITE_URL}/strategies`,
    title: "Uniswap v4 LP strategies tested by Envelop Think Tank — unisafe",
    description: "Paper-traded concentrated-liquidity strategies with their playbooks, net of costs.",
  },
};

// = THINK_TANK_REVALIDATE_SECONDS. A literal because Next reads segment config statically. Set on the
// page, not only on the fetch: a fetch that throws at build time records no lifetime, and the page
// would then stay as built — without strategies — until the next deploy.
export const revalidate = 300;

export default async function StrategiesPage() {
  const shelf = await getShelf();
  const visible = shelf.fresh !== "hidden" && shelf.strategies.length > 0;
  const strategies = visible ? [...shelf.strategies].sort(compareStrategies) : [];
  const f = facets(strategies);
  const staleHours = shelf.fresh === "stale" ? (shelf.ageHours ?? undefined) : undefined;

  return (
    <div className="space-y-8">
      <section className="max-w-[760px]">
        <div className="mb-3 text-[11px] font-bold uppercase tracking-[.12em] text-accent">Strategies</div>
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-[-.01em] sm:text-[34px]">
          LP strategies tested by Envelop Think Tank
        </h1>
        <p className="mt-3 text-[14px] leading-relaxed text-tx2">
          Envelop Think Tank is a factory of AI agents that searches for concentrated-liquidity strategies on Uniswap&nbsp;v4
          pools and tries to break them. A strategy is first backtested on history it was not tuned on; one that
          survives goes to <strong className="text-tx">paper</strong> — 30 days of a simulated position run against the
          live pool, with real prices, real fees and the cost of every rebalance. Only then is it released.
        </p>
        <p className="mt-2.5 text-[14px] leading-relaxed text-tx2">
          Every figure here is <strong className="text-tx">net of costs</strong> — gas, slippage and the exit — and
          before unisafe&apos;s share of earned fees. Fee APR is the fees of the paper days, annualised; before day 7
          it is marked early.
        </p>
        <div className="mt-4 rounded-[13px] border border-warn/30 bg-warn/[.06] px-4 py-3 text-[12.5px] leading-relaxed text-tx2">
          <strong className="text-warn">Not a promise.</strong> Past and paper returns do not guarantee future ones.
          The factory does not trade and does not hold or manage your funds — your Manager, and whoever you let
          operate it, does.
        </div>
      </section>

      {visible ? (
        <section aria-label="All strategies">
          {staleHours !== undefined && (
            <p className="mb-3 text-[12.5px] text-warn">
              The factory&apos;s feed has not updated for {staleHours} h; the figures below are from then.
            </p>
          )}
          <StrategyModeView>
            <StrategyFilters
              aside={<ModeSwitch />}
              items={strategies.map((s) => ({ chain: String(s.chain_id), type: s.manager_type, stage: s.stage.name }))}
              groups={[
                { key: "chain", label: "Network", options: f.chains.map((id) => ({ value: String(id), label: chainName(id) })) },
                {
                  key: "type",
                  label: "Manager",
                  options: f.types.map((t) => ({ value: t, label: t === "stable" ? "Stable" : "Volatile" })),
                },
                { key: "stage", label: "Stage", options: f.stages.map((s) => ({ value: s, label: stageName(s) })) },
              ]}
            >
              {/* Lite: the landing's tile, four across, one height. Advanced: the full card with the
                  playbook and metrics, three across; a card that opens its details grows alone. */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 group-data-[mode=advanced]/mode:items-start lg:group-data-[mode=advanced]/mode:grid-cols-3">
                {strategies.map((s) => (
                  <div
                    key={s.id}
                    id={strategyAnchor(s.id)}
                    className="flex scroll-mt-24"
                    data-strategy={s.id}
                    data-chain={s.chain_id}
                    data-type={s.manager_type}
                    data-stage={s.stage.name}
                  >
                    <Link
                      href={`/strategies/${strategySlug(s.id)}`}
                      className="group flex min-w-0 flex-1 group-data-[mode=advanced]/mode:hidden"
                    >
                      <StrategyTile s={s} staleHours={staleHours} className="min-w-0 flex-1 transition group-hover:border-accent-line" />
                    </Link>
                    <StrategyTile
                      s={s}
                      variant="advanced"
                      heading
                      href={`/strategies/${strategySlug(s.id)}`}
                      staleHours={staleHours}
                      className="hidden min-w-0 flex-1 group-data-[mode=advanced]/mode:flex"
                    >
                      <StrategyDetails s={s} href={`/strategies/${strategySlug(s.id)}`} />
                    </StrategyTile>
                  </div>
                ))}
              </div>
            </StrategyFilters>
          </StrategyModeView>
        </section>
      ) : (
        <section className="rounded-[16px] border border-line bg-s1 px-5 py-6">
          <div className="text-[15px] font-semibold">The strategy list is not available right now</div>
          <p className="mt-1.5 max-w-[620px] text-[13px] leading-relaxed text-tx2">
            We could not get a recent list from Envelop Think Tank. The catalogue itself is public and shows every
            strategy with its full history.
          </p>
          <a
            href={shelf.catalogUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary mt-4 inline-flex"
          >
            Open the Envelop Think Tank catalogue
          </a>
        </section>
      )}

      <p className="text-[13px] text-tx2">
        Want to run one? Open it and press <strong className="text-tx">Use this strategy</strong>: unisafe creates a
        manager on the strategy&apos;s pool, and you fund it.{" "}
        <a href={shelf.catalogUrl} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
          Envelop Think Tank catalogue →
        </a>
      </p>
    </div>
  );
}
