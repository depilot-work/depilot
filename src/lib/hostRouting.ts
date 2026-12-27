// Which host answers which page after the rebrand to Depilot (task_309).
//
// One Next app answers three public hosts:
// - depilot.work: the indexable site (landing, /agents, /strategies, legal pages) and every machine
//   document (/.well-known/*, /openapi.json, /llms.txt, /skills/*, /api/*). /mcp and /v2 never reach
//   Next: Traefik sends them to insight.
// - app.depilot.work: the wallet app (/, /manager/*, /pool/*). Kept on its own origin so marketing
//   scripts never share storage with the signing UI, and marked noindex as a whole host.
// - unisafe.envelop.is: the old host (task_310). Site pages get a 301 to depilot.work. Wallet pages are
//   served by /moved, which carries the visitor's local settings over to app.depilot.work (localStorage
//   does not cross origins) and then goes there. Machine paths (/.well-known, /api, /openapi.json,
//   /llms.txt, /skills, and /mcp and /v2 in insight) keep answering there for good: installed MCP
//   clients and x402 payers hold that URL.
//
// Pure function so it can be tested without a request; src/proxy.ts applies the decision.

export const SITE_HOST = "depilot.work";
export const APP_HOST = "app.depilot.work";
export const LEGACY_HOST = "unisafe.envelop.is";

export type HostDecision =
  | { kind: "next"; noindex: boolean }
  | { kind: "rewrite"; pathname: string; noindex: boolean }
  | { kind: "redirect"; location: string; status: 301 | 308 };

// The Claude Code catalog (task_316): the old host keeps `envelop`, the new hosts serve `depilot`.
export const MARKETPLACE_PATH = "/.claude-plugin/marketplace.json";
export const DEPILOT_MARKETPLACE_PATH = "/.claude-plugin/marketplace.depilot.json";
// The agent-skills index (task_322): the old host also lists the skill under its old id, envelop-mcp-lp.
export const SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.json";
export const LEGACY_SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.legacy.json";

// Wallet pages. On the site host they move to the app host; on the app host they are served.
const APP_PREFIXES = ["/app", "/manager/", "/pool/"];
// Indexable pages. On the app host they move to the site host.
const SITE_PAGES = ["/agents", "/strategies", "/privacy", "/terms"];

function matches(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : `${p}/`) || (p.endsWith("/") && pathname === p.slice(0, -1)));
}

export function normalizeHost(raw: string | null | undefined): string {
  return (raw ?? "").split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
}

export function decideHost(host: string, pathname: string, search: string): HostDecision {
  if ((host === APP_HOST || host === SITE_HOST || host === `www.${SITE_HOST}`) && pathname === MARKETPLACE_PATH) {
    return { kind: "rewrite", pathname: DEPILOT_MARKETPLACE_PATH, noindex: host === APP_HOST };
  }
  if (host === APP_HOST) {
    if (pathname === "/") return { kind: "rewrite", pathname: "/app", noindex: true };
    if (matches(pathname, SITE_PAGES)) {
      return { kind: "redirect", location: `https://${SITE_HOST}${pathname}${search}`, status: 308 };
    }
    return { kind: "next", noindex: true };
  }
  if (host === SITE_HOST || host === `www.${SITE_HOST}`) {
    if (pathname === "/app" || pathname === "/app/") {
      return { kind: "redirect", location: `https://${APP_HOST}/${search}`, status: 308 };
    }
    if (matches(pathname, APP_PREFIXES)) {
      return { kind: "redirect", location: `https://${APP_HOST}${pathname}${search}`, status: 308 };
    }
  }
  if (host === LEGACY_HOST) {
    if (pathname === SKILLS_INDEX_PATH) return { kind: "rewrite", pathname: LEGACY_SKILLS_INDEX_PATH, noindex: false };
    if (pathname === "/" || matches(pathname, SITE_PAGES)) {
      return { kind: "redirect", location: `https://${SITE_HOST}${pathname}${search}`, status: 301 };
    }
    if (matches(pathname, APP_PREFIXES)) return { kind: "rewrite", pathname: "/moved", noindex: true };
  }
  return { kind: "next", noindex: false };
}

// Where /moved sends a visitor who opened a wallet page on the old host.
export function appTargetFor(pathname: string, search: string): string {
  const path = pathname === "/app" || pathname === "/app/" ? "/" : pathname;
  return `https://${APP_HOST}${path}${search}`;
}

// localStorage keys that belong to this app, and so move with the visitor (task_310).
export const MIGRATED_KEY_PREFIXES = ["stablelp.", "unisafe."];
export const MIGRATE_HASH = "#dp-migrate=";
