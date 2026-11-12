import { z } from "zod";
import type { Address } from "viem";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import { parsePaymentPayload } from "@x402/core/schemas";
import type { PaymentPayload } from "@x402/core/types";
import {
  BIND_TYPES,
  UNWATCH_TYPES,
  WATCH_MODES,
  WATCH_SIGNATURE_MAX_AGE_SEC,
  WATCH_TYPES,
  watchDomain,
} from "@/lib/watch";
import { OWNER_OF_ABI } from "../watch/auth.js";
import { AgentInputError } from "./errors.js";

/**
 * Сторож (the Watcher) through MCP (task_249, stage 1).
 *
 * The Watcher lives in the lp-monitor process (insight/monitor.ts, port 8788), not here: it is that
 * process's state file, bot and payment gate. These tools are a thin proxy to its REST API
 * (watch/api.ts) over the docker network — one implementation of every rule, the app and an agent hitting
 * the same code. Nothing here verifies a signature or takes a payment; the monitor does both.
 *
 * Signing: the manager's OWNER signs an EIP-712 `Watch` / `Unwatch` / `Bind` with their own wallet.
 * `watch_prepare` hands out the typed data (the same `watchDomain` and types the app signs, from
 * src/lib/watch.ts); this server never sees a key.
 *
 * Payment (x402, 2 USDC per 30 days per manager): by the x402 MCP transport (spec v2, as implemented by
 * `@x402/mcp` 2.30.0) — the payer's PaymentPayload arrives in the `tools/call` request's
 * `_meta["x402/payment"]`; it is passed on as the `PAYMENT-SIGNATURE` header the REST gate already reads.
 * A 402 comes back as an `isError` result whose `structuredContent` (and `content[0].text`, as JSON) is the
 * PaymentRequired, plus `payUrl`/`payBody` for clients that do not speak the MCP transport (Claude and
 * Cursor send no `_meta` payment): they pay by plain HTTP 402 on the public `/v2/watch` with the same body.
 * A settled payment's receipt comes back in the result's `_meta["x402/payment-response"]`.
 */

/** x402 MCP transport v2 keys — the values `@x402/mcp` 2.30.0 exports as MCP_PAYMENT_META_KEY / MCP_PAYMENT_RESPONSE_META_KEY. */
export const MCP_PAYMENT_META_KEY = "x402/payment";
export const MCP_PAYMENT_RESPONSE_META_KEY = "x402/payment-response";

export type WatchApiDeps = {
  /** The monitor's REST base inside the docker network, e.g. http://lp_monitor_prod:8788. */
  baseUrl: string;
  /** The same API as the public sees it — what `payUrl` names. */
  publicUrl: string;
  fetchFn?: typeof fetch;
};

export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
};

const text = (v: unknown) => JSON.stringify(v, null, 2);
const ok = (v: unknown, meta?: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: text(v) }], ...(meta ? { _meta: meta } : {}) });
const fail = (v: unknown): ToolResult => ({ content: [{ type: "text", text: text(v) }], isError: true });

export type Raw = { status: number; body: unknown; headers: Headers };

