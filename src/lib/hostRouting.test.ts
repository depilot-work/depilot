import { describe, expect, it } from "vitest";
import { APP_HOST, LEGACY_HOST, SITE_HOST, decideHost, normalizeHost } from "./hostRouting";

describe("decideHost", () => {
  it("leaves the old host exactly as it was", () => {
    for (const p of ["/", "/app", "/manager/8453/0xabc", "/agents", "/.well-known/mcp.json", "/api/pools/8453"]) {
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
