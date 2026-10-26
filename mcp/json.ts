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

// Every http(s) URL in a string reduced to its host.
//
// The provider RPC URL carries the operator's API key — usually in the PATH
// (https://arb-mainnet.g.alchemy.com/v2/<KEY>), which is exactly the part viem's own error redaction
// leaves alone: `getUrl` strips basic-auth userinfo and nothing else. viem then joins its
// `metaMessages` (which include `URL: …`) into `Error.message`, so any unmapped RPC failure carries
// the key. A tool result lands in the conversation transcript, so that is a key disclosed to the model
// and to whatever stores the transcript.
//
// Applied at the envelope, not at each call site, deliberately: a catch added later gets this for free.
export function redactUrls(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s"'<>)\]},]+/gi, (raw) => {
    try {
      return new URL(raw).host;
    } catch {
      return "<redacted-url>";
    }
  });
}

/**
 * `redactUrls` over every string inside a JSON-like value (task_212) — the backstop where text built
 * from errors leaves the process: a journal line, a tool result, a notification. A catch that forgot
 * `redactUrls` at its source is caught here. Non-plain objects and bigints pass through untouched.
 */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactUrls(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  }
  return value;
}

// Structured error envelope — `isError` lets the agent see the failure and correct, instead of the
// server throwing an opaque protocol error. `reason`/`errorName` are machine-readable.
export function fail(payload: { error: string; reason?: string; errorName?: string; [k: string]: unknown }) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: toJson({ ...payload, error: redactUrls(payload.error) }) }],
  };
}
