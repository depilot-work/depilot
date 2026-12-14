import { NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import { parseChainId } from "@/lib/server/chainRoute";
import { insightBase } from "@/lib/data/positionHistoryInsight";

// The manager ledger (task_289) — segments per position and deposits — from lp-insight, which scans
// every manager of a chain in the background and checks the answer against the contract. Proxied so
// the browser talks to one origin and the upstream can move without a client release.

const TIMEOUT_MS = 8_000;

/**
 * Upstream error text may quote an RPC URL whose path is the provider key (task_291): keep only the
 * host. Same rule as `redactUrls` in mcp/json.ts, which the app's tsconfig cannot import.
 */
function redactUrls(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s"'<>)\]},]+/gi, (raw) => {
    try {
      return new URL(raw).host;
    } catch {
      return "<redacted-url>";
    }
  });
}

export async function GET(_req: Request, props: { params: Promise<{ chainId: string; manager: string }> }) {
  const { chainId: rawChainId, manager: rawManager } = await props.params;
  const chainId = parseChainId(rawChainId);
  if (chainId === undefined) return NextResponse.json({ error: `bad chainId ${rawChainId}` }, { status: 400 });
  if (!isAddress(rawManager)) return NextResponse.json({ error: `bad manager ${rawManager}` }, { status: 400 });
  const manager = rawManager.toLowerCase() as Address;

  try {
    const res = await fetch(`${insightBase()}/v2/managers/${chainId}/${manager}/ledger`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const body = await res.json().catch(() => ({ error: "malformed JSON" }));
    if (!res.ok) {
      const upstream = (body as { error?: unknown }).error;
      return NextResponse.json({ status: "unavailable", error: typeof upstream === "string" ? redactUrls(upstream).slice(0, 200) : `insight ${res.status}` });
    }
    return NextResponse.json(body, { headers: { "cache-control": "public, max-age=30, stale-while-revalidate=120" } });
  } catch (e) {
    // A 200 on purpose: no ledger is a state the page handles, not a failed request.
    return NextResponse.json({ status: "unavailable", error: e instanceof Error ? redactUrls(e.message).slice(0, 200) : "insight request failed" });
  }
}
