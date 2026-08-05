import type { MetadataRoute } from "next";
import { SITE_URL } from "@config/app";

// Per-user app surfaces (managers/pools/positions) and the API proxy carry no indexable content —
// keep them out of crawls; the public landing (/) is open to everyone, including AI crawlers.
// `/charts` is the E2E-only chart fixture gallery — it 404s unless NEXT_PUBLIC_E2E=1, but listing it
// costs nothing and means a build that ever ships with the flag on still keeps it out of crawls.
// `/create` is gone (it redirects to /app now). `/app` is deliberately NOT listed: it carries a
// noindex header of its own, and disallowing it would stop a crawler ever reading that.
const DISALLOW = ["/api/", "/manager/", "/pool/", "/position/", "/charts"];

// Explicitly welcome major AI crawlers on the public content (so they're never blocked by default).
const AI_BOTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "anthropic-ai",
  "Claude-Web",
  "PerplexityBot",
  "Google-Extended",
  "Applebot-Extended",
  "CCBot",
  "Bytespider",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: DISALLOW },
      ...AI_BOTS.map((userAgent) => ({ userAgent, allow: "/", disallow: DISALLOW })),
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
