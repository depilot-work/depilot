import { describe, it, expect } from "vitest";
import nextConfig from "../../next.config.mjs";

type Rule = { source: string; headers: { key: string; value: string }[] };
const rules = async (): Promise<Rule[]> => (await nextConfig.headers!()) as Rule[];
const header = (r: Rule | undefined, key: string) => r?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

// task_159: no site may frame the transaction screens, and the server stops announcing itself.
describe("next.config security headers", () => {
  it("forbids framing on every path", async () => {
    const all = (await rules()).find((r) => r.source === "/:path*");
    expect(header(all, "Content-Security-Policy")).toBe("frame-ancestors 'none'");
    expect(header(all, "X-Frame-Options")).toBe("DENY");
    expect(header(all, "X-Content-Type-Options")).toBe("nosniff");
    expect(header(all, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    // HSTS is deliberately not set (owner's decision of 2026-09-17).
    expect(header(all, "Strict-Transport-Security")).toBeUndefined();
  });

  it("keeps the agent-skill artifacts' own cache and CORS rules", async () => {
    const r = await rules();
    expect(header(r.find((x) => x.source === "/skills/:file*"), "Cache-Control")).toBe("public, max-age=300");
    const index = r.find((x) => x.source === "/.well-known/agent-skills/index.json");
    expect(header(index, "Cache-Control")).toBe("no-cache");
    expect(header(index, "Access-Control-Allow-Origin")).toBe("*");
  });

  it("serves the x402 discovery documents as public JSON (task_302)", async () => {
    const r = await rules();
    const wk = r.find((x) => x.source === "/.well-known/:doc(x402|x402\\.json)");
    expect(header(wk, "Content-Type")).toBe("application/json; charset=utf-8");
    expect(header(wk, "Access-Control-Allow-Origin")).toBe("*");
    expect(header(r.find((x) => x.source === "/openapi.json"), "Access-Control-Allow-Origin")).toBe("*");
  });

  it("does not send x-powered-by", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
