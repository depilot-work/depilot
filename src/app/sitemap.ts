import type { MetadataRoute } from "next";
import { SITE_URL } from "@config/app";

// Only the public landing is indexable; per-user app routes are noindex (see their segment layouts).
export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: `${SITE_URL}/`, lastModified: new Date(), changeFrequency: "weekly", priority: 1 }];
}
