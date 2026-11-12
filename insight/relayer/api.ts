import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { parsePaymentPayload } from "@x402/core/schemas";
import type { PaymentPayload } from "@x402/core/types";
import { quoteShape, type Answer, type Relayer } from "./service.js";

/**
 * The relayer's HTTP API (task_249, stage 2). Served on the internal docker network only — no Traefik
 * label, no published port; lp-insight is its one client (and lp-monitor reads /status and /healthz):
 *
 *   GET  /healthz           liveness: the status snapshot is fresh
 *   GET  /status            the snapshot (balance, cost, capacity per chain), refreshed every 60–120 s
 *   POST /quote             {chainId, owner, strategy | product+pools, name?} → a quote
 *   POST /create/<quoteId>  the payment: PAYMENT-SIGNATURE header, or the PaymentPayload as the JSON body
 *   GET  /op/<quoteId>      the operation (or the quote, before it is paid)
 *
 * Nothing here takes a target, calldata or value: a creation is named by a quote the relayer built itself.
 */

const QUOTE_ID = /^q_[0-9a-f]{24}$/;

function send(res: ServerResponse, a: Answer) {
  res.writeHead(a.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(a.headers ?? {}) });
  res.end(JSON.stringify(a.body));
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) return undefined;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The payment as a PAYMENT-SIGNATURE header value: the header itself, or a v2 PaymentPayload in the body. */
export function paymentHeaderOf(header: string | string[] | undefined, raw: string): { header?: string; error?: string } {
  const h = Array.isArray(header) ? header[0] : header;
  if (h) return { header: h };
  if (!raw.trim()) return {};
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { error: "body: not JSON" };
  }
  const candidate = (body as { payment?: unknown })?.payment ?? body;
  if (candidate === null || (typeof candidate === "object" && Object.keys(candidate as object).length === 0)) return {};
  const parsed = parsePaymentPayload(candidate);
  if (!parsed.success || parsed.data.x402Version !== 2) return { error: "body: not an x402 v2 PaymentPayload" };
  return { header: encodePaymentSignatureHeader(parsed.data as PaymentPayload) };
}

export type HealthDeps = { relayer: Relayer; statusIntervalSec: number; startedAt: number; now?: () => number };

export function health(d: HealthDeps): Answer {
  const now = (d.now ?? (() => Math.floor(Date.now() / 1000)))();
  const s = d.relayer.lastStatus;
  const age = s ? now - s.updatedAt : now - d.startedAt;
  const ok = age <= 3 * d.statusIntervalSec + (s ? 0 : 120);
  return {
    status: ok ? 200 : 503,
    body: {
      status: ok ? "ok" : "stale",
      address: d.relayer.address,
      statusAgeSec: age,
      chains: Object.fromEntries((s?.chains ?? []).map((c) => [c.chainId, { status: c.status, capacity: c.capacity, ...(c.reason ? { reason: c.reason } : {}) }])),
      inFlight: [...d.relayer.workers.entries()].filter(([, w]) => w.busy).map(([id]) => id),
    },
  };
}

export async function handleRelayer(req: IncomingMessage, res: ServerResponse, d: HealthDeps): Promise<void> {
  const url = new URL(req.url ?? "/", "http://relayer");
  const r = d.relayer;
  try {
    if (req.method === "GET" && url.pathname === "/healthz") return send(res, health(d));
    if (req.method === "GET" && url.pathname === "/status") {
      const s = r.lastStatus ?? (await r.refreshStatus());
      return send(res, { status: 200, body: s });
    }
    if (url.pathname === "/quote") {
      if (req.method !== "POST") return send(res, { status: 405, body: { error: "POST" }, headers: { allow: "POST" } });
      const raw = await readBody(req);
      if (raw === undefined) return send(res, { status: 413, body: { error: "request too large" } });
      let body: unknown;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        return send(res, { status: 400, body: { error: "body: not JSON" } });
      }
      const a = z.object(quoteShape).safeParse(body);
      if (!a.success) return send(res, { status: 400, body: { error: z.prettifyError(a.error) } });
      return send(res, await r.quote(a.data));
    }
    const create = url.pathname.match(/^\/create\/([^/]+)$/);
    if (create) {
      if (req.method !== "POST") return send(res, { status: 405, body: { error: "POST" }, headers: { allow: "POST" } });
      if (!QUOTE_ID.test(create[1])) return send(res, { status: 404, body: { error: "no such quote" } });
      const raw = await readBody(req);
      if (raw === undefined) return send(res, { status: 413, body: { error: "request too large" } });
      const pay = paymentHeaderOf(req.headers["payment-signature"], raw);
      if (pay.error) return send(res, { status: 400, body: { error: pay.error } });
      return send(res, await r.create(create[1], pay.header));
    }
    const op = url.pathname.match(/^\/op\/([^/]+)$/);
    if (req.method === "GET" && op) {
      if (!QUOTE_ID.test(op[1])) return send(res, { status: 404, body: { error: "no such quote" } });
      return send(res, r.op(op[1]));
    }
    return send(res, { status: 404, body: { error: "not found" } });
  } catch (e) {
    console.error("[relayer] request failed:", e);
    if (!res.headersSent) send(res, { status: 500, body: { error: "internal error" } });
  }
}
