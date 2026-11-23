import { createHash } from "node:crypto";
import { appendRecord } from "./ndjson";

// The sink behind POST /api/client-error. Until task_058 a crash in the browser reached
// `console.error` and stopped there, so we learned about broken screens from users — on the paths
// where money moves (deposit, allocate, withdraw).
//
// Three properties this file exists to guarantee, in order of how badly they bite when broken:
//
//   1. NOTHING TRAVELS THAT WAS NOT ASKED FOR. The payload is built by allowlist, never by stripping
//      fields off what arrived. viem/wagmi errors carry wallet addresses and amounts inside
//      `message`, and routes look like /manager/130/0xb70Ec5… — a denylist eventually misses one.
//   2. IT CANNOT DROWN. Wallet extensions produce most of a dapp's error volume ("User rejected the
//      request" and friends). Unfiltered, they bury everything worth reading on day one.
//   3. IT CANNOT COST A REQUEST. Env-gated, append-only, fire-and-forget — same contract as
//      rpcMetrics.ts, and for the same reason.
//
// Deliberately NOT stdout: container logging here is json-file with max-size 200k × max-file 10, a
// 2 MB ring shared with the server's own logs. A noisy route would evict the evidence within
// minutes, and client noise would evict the server logs.
//
// The record shape mirrors Sentry's `exception` interface (type/value/frames/fingerprint) so moving
// to a Sentry-protocol receiver later is a change of sink rather than a re-instrumentation.

const LOG = process.env.CLIENT_ERROR_LOG;

export const clientErrorSinkEnabled = !!LOG;

/** What the browser is allowed to send. Anything else in the body is dropped, not sanitized. */
export type ClientErrorInput = {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  /** Where it happened. Normalized to a pattern here — the raw path carries wallet addresses. */
  route?: unknown;
  chainId?: unknown;
  kind?: unknown;
  /** Whether the page was machine-translated at the moment of the error (task_272). */
  translated?: unknown;
  /** navigator.language, validated against a BCP 47-ish shape before it is kept. */
  lang?: unknown;
};

export type StackFrame = { fn: string; at: string };

export type ClientErrorRecord = {
  t: number;
  kind: "error" | "unhandledrejection" | "boundary" | "server";
  type: string;
  value: string;
  frames: StackFrame[];
  route: string;
  chainId?: number;
  /**
   * The browser translator rewrites text nodes under React (task_272): removeChild / #418 crashes
   * are only triageable if we know the page was translated. Not part of the fingerprint.
   */
  translated?: boolean;
  lang?: string;
  version: string;
  /** Stable across occurrences: this is the field a human (or the duty run) groups on. */
  fingerprint: string;
  /**
   * Prefix of the requesting client's key (task_110) — enough to tell our own probe from a scanner,
   * not enough to rebuild an address list from the journal. Only on refusals the server records itself.
   */
  client?: string;
  /** Records of this type suppressed by the rate cap since the previous one was written. */
  dropped?: number;
};

const KINDS = new Set(["error", "unhandledrejection", "boundary", "server"]);
const MAX_FRAMES = 3;
const MAX_VALUE = 300;

/**
 * Noise from wallet extensions and cross-origin scripts. Not "errors we do not care about" — errors
 * that are not ours to fix and that arrive by the thousand.
 */
const IGNORED = [
  /user rejected/i,
  /user denied/i,
  /request rejected/i,
  // Cross-origin script with no CORS headers: the browser hands us this literal string and nothing
  // else. Anchored to a line end (the haystack is "type: value" plus the stack) so it cannot match
  // a real message that merely mentions a script error.
  /(^|\s)script error\.?\s*$/im,
  /extension context invalidated/i,
  /cannot redefine property: ethereum/i,
  /window\.ethereum/i,
  /chrome-extension:|moz-extension:/i,
  /resizeobserver loop/i, // benign browser bookkeeping, never actionable
];

export function shouldIgnore(type: string, value: string, stack: string): boolean {
  const hay = `${type}: ${value}\n${stack}`;
  return IGNORED.some((re) => re.test(hay));
}

/**
 * Wallet addresses, tx hashes and calldata all arrive as hex. Redacting by shape rather than by
 * field is the one place a denylist is right: hex of this length is never diagnostic on its own.
 */
export function redact(text: string): string {
  return text.replace(/0x[0-9a-fA-F]{8,}/g, "0x…");
}

/**
 * A concrete path is an identifier: /manager/130/0xb70Ec5…/allocate names a user's wallet. The
 * pattern is what actually helps triage, and it is also what makes two reports comparable.
 */
