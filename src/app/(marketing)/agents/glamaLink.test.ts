import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { MCP_REGISTRY_NAME } from "@config/app";

// task_321: awesome-remote-mcp-servers merges only when /agents links to the same Glama card as the entry,
// and that card follows the Registry name. The page must not point at the pre-rebrand card.
const source = readFileSync(resolve(__dirname, "page.tsx"), "utf8");

describe("/agents Glama link", () => {
  it("links to the Glama card of the current Registry name", () => {
    const expected = `https://glama.ai/mcp/connectors/${MCP_REGISTRY_NAME}`;
    const urls = source.match(/https:\/\/glama\.ai[^"'`<> ]*/g) ?? [];
    expect(urls).toEqual([expected]);
    expect(source).toContain(`glama.ai/mcp/connectors/${MCP_REGISTRY_NAME}\n`);
    expect(source).not.toContain("glama.ai/mcp/connectors/is.envelop.unisafe");
  });
});
