// App branding (Depilot, formerly unisafe by Envelop; renamed 2026-12, task_310). Single source of truth for name, tagline, version, and SEO copy.
export const APP_NAME = "Depilot";
export const APP_TAGLINE = "Keep your stable safe & earn with Uniswap";
export const APP_VERSION = "0.6.0"; // keep in sync with package.json
export const ENVELOP_URL = "https://envelop.is";
// Who operates Depilot (the owner's decision, 2026-12-27): named in the footer, Terms and Privacy.
export const OPERATOR_NAME = "iber.dev";
export const OPERATOR_URL = "https://iber.dev";
export const CONTACT_EMAIL = "hello@depilot.work";
export const GITHUB_URL = "https://github.com/depilot-work/contracts";
// The agent skill + MCP operator server live in the frontend repo (mcp/), so they can never drift from
// the planner math and ABIs the app itself uses. Same URL as mcp/package.json's `homepage`.
export const MCP_DOCS_URL = "https://github.com/depilot-work/depilot/tree/master/mcp";

// Google Tag Manager container id (public, baked into the client bundle). Undefined in dev/preview
// without the env var → analytics stays off (see src/lib/analytics.ts + layout GoogleTagManager).
export const GTM_ID = process.env.NEXT_PUBLIC_GTM_ID;

// Canonical production origin (override per-env). Used for metadataBase, canonical, OG, sitemap, robots.
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://depilot.work";
// The wallet app's own origin (task_309): marketing links to it absolutely, so a click never takes the
// extra hop through the site host's redirect.
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.depilot.work";
// The host the product had before the rebrand. Machine paths keep answering there for good.
export const LEGACY_SITE_URL = "https://unisafe.envelop.is";

// Base App (Coinbase) association id. Rendered as <meta name="base:app_id"> in the root layout —
// that tag is how the Base App recognises this origin as a registered mini app; it must be present
// on the HTML the crawler fetches, so it lives in the root metadata and not in a client component.
export const BASE_APP_ID = "6a7acf6d547e633806294085";

// Agent-skill distribution, generated into public/ by scripts/gen-agent-dist.mjs (npm run prebuild).
// The marketplace catalog is a copy of the repo-root .claude-plugin/marketplace.json, so a branded
// `/plugin marketplace add <this url>` resolves to the same git-subdir source as adding the repo itself.
// The zip is for the clients that can only take a manual upload (claude.ai). `npx skills add` takes the
// bare site URL and finds the skill through /.well-known/agent-skills/index.json — current `skills`
// versions refuse a direct zip URL (task_127). mcp/skill.check.ts asserts these against what the
// generator actually writes.
export const PLUGIN_MARKETPLACE_URL = `${SITE_URL}/.claude-plugin/marketplace.json`;
export const SKILL_ZIP_URL = `${SITE_URL}/skills/envelop-mcp-lp-latest.zip`;
export const SKILL_INSTALL = `npx skills add ${SITE_URL}`;
export const SKILL_UPDATE = "npx skills update envelop-mcp-lp";
// Claude Code, from the shell: refresh the catalog, then the plugin (there is no in-session `/plugin update
// <name>` — in a session it is "Update now" in the /plugin panel). Without the first step `update` compares
// against the catalog cached at install time and reports nothing new. An open session then needs
// /reload-plugins. Claude Code never auto-updates a third-party marketplace unless the user enables it
// (task_131).
export const PLUGIN_UPDATE = "claude plugin marketplace update depilot\nclaude plugin update depilot@depilot";

// The hosted read/strategy MCP server. Deliberately NOT rendered as a link anywhere: it speaks
// JSON-RPC over POST and answers a browser GET with 406, so a click would show a person an error.
// It goes on the page as copyable text, which is also the form an agent quotes back.
export const MCP_HTTP_URL = `${SITE_URL}/mcp`;
export const AGENTS_URL = `${SITE_URL}/agents`;
// The hosted server's entry in the official MCP Registry (task_173), published by the CI job
// `mcp-registry` from insight/server.json. The registry has no web page per server; this API URL is
// the canonical, stable address of the record (always the latest version).
export const MCP_REGISTRY_NAME = "work.depilot/mcp";
export const MCP_REGISTRY_URL =
  "https://registry.modelcontextprotocol.io/v0.1/servers/work.depilot%2Fmcp/versions/latest";

// One-paragraph product description (≤ ~160 chars sweet spot) — used for <meta description>, OG, JSON-LD.
export const APP_DESCRIPTION =
  "Depilot is an NFT-owned vault that keeps your stablecoins safe and earns fees you can compound on " +
  "Uniswap v4 — USDC, USDT and DAI in stable pools, or any v4 pair with a Volatile manager. " +
  "Ethereum, Unichain, Arbitrum, Base. Withdraw anytime.";

// Short SEO summary for cards/social previews.
export const APP_SUMMARY =
  "Keep stablecoins safe and earn fees you compound in one transaction on Uniswap v4 — or run any v4 pair with a Volatile manager.";

export const APP_KEYWORDS = [
  "stablecoin liquidity",
  "Uniswap v4",
  "stable LP manager",
  "compounding stablecoin yield",
  "NFT vault",
  "USDC",
  "USDT",
  "DAI",
  "stablecoin yield",
  "Ethereum",
  "Unichain",
  "Arbitrum",
  "Base",
  "Envelop",
  // The Volatile product: the landing sells it now, so the semantics should reach it too. Kept as an
  // addition — the stablecoin terms above are what the site already ranks on.
  "volatile LP manager",
  "Uniswap v4 liquidity manager",
  "ETH/USDC liquidity",
  "WBTC",
  "concentrated liquidity ranges",
  "non-custodial LP vault",
  // What the landing now also explains at length: how the fee APR is computed, and that an AI agent
  // can hold a bounded operator role. Both are things people search for in those words.
  "Uniswap v4 fee APR",
  "AI agent liquidity management",
  "MCP server for DeFi",
];

// External/social links (truthful only). sameAs for JSON-LD / footer linking.
export const SOCIAL_LINKS: { label: string; url: string }[] = [
  { label: "Envelop", url: ENVELOP_URL },
  { label: "GitHub", url: GITHUB_URL },
];
