import type { MetadataRoute } from "next";
import { SITE_URL } from "@config/app";

// Per-user app surfaces (managers/pools/positions) and the API proxy carry no indexable content —
// keep them out of crawls; the public landing (/) is open to everyone, including AI crawlers.
// `/charts` is the E2E-only chart fixture gallery — it 404s unless NEXT_PUBLIC_E2E=1, but listing it
// costs nothing and means a build that ever ships with the flag on still keeps it out of crawls.
// `/create` is gone (it redirects to /app now). `/app` is deliberately NOT listed: it carries a
// noindex header of its own, and disallowing it would stop a crawler ever reading that.
// `/mcp` and `/v2/` are the hosted read service's own surfaces — JSON-RPC and REST. A crawler that
// follows them gets a 405, a redirect or a 404 and files it as a broken page; agents reach them through the URL
// printed on the page and in llms.txt, and MCP clients do not read robots.txt at all.
const DISALLOW = ["/api/", "/v2/", "/mcp", "/manager/", "/pool/", "/position/", "/charts"];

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
