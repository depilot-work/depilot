import Link from "next/link";
import { getShelf, pickFeatured } from "@/lib/data/thinkTank";
import { strategySlug } from "@/lib/strategyTemplate";
import { StrategyTile } from "./StrategyTile";

// The landing row above the Hero (task_223): up to four strategies from the Envelop Think Tank shelf,
// one per network first (task_251, `pickFeatured`). Renders NOTHING when the feed is missing,
// unreadable, over a day old, or has no strategy worth showing — the landing then looks as it did
// before this row existed.
export async function FeaturedStrategies() {
  const shelf = await getShelf();
  if (shelf.fresh === "hidden") return null;
  const featured = pickFeatured(shelf.strategies, 4);
  if (featured.length === 0) return null;
  const staleHours = shelf.fresh === "stale" ? (shelf.ageHours ?? undefined) : undefined;

  return (
    // No heading elements in this row: it sits ABOVE the Hero, whose H1/H2 the site ranks on (task_053),
    // and an H2 before the H1 would reorder the outline crawlers read.
    // -mb-8: the landing spaces its sections 4rem apart; the row belongs to the Hero below it, so half that.
    <section aria-labelledby="strategies-row" className="-mb-8">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <div id="strategies-row" className="text-[11px] font-bold uppercase tracking-[.12em] text-accent">
          Strategies tested by Depilot Think Tank
        </div>
        <Link href="/strategies" className="shrink-0 text-[12.5px] text-tx2 underline underline-offset-4 hover:text-tx">
          All strategies →
        </Link>
      </div>
      {/* Phones: one row that scrolls sideways inside itself; the page never does. Grid rows stretch
          their items, and the Lite tile's lines are all single, so the tiles are one height. */}
      <div className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-1 sm:grid sm:grid-cols-2 sm:overflow-visible lg:grid-cols-4">
        {featured.map((s) => (
          <Link
            key={s.id}
            href={`/strategies/${strategySlug(s.id)}`}
            data-strategy={s.id}
            className="group flex w-[78%] shrink-0 snap-start rounded-[16px] sm:w-auto"
          >
            <StrategyTile s={s} staleHours={staleHours} className="min-w-0 flex-1 transition group-hover:border-accent-line" />
          </Link>
        ))}
      </div>
    </section>
  );
}