/** A JSON call to a service on the docker network; unreachable → a 503 AgentInputError naming it (`label`). */
export async function request(
  deps: { baseUrl: string; fetchFn?: typeof fetch },
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  label = "The Watcher",
  timeoutMs?: number,
): Promise<Raw> {
  const f = deps.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await f(`${deps.baseUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      // A subscribe settles a payment through the facilitator, which may take most of a minute.
      signal: AbortSignal.timeout(timeoutMs ?? (method === "POST" ? 90_000 : 20_000)),
    });
  } catch (e) {
    throw new AgentInputError(`${label} is unreachable: ${(e as Error).message}`, 503);
  }
  const raw = await res.text();
  let parsed: unknown = raw;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    // keep the text
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

export function fromGet(r: Raw): ToolResult {
  return r.status >= 200 && r.status < 300 ? ok(r.body) : fail({ status: r.status, ...(isObj(r.body) ? r.body : { body: r.body }) });
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// ─────────────────────────── reads ───────────────────────────

export const watchTerms = async (deps: WatchApiDeps) => fromGet(await request(deps, "GET", "/v2/watch/terms"));

export const watchStrategy = async (deps: WatchApiDeps, id: string) =>
  fromGet(await request(deps, "GET", `/v2/watch/strategy?id=${encodeURIComponent(id.startsWith("think-tank/") ? id : `think-tank/${id}`)}`));

export const watchStatus = async (deps: WatchApiDeps, chainId: number, manager: string) =>
  fromGet(await request(deps, "GET", `/v2/watch/${chainId}/${manager}`));

// ─────────────────────────── writes ───────────────────────────

const zAddr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const zSalt = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const zStrategy = z.string().regex(/^think-tank\/[a-z0-9][a-z0-9-]{0,199}$/).describe("Strategy id, think-tank/<slug> (list_strategies)");

export const watchPrepareShape = {
  kind: z.enum(["Watch", "Unwatch", "Bind"]).describe("Watch = start or update watching (may cost); Unwatch = stop; Bind = share which positions follow a strategy (free)"),
  chainId: z.number().int().positive().describe("The manager's chain"),
  manager: zAddr.describe("Manager NFT contract address"),
  strategy: zStrategy,
  positions: z.array(zSalt).max(32).optional().describe("Position salts (get_position_history). Watch: 1–32; Bind: 0–32 (none forgets the binding); Unwatch: none"),
  mode: z.enum(WATCH_MODES as unknown as [string, ...string[]]).optional().describe("Watch only. owner (default) — the Watcher tells the owner when to act; agent — the owner's agent acts and the Watcher audits it"),
};

export const watchSignedShape = {
  chainId: z.number().int().positive().describe("The manager's chain (the typed data domain's chainId)"),
  message: z.record(z.string(), z.unknown()).describe("`typedData.message` from watch_prepare, unchanged"),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/).describe("The owner's EIP-712 signature over that typed data"),
};

export type WatchKind = "Watch" | "Unwatch" | "Bind";
const TYPES = { Watch: WATCH_TYPES, Unwatch: UNWATCH_TYPES, Bind: BIND_TYPES } as const;
const NEXT_TOOL = { Watch: "watch_subscribe", Unwatch: "watch_cancel", Bind: "watch_bind" } as const;
const REST_PATH = { Watch: "/v2/watch", Unwatch: "/v2/watch/cancel", Bind: "/v2/watch/bind" } as const;

type OwnerClient = { readContract(args: unknown): Promise<unknown> };

/**
 * The EIP-712 typed data for the owner to sign, and where to take the signature. `issuedAt` is now: the
 * Watcher refuses a signature older than ten minutes (WATCH_SIGNATURE_MAX_AGE_SEC).
 */
export async function watchPrepare(
  a: z.infer<z.ZodObject<typeof watchPrepareShape>>,
  deps: { publicUrl: string; clientFor?: (chainId: number) => OwnerClient | undefined; now?: number },
) {
  const now = deps.now ?? Math.floor(Date.now() / 1000);
  const positions = (a.positions ?? []).map((p) => p.toLowerCase());
  if (a.kind === "Watch" && positions.length < 1) throw new AgentInputError("positions: Watch needs 1–32 position salts");
  if (a.kind === "Unwatch" && positions.length) throw new AgentInputError("positions: Unwatch takes none");
  if (a.kind !== "Watch" && a.mode) throw new AgentInputError("mode: only for Watch");
  const base = { manager: a.manager, strategy: a.strategy };
  const message =
    a.kind === "Watch"
      ? { ...base, positions, mode: a.mode ?? "owner", issuedAt: now }
      : a.kind === "Bind"
        ? { ...base, positions, issuedAt: now }
        : { ...base, issuedAt: now };
  const domain = watchDomain(a.chainId);
  const typedData = {
    domain,
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
      ],
      ...TYPES[a.kind],
    },
    primaryType: a.kind,
    message,
  };

  let signer: Address | null = null;
  const client = deps.clientFor?.(a.chainId);
  if (client) {
    try {
      signer = ((await client.readContract({ address: a.manager, abi: OWNER_OF_ABI, functionName: "ownerOf", args: [1n] })) as Address).toLowerCase() as Address;
    } catch {
      throw new AgentInputError(`${a.manager} is not a manager on chain ${a.chainId} (ownerOf(1) failed)`, 404);
    }
  }
  const tool = NEXT_TOOL[a.kind];
  const body = { chainId: a.chainId, message, signature: "<the owner's signature>" };
  return {
    typedData,
    signer,
    expiresAt: now + WATCH_SIGNATURE_MAX_AGE_SEC,
    how:
      `Have the manager's OWNER${signer ? ` (${signer}, ownerOf(1))` : " (ownerOf(1) on the manager)"} sign typedData with eth_signTypedData_v4 ` +
      `(viem: signTypedData without the EIP712Domain entry) — a contract owner signs through ERC-1271. ` +
      `Within ${WATCH_SIGNATURE_MAX_AGE_SEC / 60} minutes pass {chainId, message, signature} to ${tool}. This server signs nothing.` +
      (a.kind === "Watch" ? " A Watch may cost: watch_terms has the price; watch_strategy says whether the Watcher can follow this strategy." : ""),
    next: { tool, arguments: body },
    rest: { method: "POST", url: `${deps.publicUrl.replace(/\/$/, "")}${REST_PATH[a.kind]}`, body },
  };
}

