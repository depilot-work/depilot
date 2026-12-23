import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerExecutorTools } from "./executor.js";

const relayerDeps = { baseUrl: "http://relayer.invalid", publicUrl: "https://example.invalid" };

async function listTools() {
  const server = new McpServer({ name: "t", version: "0" });
  registerExecutorTools(server, relayerDeps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "c", version: "0" });
  await client.connect(b);
  return (await client.listTools()).tools;
}

describe("executor_cancel hints (task_303)", () => {
  it("is destructive: it stops a paid service on the manager", async () => {
    const t = (await listTools()).find((x) => x.name === "executor_cancel");
    expect(t).toBeDefined();
    expect(t?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    });
  });
});
