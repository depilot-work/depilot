import { NextRequest, NextResponse } from "next/server";
import { RPC_ENV_BY_CHAIN_ID } from "@config/chains";

// Same-origin JSON-RPC proxy. The browser POSTs to /api/rpc/<chainId>; we forward to the
// secret upstream RPC (QuickNode/Chainstack) named by RPC_ENV_BY_CHAIN_ID. Secrets stay
// server-side and never reach the client bundle.

export const runtime = "nodejs";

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
  const res = await fetch(upstream, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

  const text = await res.text();
  return new NextResponse(text, {
    status: res.status,
    headers: { "content-type": "application/json" },
  });
}
