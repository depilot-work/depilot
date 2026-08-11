import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { healthReport, type HealthReport } from "@/lib/server/health";

// GET /api/health — the one endpoint that distinguishes "the site answered" from "the site works".
// Consumed by the external synthetic checker (qa-workspace/ops/monitoring/) and by the daily
// quality duty run; `/` returning 200 with a dead RPC behind it is exactly what this exists to
// catch.
//
// Two caches pulling in opposite directions, both deliberate:
//   * `no-store` outbound — a checker must never be handed a CDN copy of a stale verdict;
//   * `unstable_cache` inbound (30 s) — a 5-minute check, an operator refreshing, and a duty run
//     must not multiply into an RPC storm against the paid upstreams.
// `unstable_cache` (not `"use cache"`) matches the other route handlers; migrating them all is its
// own task (audit 2026-08, 3.8).

const TTL_SECONDS = 30;

const cachedReport = unstable_cache(async () => healthReport(), ["api-health"], {
  revalidate: TTL_SECONDS,
  tags: ["api-health"],
});

export async function GET(): Promise<NextResponse> {
  let report: HealthReport;
  try {
    report = await cachedReport();
  } catch (e) {
    // The probes swallow their own failures, so reaching here means the reporter itself broke.
    // Answering 503 is the honest response: we cannot vouch for the service.
    return NextResponse.json(
      {
        status: "fail",
        failed: ["health"],
        version: process.env.APP_COMMIT || "dev",
        ms: 0,
        checks: [
          {
            name: "health",
            ok: false,
            ms: 0,
            critical: true,
            detail: e instanceof Error ? e.name : "reporter failed",
          },
        ],
      },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }

  // 503 only for `fail`: the checker gates on the status code, and "one chain is flaky" must not
  // read the same as "the product is unusable".
  return NextResponse.json(report, {
    status: report.status === "fail" ? 503 : 200,
    headers: { "cache-control": "no-store" },
  });
}
