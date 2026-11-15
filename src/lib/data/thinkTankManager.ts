import { readFileSync } from "node:fs";
import { join } from "node:path";
import { THINK_TANK_REVALIDATE_SECONDS } from "@config/thinkTank";
import { findBySlug, offerBlocker, parseManagerTemplate, strategySlug, type TemplateOutcome } from "@/lib/strategyTemplate";
import { fetchArchived, getShelf, type ShelfResult, type ShelfStrategy } from "./thinkTank";

// Server side of task_225: one strategy by its slug, and its manager.json read and checked. The page
// /strategies/<slug> and /api/strategies/<slug> both come through here, so the button on the page and
// the wizard it opens can never disagree about the pool.

// Under NEXT_PUBLIC_E2E=1 (the visual suite) the templates are the real files saved next to the shelf
// fixture, one per strategy, named by slug.
const FIXTURES = join(process.cwd(), "src", "lib", "data", "__fixtures__", "think-tank-managers");

function e2eTemplate(s: ShelfStrategy): unknown {
  if (process.env.NEXT_PUBLIC_E2E !== "1") return undefined;
  try {
    return JSON.parse(readFileSync(join(FIXTURES, `${strategySlug(s.id)}.json`), "utf8"));
  } catch {
    return null;
  }
}

export type TemplateFetchOptions = { fetchImpl?: typeof fetch; timeoutMs?: number; now?: number };

/** The strategy's template, or why it is not offered. Never throws. */
export async function getStrategyTemplate(s: ShelfStrategy, opts: TemplateFetchOptions = {}): Promise<TemplateOutcome> {
  const { fetchImpl = fetch, timeoutMs = 5_000, now = Date.now() } = opts;
  const blocked = offerBlocker(s, now);
  if (blocked) return { ok: false, reason: blocked };

  const fixture = e2eTemplate(s);
  if (fixture !== undefined) {
    return fixture === null ? { ok: false, reason: "No fixture template." } : parseManagerTemplate(fixture, s);
  }
  try {
    const res = await fetchImpl(s.links.manager_template as string, {
      signal: AbortSignal.timeout(timeoutMs),
      next: { revalidate: THINK_TANK_REVALIDATE_SECONDS },
    } as RequestInit);
    if (!res.ok) return { ok: false, reason: `The factory's manager template did not load (HTTP ${res.status}).` };
    return parseManagerTemplate(await res.json(), s);
  } catch {
    return { ok: false, reason: "The factory's manager template did not load." };
  }
}

export type StrategyBySlug = { shelf: ShelfResult; strategy: ShelfStrategy | undefined };

/** The shelf and the strategy at /strategies/<slug> — undefined when the shelf is hidden or has none. */
export async function getStrategyBySlug(slug: string): Promise<StrategyBySlug> {
  const shelf = await getShelf();
  const strategy = shelf.fresh === "hidden" ? undefined : findBySlug(shelf.strategies, slug);
  if (strategy) return { shelf, strategy };
  // task_266: a strategy the factory retired is gone from the shelf, but owners bound to it and links to
  // it are not — show it from the catalogue's archive, marked, never offered (offerBlocker).
  return { shelf, strategy: findBySlug(await fetchArchived(), slug) };
}
