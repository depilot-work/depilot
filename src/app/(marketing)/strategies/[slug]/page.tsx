import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FeeApr, PoolLine } from "@/components/strategies/StrategyTile";
import { StrategyMetrics } from "@/components/strategies/StrategyDetails";
import { StrategyRangeBar } from "@/components/strategies/StrategyRangeBar";
import { TokenGlyphStack } from "@/components/ui/TokenGlyph";
import { getStrategyBySlug, getStrategyTemplate } from "@/lib/data/thinkTankManager";
import { pickRelated, type ShelfStrategy } from "@/lib/data/thinkTank";
import { strategySlug, type StrategyTemplate, type TemplateOutcome } from "@/lib/strategyTemplate";
import { chainName, feeLabel, signedPct, stageLabel } from "@/lib/strategyView";
import { SITE_URL } from "@config/app";

// One Envelop Think Tank strategy (task_225, stage 2 of the integration): the playbook, the paper and
// backtest figures, and "Use this strategy" — which opens the create wizard on /app with the strategy's
// pools, read from its manager.json and checked here on the server (src/lib/strategyTemplate.ts).
//
// Server-rendered like /strategies, so the playbook is real HTML for crawlers and agents. Rendered on
// first request and kept for `revalidate` (no generateStaticParams list: the shelf changes without a deploy).

// = THINK_TANK_REVALIDATE_SECONDS; a literal because Next reads segment config statically.
export const revalidate = 300;

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [];
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug } = await props.params;
  const { strategy: s } = await getStrategyBySlug(slug);
  if (!s) return { title: "Strategy not found", robots: { index: false } };
  const where = `${s.pair}${s.fee !== null ? ` ${feeLabel(s.fee)}` : ""} on ${chainName(s.chain_id)}`;
  const description = `${where}, Uniswap v4. ${s.summary || s.title} Paper-traded by Envelop Think Tank, net of costs.`.slice(0, 300);
  return {
    title: `${s.title} — ${where}`,
    description,
    alternates: { canonical: `/strategies/${slug}` },
    ...(s.archived ? { robots: { index: false } } : {}),
    openGraph: { type: "article", url: `${SITE_URL}/strategies/${slug}`, title: `${s.title} — Depilot`, description },
  };
}