/** The `_meta["x402/payment"]` of a tools/call, checked to be a PaymentPayload; undefined when absent. */
export function paymentFromMeta(meta: Record<string, unknown> | undefined): { header?: string; error?: string } {
  const p = meta?.[MCP_PAYMENT_META_KEY];
  if (p === undefined || p === null) return {};
  const parsed = parsePaymentPayload(p);
  if (!parsed.success) return { error: `_meta["${MCP_PAYMENT_META_KEY}"] is not an x402 PaymentPayload` };
  // The Watcher's gate speaks x402 v2 only (watch/payment.ts); a v1 payload would only fail there, later.
  if (parsed.data.x402Version !== 2) return { error: `_meta["${MCP_PAYMENT_META_KEY}"]: x402Version 2 is required` };
  return { header: encodePaymentSignatureHeader(parsed.data as PaymentPayload) };
}

/**
 * POST a signed Watch / Unwatch / Bind to the Watcher. `extend` (Watch only) pays for one more period
 * even inside a paid one.
 */
export async function watchPost(
  kind: WatchKind,
  args: { chainId: number; message: Record<string, unknown>; signature: string; extend?: boolean },
  deps: WatchApiDeps,
  meta?: Record<string, unknown>,
): Promise<ToolResult> {
  const body = { chainId: args.chainId, message: args.message, signature: args.signature, ...(kind === "Watch" && args.extend ? { extend: true } : {}) };
  const pay = kind === "Watch" ? paymentFromMeta(meta) : {};
  if (pay.error) return fail({ error: pay.error });
  const r = await request(deps, "POST", REST_PATH[kind], body, pay.header ? { "PAYMENT-SIGNATURE": pay.header } : {});

  return paidResult(r, {
    payUrl: `${deps.publicUrl.replace(/\/$/, "")}${REST_PATH[kind]}`,
    payBody: body,
    payHow:
      `Payment is due. An x402 MCP client retries this call with the PaymentPayload in _meta["${MCP_PAYMENT_META_KEY}"]. ` +
      "Any other client pays by plain HTTP x402: POST payBody as JSON to payUrl, answer its 402 with a PAYMENT-SIGNATURE header " +
      "(an x402 wallet tool does this). The owner's signature is good for 10 minutes; past that, watch_prepare again.",
  });
}

/**
 * A paid REST call's answer as an MCP tool result (x402 MCP transport v2): a 402 becomes `isError` with the
 * PaymentRequired (from the PAYMENT-REQUIRED header, else the body) as `structuredContent` and as JSON text,
 * plus where a client without `_meta` payment pays by plain HTTP 402; a success carries the settle receipt in
 * `_meta["x402/payment-response"]`. Shared by the Watcher and the relayer's create (task_249).
 */
export function paidResult(r: Raw, pay: { payUrl: string; payBody?: unknown; payHow: string }): ToolResult {
  if (r.status === 402) {
    let pr: unknown = r.body;
    const h = r.headers.get("payment-required");
    if (h) {
      try {
        pr = decodePaymentRequiredHeader(h);
      } catch {
        pr = r.body;
      }
    }
    const required = {
      ...(isObj(pr) ? pr : {}),
      ...(isObj(r.body) && typeof r.body.error === "string" ? { error: r.body.error } : {}),
      payUrl: pay.payUrl,
      ...(pay.payBody !== undefined ? { payBody: pay.payBody } : {}),
      payHow: pay.payHow,
    };
    return { content: [{ type: "text", text: JSON.stringify(required) }], isError: true, structuredContent: required };
  }

  if (r.status >= 200 && r.status < 300) {
    const h = r.headers.get("payment-response") ?? r.headers.get("x-payment-response");
    let meta2: Record<string, unknown> | undefined;
    if (h) {
      try {
        meta2 = { [MCP_PAYMENT_RESPONSE_META_KEY]: decodePaymentResponseHeader(h) };
      } catch {
        meta2 = undefined;
      }
    }
    return ok(r.body, meta2);
  }
  return fail({ status: r.status, ...(isObj(r.body) ? r.body : { body: r.body }) });
}
