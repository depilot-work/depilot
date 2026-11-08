import type { IncomingMessage, ServerResponse } from "node:http";
import type { ApiResult, Watcher } from "./service.js";

/**
 * `/v2/watch` on the monitor's port (task_232), routed by Traefik ahead of lp-insight's `/v2`:
 *
 *   GET  /v2/watch/terms                 price, period, payment, bot
 *   GET  /v2/watch/strategy?id=<id>     whether the Watcher can follow that strategy, and how (asked before signing)
 *   GET  /v2/watch/owned/<owner>         managers the monitor last saw this wallet own (fallback for the app's list, task_235)
 *   GET  /v2/watch/<chainId>/<manager>   the manager's watches and their advice (public: positions are)
 *   POST /v2/watch                       {chainId, message: Watch, signature, extend?} — start/update (402 when payment is due)
 *   POST /v2/watch/cancel                {chainId, message: Unwatch, signature}
 *   POST /v2/watch/bind                  {chainId, message: Bind, signature} — share (or, with no positions, forget) a strategy binding
 *
 * The manager GET also carries `bindings`: the current owner's signed bindings and active watches, so
 * every browser shows which positions follow which strategy (task_234).
 *
 * Same origin as the app in production, so no CORS; `WATCH_CORS_ORIGIN` allows a dev origin.
 */
const MAX_BODY = 16 * 1024;

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new Error("too large");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function send(res: ServerResponse, r: ApiResult, cors?: string) {
  res.writeHead(r.status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...(cors ? { "access-control-allow-origin": cors, "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE" } : {}),
    ...(r.headers ?? {}),
  });
  res.end(JSON.stringify(r.body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

/** True when the request was a watch route (answered here). */
export async function handleWatch(req: IncomingMessage, res: ServerResponse, w: Watcher, cors = process.env.WATCH_CORS_ORIGIN): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  if (!url.pathname.startsWith("/v2/watch")) return false;
  if (req.method === "OPTIONS" && cors) {
    res.writeHead(204, {
      "access-control-allow-origin": cors,
      "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "content-type, payment-signature, x-payment",
      "access-control-max-age": "600",
    });
    res.end();
    return true;
  }
  const parts = url.pathname.split("/").filter(Boolean); // ["v2","watch",...]
  const done = (r: ApiResult) => {
    send(res, r, cors);
    return true;
  };
  try {
    if (req.method === "GET" && parts.length === 3 && parts[2] === "terms") return done({ status: 200, body: w.terms() });
    if (req.method === "GET" && parts.length === 4 && parts[2] === "owned" && /^0x[0-9a-fA-F]{40}$/.test(parts[3])) return done(w.ownedBy(parts[3]));
    if (req.method === "GET" && parts.length === 3 && parts[2] === "strategy") return done(await w.strategyInfo(url.searchParams.get("id") ?? ""));
    if (req.method === "GET" && parts.length === 4 && /^\d+$/.test(parts[2]) && /^0x[0-9a-fA-F]{40}$/.test(parts[3])) {
      return done(await w.list(Number(parts[2]), parts[3]));
    }
    if (req.method === "POST" && parts.length === 2) return done(await w.subscribe(await readJson(req), req.headers));
    if (req.method === "POST" && parts.length === 3 && parts[2] === "cancel") return done(await w.cancel(await readJson(req)));
    if (req.method === "POST" && parts.length === 3 && parts[2] === "bind") return done(await w.bind(await readJson(req)));
  } catch {
    return done({ status: 400, body: { error: "bad request body" } });
  }
  send(res, { status: 404, body: { error: "not found" } }, cors);
  return true;
}
