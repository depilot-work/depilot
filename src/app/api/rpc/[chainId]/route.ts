import { NextRequest, NextResponse } from "next/server";
import { RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { methodsOf, recordRpc, rpcMetricsEnabled } from "@/lib/server/rpcMetrics";
import { checkRpcBody, jsonRpcError } from "@/lib/server/rpcPolicy";
import { clientKey, rpcLimiter } from "@/lib/server/rpcLimit";
import { logRpcLine } from "@/lib/server/rpcLog";
import { isLimitReply, notePrimaryThrottled, primaryCoolingDown, upstreamsFor } from "@/lib/server/rpcUpstream";

// Same-origin JSON-RPC proxy. The browser POSTs to /api/rpc/<chainId>; we forward to the
// secret upstream RPC (QuickNode/Chainstack) named by RPC_ENV_BY_CHAIN_ID. Secrets stay
// server-side and never reach the client bundle.
//
// Since task_046 it also has a policy, because until then it was — to anyone who opened the network
// tab — a free public RPC endpoint funded by our provider quota, one `curl` away. It forwarded any
// method verbatim, including `eth_sendRawTransaction`, with no body cap, no batch cap, no upstream
// timeout and no rate limit. The policy itself lives in `lib/server/rpcPolicy.ts` and the limiter in
// `lib/server/rpcLimit.ts`, both pure and both tested; this file is the wiring.
//
// Order matters and is deliberate: cheap local checks first, the paid upstream last. Parse and
// allowlist before the limiter, so a malformed or forbidden request never spends a token — otherwise
// an attacker could exhaust a victim's bucket with garbage that never reaches the provider anyway.

/**
 * ДВУХШАГОВАЯ РАСКАТКА АЛЛОУЛИСТА.
 *
 * viem picks methods at runtime — fee estimation and `waitForTransactionReceipt` vary by transport
 * and chain — so a statically derived list is a hypothesis, and a wrong one breaks a user flow. The
 * first deploy therefore only *records* an unknown method and still forwards it; the list is then
 * completed from the log and enforcement is switched on with RPC_METHOD_ENFORCE=1.
 *
 * The dangerous namespaces do NOT wait for that: `eth_sendRawTransaction` and the `debug_*`/`trace_*`
 * family are refused in both modes (`isAlwaysDenied`). The product calls none of them on any path, so
 * there is no false positive to risk here — and no reason to hold the hole open for the sake of
 * watching it.
 *
 * TRAP FOR WHOEVER FLIPS THE FLAG: the E2E build uses wagmi's mock connector, which routes
 * `eth_accounts` through this transport — 14 times in the last measurement. Production never does
 * (the injected wallet answers it), so the method is deliberately absent from the allowlist. Turn
 * enforcement on as-is and the visual suite goes red on every screen that connects a wallet. Either
 * allow it only when NEXT_PUBLIC_E2E is set, or stop the mock connector from routing it. Decide that
 * before flipping, not after the screenshots fail.
 */
const ENFORCE_METHODS = process.env.RPC_METHOD_ENFORCE === "1";

/** Above a slow `eth_getLogs` chunk, far below "forever". `fetch` without a signal waits for ever. */
const UPSTREAM_TIMEOUT_MS = 15_000;

/** Terse, no bodies: they carry wallet addresses, and the container's log ring is 2 MB. */
function logReject(reason: string, chainId: number, key: string): void {
  logRpcLine(
    JSON.stringify({
      evt: "rpc.rejected",
      reason,
      chain: chainId,
      // Truncated: enough to correlate a burst, not enough to be an identifier on its own.
      client: key.slice(0, 7),
      version: process.env.APP_COMMIT || "dev",
    }),
  );
}

const rpcError = (status: number, code: number, message: string, extra?: HeadersInit) =>
  new NextResponse(jsonRpcError(code, message), {
    status,
    headers: { "content-type": "application/json", ...(extra ?? {}) },
  });

export async function POST(req: NextRequest, props: { params: Promise<{ chainId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const envVar = RPC_ENV_BY_CHAIN_ID[chainId];
  if (!envVar) {
    return NextResponse.json({ error: `Unsupported chainId ${chainId}` }, { status: 400 });
  }
  const { primary: upstream, fallback } = upstreamsFor(envVar, process.env);
  if (!upstream) {
    return NextResponse.json(
      { error: `RPC not configured: set ${envVar} in .env` },
      { status: 503 },
    );
  }

  const body = await req.text();
  const key = clientKey(req.headers);

  // 1. Shape, size, batch and method. The body is measured as read, not trusted from
  //    `content-length`: that header is caller-supplied.
  const policy = checkRpcBody(body, { observe: !ENFORCE_METHODS });
  if (!policy.ok) {
    logReject(policy.reason, chainId, key);
    return rpcError(policy.status, policy.code, policy.message);
  }
  if (policy.unknown.length > 0) {
    // Observation mode: this is the list that decides when enforcement can be switched on.
    logReject(`unknown:${policy.unknown.join(",")}`, chainId, key);
  }

  // 2. Rate. In-process is correct here: compose runs exactly one container, so one process sees all
  //    traffic. The edge (Cloudflare) is where abuse should die first; this is the backstop that
  //    survives an edge misconfiguration.
  const limit = rpcLimiter.take(key);
  if (!limit.allowed) {
    logReject("rate", chainId, key);
    return rpcError(429, -32005, "Too many requests", { "retry-after": String(limit.retryAfterSec) });
  }

  const started = Date.now();
  const forward = (url: string) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  const isTimeout = (e: unknown) => e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
  const exchange = async (url: string) => {
    const r = await forward(url);
    return { res: r, text: await r.text() };
  };
  let res: Response;
  let text: string;
  try {
    // task_176/275: the primary key is shared with three other services and runs out of requests — a
    // 429 for 35 minutes on 2026-10-18, a spent quota in November. With `<VAR>_FALLBACK` set, a limit
    // reply (429, 402, or a JSON-RPC limit error in a 200 — rpcUpstream.isLimitReply) or a connection
    // that fails outright sends this request to the fallback and keeps the primary aside for a short
    // cooldown. A timeout is not retried there: the user already waited the full budget once. Without
    // a fallback, behaviour is unchanged.
    if (fallback && primaryCoolingDown(envVar)) {
      ({ res, text } = await exchange(fallback));
    } else {
      const first = await exchange(upstream).catch((e: unknown) => {
        if (!fallback || isTimeout(e)) throw e;
        return undefined;
      });
      if (first && !(fallback && isLimitReply(first.res.status, first.text))) {
        ({ res, text } = first);
      } else {
        const why = !first ? "error" : first.res.status === 200 ? "rpc-limit" : String(first.res.status);
        notePrimaryThrottled(envVar);
        logReject(`upstream-${why}:fallback`, chainId, key);
        ({ res, text } = await exchange(fallback as string));
      }
    }
  } catch (e) {
    // A hung provider used to pin a connection in the single container until something else gave up.
    // The error keeps the JSON-RPC shape so viem reports an RPC failure rather than a parse error.
    const timedOut = isTimeout(e);
    logReject(timedOut ? "upstream-timeout" : "upstream-error", chainId, key);
    return rpcError(504, -32603, timedOut ? "Upstream timeout" : "Upstream error");
  }
  // Passed through as-is, but no longer silently: on 2026-10-18 users on Arbitrum most likely got 429s
  // for 35 minutes, and nothing on the box could say so afterwards (task_176).
  if (res.status === 429 || res.status === 402) logReject(`upstream-${res.status}`, chainId, key);

  // Traffic recorder for task_046 (allowlist + rate-limit sizing). Inert unless RPC_METRICS_LOG is
  // set, which it never is in production. Records method names, sizes and timings — never bodies.
  if (rpcMetricsEnabled) {
    const { methods, batch, span } = methodsOf(body);
    recordRpc({
      t: started,
      chain: chainId,
      m: methods,
      n: batch,
      in: body.length,
      out: text.length,
      ms: Date.now() - started,
      st: res.status,
      ...(span !== undefined ? { span } : {}),
    });
  }

  return new NextResponse(text, {
    status: res.status,
    headers: { "content-type": "application/json" },
  });
}
