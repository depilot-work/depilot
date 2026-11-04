import type { MetadataRoute } from "next";
import { AGENTS_URL, SITE_URL } from "@config/app";

// When each page's CONTENT last changed — not the time of the request. A `lastmod` that equals "now" on
// every fetch tells a crawler nothing, and Google stops trusting it (SEO report 2026-10-14). Bump the
// date in the same commit that changes the page.
const CONTENT_UPDATED = {
  landing: "2026-11-04",
  agents: "2026-10-14",
  llms: "2026-10-14",
  strategies: "2026-11-04",
} as const;

// Only the public landing is indexable; per-user app routes are noindex (see their segment layouts).
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, lastModified: CONTENT_UPDATED.landing, changeFrequency: "weekly", priority: 1 },
    // The agent page carries its own canonical, without which the root layout's would point every
    // route at "/" and this one would never be indexed at all.
    { url: AGENTS_URL, lastModified: CONTENT_UPDATED.agents, changeFrequency: "monthly", priority: 0.8 },
    // The Think Tank shelf (task_223). Its tiles change every few minutes; the page — what it is and
    // which fields it shows — is what lastmod dates.
    { url: `${SITE_URL}/strategies`, lastModified: CONTENT_UPDATED.strategies, changeFrequency: "daily", priority: 0.7 },
    // The plain-text briefs agents read first (llmstxt.org). Listed so a crawler that only follows the
    // sitemap finds them too.
    { url: `${SITE_URL}/llms.txt`, lastModified: CONTENT_UPDATED.llms, changeFrequency: "monthly", priority: 0.6 },
    { url: `${SITE_URL}/llms-full.txt`, lastModified: CONTENT_UPDATED.llms, changeFrequency: "monthly", priority: 0.5 },
  ];
}