export function routePattern(raw: string): string {
  const path = raw.split(/[?#]/)[0] || "/";
  return (
    path
      .replace(/0x[0-9a-fA-F]{6,}/g, ":hex")
      .replace(/\/\d+(?=\/|$)/g, "/:n")
      .slice(0, 120) || "/"
  );
}

/** Top frames only: the tail is framework noise and the head is what distinguishes one bug. */
export function parseFrames(stack: string): StackFrame[] {
  const out: StackFrame[] = [];
  for (const line of stack.split("\n")) {
    const m = /^\s*at\s+(?:(.+?)\s+\()?([^()]+?)\)?\s*$/.exec(line);
    if (!m) continue;
    const fn = (m[1] ?? "<anonymous>").trim().slice(0, 80);
    // Strip the origin so the same frame from two hosts (prod, a preview) groups together.
    const at = m[2].replace(/^https?:\/\/[^/]+/, "").trim().slice(0, 120);
    if (!at) continue;
    out.push({ fn, at });
    if (out.length === MAX_FRAMES) break;
  }
  return out;
}

/** Stable across occurrences and across releases with unchanged code paths. */
export function fingerprint(type: string, frames: StackFrame[]): string {
  const basis = [type, ...frames.map((f) => `${f.fn}@${f.at}`)].join("|");
  return createHash("sha256").update(basis).digest("hex").slice(0, 12);
}

const LANG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Build the record by allowlist. Returns null when the report is noise or carries nothing usable —
 * a report with neither a message nor a frame cannot be acted on and only costs disk.
 */
export function toRecord(
  input: ClientErrorInput,
  opts: { now?: () => number; version?: string } = {},
): ClientErrorRecord | null {
  const now = opts.now ?? Date.now;
  const version = opts.version ?? process.env.APP_COMMIT ?? "dev";

  const type = str(input.name, 80) || "Error";
  const rawValue = str(input.message, 2000);
  const rawStack = str(input.stack, 8000);
  if (shouldIgnore(type, rawValue, rawStack)) return null;

  const frames = parseFrames(rawStack);
  const value = redact(rawValue).slice(0, MAX_VALUE);
  if (!value && frames.length === 0) return null;

  const kind = KINDS.has(String(input.kind)) ? (input.kind as ClientErrorRecord["kind"]) : "error";
  const chainId = typeof input.chainId === "number" && Number.isInteger(input.chainId) ? input.chainId : undefined;
  const translated = typeof input.translated === "boolean" ? input.translated : undefined;
  const lang = typeof input.lang === "string" && LANG.test(input.lang) ? input.lang : undefined;

  return {
    t: now(),
    kind,
    type,
    value,
    frames,
    route: routePattern(str(input.route, 200) || "/"),
    ...(chainId !== undefined ? { chainId } : {}),
    ...(translated !== undefined ? { translated } : {}),
    ...(lang !== undefined ? { lang } : {}),
    version,
    fingerprint: fingerprint(type, frames),
  };
}

// ---------------------------------------------------------------------------------------------
// Throttling. In-process and therefore per-container and reset by a redeploy — a cushion against a
// loop hammering the disk, not a quota. Anything stronger belongs at the edge.

const PER_KEY_LIMIT = 5;
const PER_KEY_WINDOW_MS = 10 * 60_000;
const GLOBAL_LIMIT = 120;
const GLOBAL_WINDOW_MS = 60_000;

type Window = { count: number; start: number };
const perKey = new Map<string, Window>();
const global: Window = { count: 0, start: 0 };

function hit(w: Window, now: number, windowMs: number, limit: number): boolean {
  if (now - w.start >= windowMs) {
    w.start = now;
    w.count = 0;
  }
  w.count += 1;
  return w.count <= limit;
}

/**
 * `client` is the caller's identity for rate-limiting purposes. Callers must pass CF-Connecting-IP:
 * everything reaches us through Cloudflare, and X-Forwarded-For is trivially forged from outside.
 */
export function allow(client: string, fp: string, now: number = Date.now()): boolean {
  if (!hit(global, now, GLOBAL_WINDOW_MS, GLOBAL_LIMIT)) return false;

  const key = `${client}|${fp}`;
  const w = perKey.get(key) ?? { count: 0, start: now };
  perKey.set(key, w);
  // Cheap bound on the map: an attacker rotating fingerprints must not grow it without limit.
  if (perKey.size > 5_000) perKey.clear();
  return hit(w, now, PER_KEY_WINDOW_MS, PER_KEY_LIMIT);
}

/** Reset the in-process counters. Tests only — production has no reason to forget. */
export function resetThrottle(): void {
  perKey.clear();
  global.count = 0;
  global.start = 0;
}

/**
 * Append one record. Fire-and-forget: reporting an error must never cause one.
 *
 * The append itself lives in `ndjson.ts` since task_063, because there are two durable sinks in
 * `logs/` now and one of them was written by hand into `console.warn` for eleven days.
 */
export function recordClientError(record: ClientErrorRecord): void {
  appendRecord(LOG, record);
}
