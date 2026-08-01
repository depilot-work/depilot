import { NextRequest, NextResponse } from "next/server";
import { RPC_ENV_BY_CHAIN_ID } from "@config/chains";
import { methodsOf, recordRpc, rpcMetricsEnabled } from "@/lib/server/rpcMetrics";

// Same-origin JSON-RPC proxy. The browser POSTs to /api/rpc/<chainId>; we forward to the
// secret upstream RPC (QuickNode/Chainstack) named by RPC_ENV_BY_CHAIN_ID. Secrets stay
// server-side and never reach the client bundle.

export async function POST(req: NextRequest, props: { params: Promise<{ chainId: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const envVar = RPC_ENV_BY_CHAIN_ID[chainId];
  if (!envVar) {
    return NextResponse.json({ error: `Unsupported chainId ${chainId}` }, { status: 400 });
  }
  const upstream = process.env[envVar];
  if (!upstream) {
    return NextResponse.json(
      { error: `RPC not configured: set ${envVar} in .env` },
      { status: 503 },
    );
  }

  const body = await req.text();
  const started = Date.now();
  const res = await fetch(upstream, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

  const text = await res.text();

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