export default async function StrategyPage(props: Props) {
  const { slug } = await props.params;
  const { shelf, strategy: s } = await getStrategyBySlug(slug);
  if (!s) notFound();
  const outcome = await getStrategyTemplate(s);
  const p = s.paper;
  const staleHours = shelf.fresh === "stale" ? shelf.ageHours : null;
  // task_306: server-rendered links to other published strategies — same pair first, then same network.
  const related = shelf.fresh === "hidden" ? [] : pickRelated(s, shelf.strategies);

  return (
    <div className="space-y-6" data-strategy={s.id}>
      <Link href="/strategies" className="inline-block text-[12.5px] text-tx2 underline underline-offset-4 hover:text-tx">
        ← All strategies
      </Link>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <article className="min-w-0 space-y-6">
          <header className="rounded-[18px] border border-line bg-s1 px-5 py-5">
            <PoolLine s={s} size={30} />
            {s.archived ? (
              <span className="mt-3.5 inline-block rounded-full border border-warn/40 bg-warn/[.08] px-2 py-0.5 text-[10.5px] font-semibold text-warn">
                Archived
              </span>
            ) : (
              <span className="mt-3.5 inline-block rounded-full border border-accent-line bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold text-accent">
                {stageLabel(s)}
              </span>
            )}
            <h1 className="mt-2 font-display text-[24px] font-semibold leading-tight tracking-[-.01em] sm:text-[28px]">{s.title}</h1>
            {s.summary && <p className="mt-2 text-[13.5px] leading-relaxed text-tx2">{s.summary}</p>}
            <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
              <FeeApr s={s} size="lg" />
              <div className="text-right text-[12px] leading-relaxed">
                <div>
                  <span className="text-tx3">Return </span>
                  <span className="num text-tx">{signedPct(p?.return_pct)}</span>
                </div>
                <div>
                  <span className="text-tx3">HODL </span>
                  <span className="num text-tx2">{signedPct(p?.hodl_return_pct)}</span>
                </div>
              </div>
            </div>
            <StrategyRangeBar paper={p} />
            {s.archived && <ArchivedNotice note={s.archived} />}
            {p?.verdict === "stop" && (
              <div className="mt-3 text-[12px] font-semibold text-danger">The factory has stopped this paper run</div>
            )}
            {/* On a phone the aside lands under the playbook; the button must not be a long scroll away. */}
            {outcome.ok && (
              <Link
                href={`/app?strategy=${outcome.template.slug}`}
                prefetch={false}
                className="btn-accent mt-4 flex w-full justify-center lg:hidden"
              >
                Use this strategy
              </Link>
            )}
            {staleHours !== null && (
              <div className="mt-3 text-[11.5px] text-warn">The factory&apos;s feed has not updated for {staleHours} h; figures are from then.</div>
            )}
          </header>

          {s.playbook.length > 0 && (
            <section aria-labelledby="playbook" className="rounded-[18px] border border-line bg-s1 px-5 py-5">
              <h2 id="playbook" className="font-display text-[17px] font-semibold">Playbook</h2>
              <p className="mt-1 text-[12.5px] text-tx3">What the strategy does, in the factory&apos;s words.</p>
              <ol className="mt-3.5 space-y-3 text-[13px] leading-relaxed">
                {s.playbook.map((step, i) => (
                  <li key={i} className="grid gap-0.5 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4">
                    <span className="font-semibold text-tx">{step.when}</span>
                    <span className="text-tx2">{step.do}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <section aria-labelledby="metrics" className="rounded-[18px] border border-line bg-s1 px-5 py-5">
            <h2 id="metrics" className="font-display text-[17px] font-semibold">Metrics</h2>
            <div className="max-w-[560px] text-[12.5px]">
              <StrategyMetrics s={s} playbook={false} />
            </div>
          </section>
        </article>

        <aside className="space-y-4 lg:sticky lg:top-24">
          <UsePanel s={s} outcome={outcome} />
          <div className="rounded-[13px] border border-warn/30 bg-warn/[.06] px-4 py-3 text-[12px] leading-relaxed text-tx2">
            <strong className="text-warn">Not a promise.</strong> Past and paper returns do not guarantee future ones.
            The factory does not trade and does not hold your funds — your Manager, and whoever you let operate it, does.
          </div>
        </aside>
      </div>

      {related.length > 0 && (
        <nav aria-labelledby="related" className="rounded-[18px] border border-line bg-s1 px-5 py-5" data-testid="related-strategies">
          <h2 id="related" className="font-display text-[17px] font-semibold">Related strategies</h2>
          <ul className="mt-3 space-y-1.5 text-[13px]">
            {related.map((r) => (
              <li key={r.id}>
                <Link href={`/strategies/${strategySlug(r.id)}`} className="text-accent underline underline-offset-2">
                  {r.title}
                </Link>
                <span className="text-tx3">
                  {" "}
                  · {r.pair} on {chainName(r.chain_id)}
                </span>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}

function ArchivedNotice({ note }: { note: NonNullable<ShelfStrategy["archived"]> }) {
  const when = note.at ? new Date(note.at).toISOString().slice(0, 10) : null;
  return (
    <div className="mt-3 rounded-[11px] border border-warn/30 bg-warn/[.06] px-3 py-2.5 text-[12.5px] leading-relaxed text-tx2" data-testid="strategy-archived">
      <strong className="text-warn">Archived by Envelop Think Tank{when ? ` on ${when}` : ""}.</strong>{" "}
      {note.detail ?? "The factory retired this strategy."} It is no longer offered for new managers. A manager already
      following it keeps its positions; decide yourself whether to keep the playbook or change it.
    </div>
  );
}

function UsePanel({ s, outcome }: { s: ShelfStrategy; outcome: TemplateOutcome }) {
  return (
    <section aria-labelledby="use" className="rounded-[18px] border border-accent-line bg-s1 px-5 py-5">
      <h2 id="use" className="font-display text-[17px] font-semibold">Use this strategy</h2>
      {outcome.ok ? (
        <TemplateSummary t={outcome.template} />
      ) : (
        <p className="mt-2 text-[12.5px] leading-relaxed text-tx2" data-testid="use-unavailable">
          Not available to start from Depilot right now. {outcome.reason}
        </p>
      )}
      {outcome.ok ? (
        <Link href={`/app?strategy=${outcome.template.slug}`} prefetch={false} className="btn-accent mt-4 flex w-full justify-center" data-testid="use-strategy">
          Use this strategy
        </Link>
      ) : (
        s.links.card && (
          <a href={s.links.card} target="_blank" rel="noopener noreferrer" className="btn-secondary mt-4 flex w-full justify-center">
            Open in the catalogue
          </a>
        )
      )}
    </section>
  );
}

function TemplateSummary({ t }: { t: StrategyTemplate }) {
  return (
    <>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-tx2">
        Creates a {t.product === "stable" ? "Stable" : "Volatile"} manager on {chainName(t.chainId)} with the strategy&apos;s
        pool{t.pools.length > 1 ? "s" : ""}. You own it; you fund it and place the liquidity after.
      </p>
      <ul className="mt-3 space-y-1.5">
        {t.pools.map((p) => (
          <li key={p.poolId} className="flex items-center gap-2 rounded-[11px] border border-line bg-bg px-3 py-2 text-[12.5px]">
            <TokenGlyphStack
              tokens={[
                { address: p.key.currency0, symbol: p.symbol0 },
                { address: p.key.currency1, symbol: p.symbol1 },
              ]}
              chainId={t.chainId}
              size={20}
            />
            <span className="font-semibold">
              {p.symbol0}/{p.symbol1}
            </span>
            <span className="num text-[11px] text-tx3">{feeLabel(p.key.fee)}</span>
            {p.widthTicks !== null && <span className="num ml-auto text-[11px] text-tx3">~{p.widthTicks} ticks wide</span>}
          </li>
        ))}
      </ul>
      <dl className="mt-3 space-y-1.5 text-[12px]">
        <div className="flex justify-between gap-3">
          <dt className="text-tx3">Price oracle</dt>
          <dd className="text-right text-tx">Connected at creation</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-tx3">Operator</dt>
          <dd className="text-right text-tx">
            {t.operator.required ? `Needed to ${t.operator.actions.join(", ") || "act"}` : "Not needed"}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-tx3">Range</dt>
          <dd className="text-right text-tx">Set on each placement</dd>
        </div>
      </dl>
    </>
  );
}
