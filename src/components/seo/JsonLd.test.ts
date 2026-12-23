import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { agentsGraphSchema, organizationSchema } from "./JsonLd";

const CLAUDE_DIRECTORY_URL = "https://claude.ai/directory/connectors/unisafe";

describe("agent-surface structured data (task_303)", () => {
  it("the hosted MCP node does not claim to be free, and says what is paid", () => {
    const graph = agentsGraphSchema()["@graph"] as Record<string, unknown>[];
    const node = graph.find((n) => typeof n["@id"] === "string" && (n["@id"] as string).endsWith("#mcp-http"));
    expect(node).toBeDefined();
    expect(node?.isAccessibleForFree).not.toBe(true);
    expect(node?.description).toMatch(/x402/);
    expect(node?.description).toMatch(/USDC/);
  });

  it("Organization carries alternate names and the directory and source listings", () => {
    const org = organizationSchema();
    expect(org.alternateName).toEqual(["unisafe by Envelop", "Envelop unisafe"]);
    expect(org.sameAs).toEqual(
      expect.arrayContaining([
        CLAUDE_DIRECTORY_URL,
        "https://github.com/dao-envelop/uniswap-v4-lp-mcp",
        "https://gitlab.com/envelop/protocol-v2/stablelp-ui",
      ]),
    );
  });

  it("llms.txt names the Claude directory connector in the AI agents section", () => {
    const text = readFileSync(resolve(__dirname, "../../../public/llms.txt"), "utf8");
    const section = text.split(/^## /m).find((s) => s.startsWith("AI agents"));
    expect(section).toContain(CLAUDE_DIRECTORY_URL);
    expect(section).toContain("/mcp/directory");
  });
});
