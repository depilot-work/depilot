// viem returns bigints for every uint/int; JSON.stringify throws on them. One shared serializer turns
// bigints into decimal strings so every tool can emit machine-readable JSON to the agent.
export function toJson(value: unknown, pretty = true): string {
  return JSON.stringify(
    value,
    (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    pretty ? 2 : undefined,
  );
}

// Wrap a JSON payload in the MCP text-content envelope every tool handler returns.
export function ok(value: unknown) {
  return { content: [{ type: "text" as const, text: toJson(value) }] };
}

// Structured error envelope — `isError` lets the agent see the failure and correct, instead of the
// server throwing an opaque protocol error. `reason`/`errorName` are machine-readable.
export function fail(payload: { error: string; reason?: string; errorName?: string; [k: string]: unknown }) {
  return { isError: true as const, content: [{ type: "text" as const, text: toJson(payload) }] };
}
