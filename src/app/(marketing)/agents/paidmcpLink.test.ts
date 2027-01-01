import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { organizationSchema } from "@/components/seo/JsonLd";

// task_335: /agents links to the PaidMCP card and shows its badge as a fixed-size static <img>
// (no CLS, no referrer, lazy), as a plain editorial link like the Glama one (no rel, same tab).
const source = readFileSync(resolve(__dirname, "page.tsx"), "utf8");
const CARD = "https://paidmcp.dev/mcp/depilot";
const BADGE = "https://paidmcp.dev/badge/depilot.svg?size=standard";

describe("/agents PaidMCP link and badge", () => {
  it("links to the PaidMCP card and its standard badge only", () => {
    const urls = [...new Set(source.match(/https:\/\/paidmcp\.dev[^"'`<> ]*/g) ?? [])].sort();
    expect(urls).toEqual([BADGE, CARD].sort());
    expect(source).toContain("href={PAIDMCP_URL}");
  });

  it("renders the badge with fixed dimensions, lazy, without referrer", () => {
    const img = source.match(/<img\s+src=\{PAIDMCP_BADGE_URL\}[\s\S]*?\/>/)?.[0] ?? "";
    expect(img).toContain("width={239}");
    expect(img).toContain("height={40}");
    expect(img).toContain('loading="lazy"');
    expect(img).toContain('decoding="async"');
    expect(img).toContain('referrerPolicy="no-referrer"');
    expect(img).toContain('alt="Listed on PaidMCP"');
    expect(img).not.toMatch(/fetchpriority|fetchPriority/);
  });

  it("the PaidMCP anchors carry no rel and no target", () => {
    const anchors = source.match(/<a\s+href=\{PAIDMCP_URL\}[^>]*>/g) ?? [];
    expect(anchors.length).toBe(2);
    for (const a of anchors) {
      expect(a).not.toMatch(/\brel=/);
      expect(a).not.toMatch(/\btarget=/);
    }
  });

  it("Organization sameAs includes the PaidMCP card", () => {
    expect(organizationSchema().sameAs).toContain(CARD);
  });
});
