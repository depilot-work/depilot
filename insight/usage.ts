import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Who uses the hosted MCP server, and for what — counted, not logged (task_171).
 *
 * The success measure for putting unisafe in front of agents is installs and calls, and until now the
 * one surface an agent can reach with no install at all had no count of either. This keeps three
 * aggregates per UTC day: `initialize` by client (`clientInfo.name`, which is how an MCP client names
 * itself — "claude-code", "cursor-vscode"), `tools/call` by tool, `resources/read` by URI.
 *
 * Aggregates only, on purpose. No IP, no arguments — a tool's arguments carry manager addresses, and a
 * per-address trail of who asked about which wallet is exactly the kind of record a read-only,
 * keyless service should not be building. A client name is an advertisement, not an identity.
 *
 * Client-chosen strings are bounded twice: each is cut to a short, safe alphabet, and a day holds at
 * most MAX_KEYS distinct names per bucket — past that they count as "other". A caller inventing a new
 * name per request costs a counter, not memory.
 */

export type Day = {
  requests: number;
  initialize: Record<string, number>;
  tools: Record<string, number>;
  resources: Record<string, number>;
};

const MAX_KEYS = 200;
const KEEP_DAYS = 35;

const clean = (s: unknown, max = 48) =>
  typeof s === "string" && s.trim() ? s.trim().replace(/[^\w.@/:+-]+/g, "_").slice(0, max) : "unknown";

const bump = (bucket: Record<string, number>, key: string) => {
  if (!(key in bucket) && Object.keys(bucket).length >= MAX_KEYS) key = "other";
  bucket[key] = (bucket[key] ?? 0) + 1;
};

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function makeUsage(opts: { file?: string; now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  let days: Record<string, Day> = {};
  if (opts.file) {
    try {
      days = JSON.parse(readFileSync(opts.file, "utf8")) as Record<string, Day>;
    } catch {
      // First start, or no volume mounted: counting starts from zero, nothing else depends on it.
    }
  }
  let dirty = false;

  const today = () => {
    const d = dayOf(now());
    return (days[d] ??= { requests: 0, initialize: {}, tools: {}, resources: {} });
  };

  /** One JSON-RPC message or a batch of them, as the client sent it. Unknown shapes count as a request only. */
  function record(body: unknown) {
    const day = today();
    dirty = true;
    for (const m of Array.isArray(body) ? body : [body]) {
      day.requests++;
      if (!m || typeof m !== "object") continue;
      const { method, params } = m as { method?: unknown; params?: Record<string, unknown> };
      if (method === "initialize") {
        const ci = (params?.clientInfo ?? {}) as { name?: unknown; version?: unknown };
        bump(day.initialize, `${clean(ci.name)}@${clean(ci.version, 16)}`);
      } else if (method === "tools/call") {
        bump(day.tools, clean(params?.name));
      } else if (method === "resources/read") {
        bump(day.resources, clean(params?.uri, 96));
      }
    }
  }

  /** The last `n` days, newest first — what `/v2/usage` serves. */
  function recent(n = 14) {
    return Object.keys(days)
      .sort()
      .reverse()
      .slice(0, n)
      .map((date) => ({ date, ...days[date] }));
  }

  /** Persist and prune. tmp + rename, so a crash mid-write leaves the previous file. */
  function flush() {
    if (!opts.file || !dirty) return;
    const keep = Object.keys(days).sort().slice(-KEEP_DAYS);
    days = Object.fromEntries(keep.map((d) => [d, days[d]]));
    try {
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(`${opts.file}.tmp`, JSON.stringify(days));
      renameSync(`${opts.file}.tmp`, opts.file);
      dirty = false;
    } catch (e) {
      // A read-only or full volume loses counts, never answers.
      console.error(`usage: could not persist (${String(e).slice(0, 120)})`);
    }
  }

  return { record, recent, flush };
}

export type Usage = ReturnType<typeof makeUsage>;
