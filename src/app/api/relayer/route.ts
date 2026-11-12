import { NextResponse } from "next/server";
import { fetchRelayerSnapshot } from "@/lib/server/relayerSnapshot";

// The relayer snapshot for the site footer (task_250), from insight GET /v2/relayer.
//
// Why a route and not a fetch in the footer itself: the footer is in the ROOT layout, and a data fetch
// there joins every page's render — the static pages (/, /agents, /app, /strategies…) would turn into
// two-minute ISR, and a build without insight in reach would bake "—" into all of them. Through this
// route the pages stay exactly as they were and the footer asks one same-origin URL after paint.
//
// Dynamic on purpose: built statically it would be prerendered once at build time, where insight is not
// reachable. Freshness comes from the data cache in fetchRelayerSnapshot (120 s, ok answers only) and
// from the edge, via Cache-Control. The body is the parsed snapshot re-serialised, never insight's own.
export const dynamic = "force-dynamic";

export async function GET() {
  const snapshot = await fetchRelayerSnapshot();
  if (!snapshot) {
    // Short, so a recovered insight shows up within half a minute and a burst does not reach it each time.
    return NextResponse.json(
      { error: "relayer snapshot unavailable" },
      { status: 503, headers: { "cache-control": "public, max-age=30, s-maxage=30" } },
    );
  }
  return NextResponse.json(snapshot, {
    headers: { "cache-control": "public, max-age=60, s-maxage=120, stale-while-revalidate=300" },
  });
}
