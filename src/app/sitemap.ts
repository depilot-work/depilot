import type { MetadataRoute } from "next";
import { AGENTS_URL, SITE_URL } from "@config/app";

// Only the public landing is indexable; per-user app routes are noindex (see their segment layouts).
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, lastModified: new Date(), changeFrequency: "weekly", priority: 1 },
    // The agent page carries its own canonical, without which the root layout's would point every
    // route at "/" and this one would never be indexed at all.
    { url: AGENTS_URL, lastModified: new Date(), changeFrequency: "monthly", priority: 0.8 },
  ];
}
