import { NextResponse, type NextRequest } from "next/server";
import { cleanAnswers } from "@/lib/start/model";
import { admit, interpret, MAX_TEXT } from "@/lib/server/startInterpret";

// POST /api/start/interpret — the newcomer wizard's free-text answer (task_243). Body `{text, answers}`;
// reply `{answers, clarify, faq}` or `{fallback: true}`. The text is never logged or stored.
export const dynamic = "force-dynamic";

const FALLBACK = () => NextResponse.json({ fallback: true }, { headers: { "cache-control": "no-store" } });

export async function POST(req: NextRequest) {
  // CF-Connecting-IP, not X-Forwarded-For: everything reaches us through Cloudflare (see client-error).
  if (!admit(req.headers.get("cf-connecting-ip") ?? "unknown")) return FALLBACK();
  let body: { text?: unknown; answers?: unknown };
  try {
    body = await req.json();
  } catch {
    return FALLBACK();
  }
  if (typeof body.text !== "string" || !body.text.trim() || body.text.length > MAX_TEXT * 4) return FALLBACK();
  const current = cleanAnswers(typeof body.answers === "object" && body.answers ? (body.answers as Record<string, unknown>) : {});
  const r = await interpret(body.text, current);
  return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
}
