import { NextRequest, NextResponse } from "next/server";
import { allow, clientErrorSinkEnabled, recordClientError, toRecord } from "@/lib/server/clientErrors";

// POST /api/client-error — the browser's only way to tell us it broke. Written for task_058.
//
// Always answers 204, whatever happened: a page that just crashed must not be handed a second
// failure to deal with, and an endpoint that reports back what it rejected would be a probe for
// finding out what gets through.
//
// Same-origin by construction, which is also why it is not blocked by ad blockers the way a
// third-party reporting host would be.

/** Beyond this a body is not a report. Read as text first so an enormous stack cannot be parsed. */
const MAX_BODY_BYTES = 8_192;

const NO_CONTENT = () => new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!clientErrorSinkEnabled) return NO_CONTENT();

  const body = await req.text().catch(() => "");
  if (!body || body.length > MAX_BODY_BYTES) return NO_CONTENT();

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return NO_CONTENT();
  }
  if (!parsed || typeof parsed !== "object") return NO_CONTENT();

  const record = toRecord(parsed);
  if (!record) return NO_CONTENT(); // noise, or nothing actionable in it

  // CF-Connecting-IP, not X-Forwarded-For: everything reaches us through Cloudflare, and the
  // forwarded header is attacker-supplied. An absent header means the request did not come through
  // the edge — it still gets throttled, just as one bucket.
  const client = req.headers.get("cf-connecting-ip") ?? "unknown";
  if (!allow(client, record.fingerprint)) return NO_CONTENT();

  recordClientError(record);
  return NO_CONTENT();
}
