import type { MetadataRoute } from "next";
import { SITE_URL } from "@config/app";

// Per-user app surfaces (managers/pools/positions/create) and the API proxy carry no indexable
// content — keep them out of crawls; the public landing (/) is open to everyone, including AI crawlers.
const DISALLOW = ["/api/", "/create", "/manager/", "/pool/", "/position/"];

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
