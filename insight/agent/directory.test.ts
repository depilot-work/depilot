import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DIRECTORY_EXCLUDED, forDirectory } from "./directory.js";
import { registerAgentTools, type AgentDeps } from "./tools.js";
import { registerRelayerTools } from "./relayer.js";
import { registerExecutorTools } from "./executor.js";

// Registration never touches the deps — only a call would.
const agentDeps = {} as AgentDeps;
const relayerDeps = { baseUrl: "http://relayer.invalid", publicUrl: "https://example.invalid" };

async function listTools(directory: boolean) {
  const server = new McpServer({ name: "t", version: "0" });
  if (directory) forDirectory(server);
  registerAgentTools(server, agentDeps);
  registerRelayerTools(server, relayerDeps);
  registerExecutorTools(server, relayerDeps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "c", version: "0" });
  await client.connect(b);
  return { client, tools: (await client.listTools()).tools };
}

describe("the directory variant (task_284)", () => {
  it("lists no tool that takes a payment or changes state on our side", async () => {
    const { tools: full } = await listTools(false);
    const { tools } = await listTools(true);
    const names = tools.map((t) => t.name);
    for (const name of DIRECTORY_EXCLUDED) {
      // Every exclusion names a tool that exists: a rename must not silently re-admit it.
      expect(full.map((t) => t.name)).toContain(name);
      expect(names).not.toContain(name);
    }
    expect(names.length).toBe(full.length - DIRECTORY_EXCLUDED.size);
    // What stays is read-only: reads, and prepare_* that only hand the owner something to sign.
    for (const t of tools) expect(t.annotations?.readOnlyHint, t.name).toBe(true);
  });

  it("refuses a call to an excluded tool", async () => {
    const { client } = await listTools(true);
    const res = await client.callTool({ name: "create_manager", arguments: {} }).catch((e: unknown) => e);
    const text = res instanceof Error ? res.message : JSON.stringify(res);
    expect(text).toMatch(/not found|unknown/i);
  });
});

describe("tool hints (task_284)", () => {
  it("every registered tool states readOnlyHint, destructiveHint and openWorldHint as booleans", async () => {
    const { tools } = await listTools(false);
    for (const t of tools) {
      for (const k of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) {
        expect(typeof t.annotations?.[k], `${t.name}.${k}`).toBe("boolean");
      }
    }
  });

  // server.ts registers its own six reads and starts listening on import, so it is checked by source:
  // every annotations object there carries all three hints.
  it("server.ts annotations carry all three hints", () => {
    const src = readFileSync(fileURLToPath(new URL("../server.ts", import.meta.url)), "utf8");
    const blocks = src.match(/annotations: \{[^}]*\}/g) ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) for (const k of ["readOnlyHint", "destructiveHint", "openWorldHint"]) expect(b).toContain(k);
  });
});
