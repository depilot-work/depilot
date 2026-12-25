import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// task_308: the hosted server ranks a chain's hookless pools without a manager (top_pools, task_307);
// the hand-kept site texts must name it, and the read-only directory listing must stay at 5 tools.
const root = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("top_pools in site texts (task_308)", () => {
  it("/agents lists top_pools right before rank_pools, directory listing untouched", () => {
    const page = read("src/app/(marketing)/agents/page.tsx");
    const tools = page.slice(page.indexOf("const TOOLS = ["), page.indexOf("const DIRECTORY_URL"));
    expect(tools).toMatch(/\["top_pools", "[^"]*no manager needed\."\],\s*\n\s*\["rank_pools"/);
    const dir = page.slice(page.indexOf("const DIRECTORY_TOOL_LINES = ["), page.indexOf("export default"));
    expect(dir).not.toContain("top_pools");
    expect(dir.match(/^\s*\["/gm)).toHaveLength(5);
  });

  it("llms.txt names top_pools in AI agents and APR ranking without a manager in Links", () => {
    const text = read("public/llms.txt");
    const agents = text.split(/^## /m).find((s) => s.startsWith("AI agents")) ?? "";
    expect(agents).toContain("(top_pools)");
    expect(text).toMatch(/\[Hosted MCP server\][^\n]*pool APR ranking with or without a manager/);
  });

  it("llms-full.txt names top_pools in the hosted server paragraph", () => {
    const text = read("public/llms-full.txt");
    const para = text.split("\n").find((l) => l.startsWith("The hosted MCP server is the entry point")) ?? "";
    expect(para).toContain("top_pools");
    expect(para).toMatch(/no manager needed/);
  });
});
