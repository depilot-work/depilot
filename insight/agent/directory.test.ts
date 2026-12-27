import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DIRECTORY_FACES, DIRECTORY_TOOLS, directoryNext, forDirectory } from "./directory.js";
import { instructions } from "../skill.js";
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

describe("the directory variant (task_284, task_285)", () => {
  it("lists only DIRECTORY_TOOLS, all read-only, each with a title", async () => {
    const { tools: full } = await listTools(false);
    const { tools } = await listTools(true);
    const names = tools.map((t) => t.name);
    const fullNames = full.map((t) => t.name);
    // The six reads server.ts registers itself are not in this harness; everything else of the list is.
    for (const name of names) expect(DIRECTORY_TOOLS.has(name), name).toBe(true);
    for (const name of DIRECTORY_TOOLS) if (fullNames.includes(name)) expect(names).toContain(name);
    for (const name of fullNames) if (!DIRECTORY_TOOLS.has(name)) expect(names).not.toContain(name);
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(t.annotations?.title, t.name).toBe(DIRECTORY_FACES[t.name].title);
      expect(t.title, t.name).toBe(DIRECTORY_FACES[t.name].title);
    }
  });

  it("every kept tool has a face, and every face names a kept tool", () => {
    expect(new Set(Object.keys(DIRECTORY_FACES))).toEqual(new Set(DIRECTORY_TOOLS));
  });

  it("descriptions and instructions carry no instructions, other tools, payments or non-Latin text", async () => {
    const { tools: full } = await listTools(false);
    const { tools } = await listTools(true);
    const outside = [...full.map((t) => t.name), "propose_move", "propose_allocate", "executor_subscribe"].filter(
      (n) => !DIRECTORY_TOOLS.has(n),
    );
    const texts: [string, string][] = Object.entries(DIRECTORY_FACES).map(([n, f]) => [n, f.description]);
    for (const t of tools) {
      texts.push([`${t.name}.description`, t.description ?? ""]);
      for (const [k, v] of Object.entries((t.inputSchema.properties ?? {}) as Record<string, { description?: string }>)) {
        texts.push([`${t.name}.${k}`, v.description ?? ""]);
      }
    }
    texts.push(["instructions", instructions("0.0.0", { directory: true })]);
    for (const [where, text] of texts) {
      for (const n of outside) expect(text, `${where} names ${n}`).not.toMatch(new RegExp(`\\b${n}\\b`));
      expect(text, where).not.toMatch(/x402|USDC price|\bpay\b|\bpaid\b|Free\.|subscribe/i);
      expect(text, where).not.toMatch(/\bdo not\b|\balways\b|you must|before answering|next:/i);
      expect(text, where).not.toMatch(/prepare_|unsigned|calldata|typed ?data|simulation|signature|sign it/i);
      // Letters of any script but Latin, and invisible characters (zero-width, bidi, tag characters).
      expect(text, where).not.toMatch(/(?=\p{L})\P{Script=Latin}|[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/u);
    }
  });

  it("drops next hints that point outside the listing, keeps the rest", () => {
    const all = new Set([...DIRECTORY_TOOLS, "quote_create_manager", "executor_terms", "watch_prepare"]);
    expect(
      directoryNext(
        [
          "Sign and send it with the sender's own wallet on this chain; this server never signs. The sender pays the gas; no relayer is involved yet.",
          "Or: list_managers(owner) once indexed.",
          "To run it: prepare_create_manager with strategy \"think-tank/x--usdc-cbbtc-500-base\".",
          "Then: prepare_deposit to fund it, prepare_set_operator (executor_terms → executor_prepare), watch_prepare to follow.",
          "Then: an operator allocates it (local depilot-operator propose_allocate), or the owner does in the app.",
        ],
        all,
      ),
    ).toEqual([
      "Or: list_managers(owner) once indexed.",
    ]);
  });

  it("scrubs next from a tool's answer on the directory only", async () => {
    const make = async (directory: boolean) => {
      const server = new McpServer({ name: "t", version: "0" });
      if (directory) forDirectory(server);
      server.registerTool("quote_create_manager", { description: "x" }, async () => ({ content: [] }));
      server.registerTool(
        "get_strategy",
        { description: "x", annotations: { readOnlyHint: true } },
        async () => ({ content: [{ type: "text", text: JSON.stringify({ id: "s", next: ["Run quote_create_manager.", "Open the app."] }) }] }),
      );
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(a);
      const client = new Client({ name: "c", version: "0" });
      await client.connect(b);
      const res = (await client.callTool({ name: "get_strategy", arguments: {} })) as { content: { text: string }[] };
      return JSON.parse(res.content[0].text).next;
    };
    expect(await make(false)).toEqual(["Run quote_create_manager.", "Open the app."]);
    expect(await make(true)).toEqual(["Open the app."]);
  });

  it("refuses a call to an excluded tool", async () => {
    const { client } = await listTools(true);
    const res = await client.callTool({ name: "create_manager", arguments: {} }).catch((e: unknown) => e);
    const text = res instanceof Error ? res.message : JSON.stringify(res);
    expect(text).toMatch(/not found|unknown/i);
  });

  it("the /agents page lists exactly the directory tools", () => {
    const page = readFileSync(fileURLToPath(new URL("../../src/app/(marketing)/agents/page.tsx", import.meta.url)), "utf8");
    const block = page.slice(page.indexOf("DIRECTORY_TOOL_LINES = ["), page.indexOf("];", page.indexOf("DIRECTORY_TOOL_LINES = [")));
    const listed = [...block.matchAll(/\["([a-z_]+)",/g)].map((m) => m[1]);
    expect(new Set(listed)).toEqual(new Set(DIRECTORY_TOOLS));
  });

  it("the directory has exactly the five data reads", () => {
    expect([...DIRECTORY_TOOLS].sort()).toEqual(
      ["get_position_history", "get_strategy", "list_managers", "list_operators", "list_strategies"],
    );
  });

  it("the directory plugin connects only /mcp/directory over HTTP", () => {
    const cfg = JSON.parse(readFileSync(fileURLToPath(new URL("../../mcp/plugin-directory/.mcp.json", import.meta.url)), "utf8"));
    expect(Object.values(cfg.mcpServers)).toEqual([{ type: "http", url: "https://unisafe.envelop.is/mcp/directory" }]);
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../../mcp/plugin-directory/.claude-plugin/plugin.json", import.meta.url)), "utf8"));
    expect(manifest.network).toBeUndefined();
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
