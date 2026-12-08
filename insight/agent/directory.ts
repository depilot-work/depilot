import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

// The read-only variant of this server for the Anthropic and OpenAI directories (task_284), served at
// /mcp/directory. Both directories refuse tools that move money or sell credits: Anthropic does not
// support "money transfers, crypto transfers", OpenAI forbids executing transfers (§5.2b.6) and selling
// digital services, tokens or credits (§5.1). The full server stays at /mcp and in the MCP Registry.
//
// What stays: every read, and the `prepare_*` tools — they send nothing, they hand the owner an unsigned
// transaction or typed data to sign in their own wallet. What goes: everything that takes an x402 payment
// or changes a mandate or a watch on our side.
export const DIRECTORY_EXCLUDED: ReadonlySet<string> = new Set([
  "create_manager",
  "quote_create_manager",
  "executor_subscribe",
  "executor_topup",
  "executor_cancel",
  "watch_subscribe",
  "watch_cancel",
  "watch_bind",
]);

// Applied before any tool is registered: an excluded tool is then neither listed nor callable — the
// SDK answers a call to it as an unknown tool. Registration sites stay as they are; the filter is the
// only place the directory variant differs.
export function forDirectory(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (...args: unknown[]) =>
    DIRECTORY_EXCLUDED.has(args[0] as string) ? undefined : register(...args);
  return server;
}
