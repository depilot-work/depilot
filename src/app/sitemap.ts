import type { MetadataRoute } from "next";
import { AGENTS_URL, SITE_URL } from "@config/app";
import { getShelf } from "@/lib/data/thinkTank";
import { strategySlug } from "@/lib/strategyTemplate";

// When each page's CONTENT last changed — not the time of the request. A `lastmod` that equals "now" on
// every fetch tells a crawler nothing, and Google stops trusting it (SEO report 2026-10-14). Bump the
// date in the same commit that changes the page.
const CONTENT_UPDATED = {
  landing: "2026-11-04",
  agents: "2026-11-25",
  privacy: "2026-11-25",
  terms: "2026-12-08",
  llms: "2026-10-14",
  strategies: "2026-12-09",
} as const;

// The strategy pages come and go with the factory's shelf, so the sitemap follows it (same lifetime).
export const revalidate = 300;

// Only the public landing is indexable; per-user app routes are noindex (see their segment layouts).
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // One page per released strategy (task_225). lastmod is the release: a new version is new content,
  // the hourly paper figures are not. An unreachable shelf lists none rather than failing the sitemap.
  const shelf = await getShelf();
  const strategies: MetadataRoute.Sitemap =
    shelf.fresh === "hidden"
      ? []
      : shelf.strategies.map((s) => ({
          url: `${SITE_URL}/strategies/${strategySlug(s.id)}`,
          ...(s.released_at ? { lastModified: s.released_at.slice(0, 10) } : {}),
          changeFrequency: "daily" as const,
          priority: 0.6,
        }));
  const shelfUpdated = [CONTENT_UPDATED.strategies, ...strategies.map((e) => String(e.lastModified ?? ""))]
    .filter(Boolean)
    .sort()
    .at(-1)!;
  return [
    { url: `${SITE_URL}/`, lastModified: CONTENT_UPDATED.landing, changeFrequency: "weekly", priority: 1 },
    // The agent page carries its own canonical, without which the root layout's would point every
    // route at "/" and this one would never be indexed at all.
    { url: AGENTS_URL, lastModified: CONTENT_UPDATED.agents, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}/privacy`, lastModified: CONTENT_UPDATED.privacy, changeFrequency: "yearly", priority: 0.3 },
    { url: `${SITE_URL}/terms`, lastModified: CONTENT_UPDATED.terms, changeFrequency: "yearly", priority: 0.3 },
    // The Think Tank shelf (task_223). Its tiles change every few minutes; the page — what it is and
    // which fields it shows — is what lastmod dates.
    // lastmod follows the newest strategy on it as well (task_288): a release changes what the page lists.
    { url: `${SITE_URL}/strategies`, lastModified: shelfUpdated, changeFrequency: "daily", priority: 0.7 },
    ...strategies,
    // The plain-text briefs agents read first (llmstxt.org). Listed so a crawler that only follows the
    // sitemap finds them too.
    { url: `${SITE_URL}/llms.txt`, lastModified: CONTENT_UPDATED.llms, changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/llms-full.txt`, lastModified: CONTENT_UPDATED.llms, changeFrequency: "monthly", priority: 0.5 },
  ];
}
