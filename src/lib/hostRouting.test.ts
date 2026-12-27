import { describe, expect, it } from "vitest";
import { APP_HOST, DEPILOT_MARKETPLACE_PATH, LEGACY_HOST, LEGACY_SKILLS_INDEX_PATH, MARKETPLACE_PATH, SKILLS_INDEX_PATH, SITE_HOST, appTargetFor, decideHost, normalizeHost } from "./hostRouting";

describe("decideHost", () => {
  it("sends the old host's site pages to depilot.work with a 301", () => {
    expect(decideHost(LEGACY_HOST, "/", "?utm=x")).toEqual({ kind: "redirect", location: `https://${SITE_HOST}/?utm=x`, status: 301 });
    expect(decideHost(LEGACY_HOST, "/strategies/foo", "")).toEqual({
      kind: "redirect",
      location: `https://${SITE_HOST}/strategies/foo`,
      status: 301,
    });
  });

  it("serves the old host's wallet pages through /moved, which carries local settings over", () => {
    for (const p of ["/app", "/manager/8453/0xabc", "/pool/8453/0x1"]) {
      expect(decideHost(LEGACY_HOST, p, "")).toEqual({ kind: "rewrite", pathname: "/moved", noindex: true });
    }
  });

  it("keeps every machine path on the old host answering", () => {
    for (const p of ["/.well-known/mcp.json", "/.well-known/x402", "/api/pools/8453", "/openapi.json", "/llms.txt", "/skills/x.zip", "/robots.txt", "/sitemap.xml", "/icon.svg"]) {
      expect(decideHost(LEGACY_HOST, p, "")).toEqual({ kind: "next", noindex: false });
    }
  });

  it("serves the wallet app at the root of the app host, noindex", () => {
    expect(decideHost(APP_HOST, "/", "")).toEqual({ kind: "rewrite", pathname: "/app", noindex: true });
    expect(decideHost(APP_HOST, "/manager/8453/0xabc", "?tab=ops")).toEqual({ kind: "next", noindex: true });
    expect(decideHost(APP_HOST, "/api/pools/8453", "")).toEqual({ kind: "next", noindex: true });
  });

  it("sends indexable pages from the app host to the site", () => {
    expect(decideHost(APP_HOST, "/strategies/foo", "?x=1")).toEqual({
      kind: "redirect",
      location: `https://${SITE_HOST}/strategies/foo?x=1`,
      status: 308,
    });
    expect(decideHost(APP_HOST, "/agents", "")).toMatchObject({ kind: "redirect", location: `https://${SITE_HOST}/agents` });
  });

  it("sends wallet pages from the site to the app host, keeping path and query", () => {
    expect(decideHost(SITE_HOST, "/app", "")).toEqual({ kind: "redirect", location: `https://${APP_HOST}/`, status: 308 });
    expect(decideHost(SITE_HOST, "/manager/8453/0xabc/allocate", "?a=1")).toEqual({
      kind: "redirect",
      location: `https://${APP_HOST}/manager/8453/0xabc/allocate?a=1`,
      status: 308,
    });
    expect(decideHost(`www.${SITE_HOST}`, "/pool/8453/0x1", "")).toMatchObject({ kind: "redirect" });
  });

  it("never redirects site pages or machine documents on the site host", () => {
    for (const p of ["/", "/agents", "/strategies", "/.well-known/x402", "/openapi.json", "/llms.txt", "/api/relayer", "/application"]) {
      expect(decideHost(SITE_HOST, p, "")).toEqual({ kind: "next", noindex: false });
    }
  });
});

describe("normalizeHost", () => {
  it("drops port, case and forwarded lists", () => {
    expect(normalizeHost("App.Depilot.Work:443")).toBe(APP_HOST);
    expect(normalizeHost("depilot.work, proxy.internal")).toBe(SITE_HOST);
    expect(normalizeHost(null)).toBe("");
  });
});

describe("appTargetFor", () => {
  it("maps the old /app to the app host's root and keeps other paths", () => {
    expect(appTargetFor("/app", "")).toBe(`https://${APP_HOST}/`);
    expect(appTargetFor("/manager/8453/0xabc", "?t=1")).toBe(`https://${APP_HOST}/manager/8453/0xabc?t=1`);
  });
});

describe("the Claude Code catalog", () => {
  it("is `depilot` on the new hosts and stays `envelop` on the old one", () => {
    expect(decideHost(SITE_HOST, MARKETPLACE_PATH, "")).toEqual({ kind: "rewrite", pathname: DEPILOT_MARKETPLACE_PATH, noindex: false });
    expect(decideHost(APP_HOST, MARKETPLACE_PATH, "")).toEqual({ kind: "rewrite", pathname: DEPILOT_MARKETPLACE_PATH, noindex: true });
    expect(decideHost(LEGACY_HOST, MARKETPLACE_PATH, "")).toEqual({ kind: "next", noindex: false });
  });
});

describe("the agent-skills index", () => {
  it("lists the old skill id only on the old host", () => {
    expect(decideHost(LEGACY_HOST, SKILLS_INDEX_PATH, "")).toEqual({ kind: "rewrite", pathname: LEGACY_SKILLS_INDEX_PATH, noindex: false });
    expect(decideHost(SITE_HOST, SKILLS_INDEX_PATH, "")).toEqual({ kind: "next", noindex: false });
    expect(decideHost(APP_HOST, SKILLS_INDEX_PATH, "")).toEqual({ kind: "next", noindex: true });
  });
});
