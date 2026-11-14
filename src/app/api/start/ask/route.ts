import { NextResponse, type NextRequest } from "next/server";
import { admitAsk, ask, cleanHistory, MAX_QUESTION } from "@/lib/server/startAsk";

// POST /api/start/ask — the Hero chat (task_255). Body `{question, history}`; reply
// `{intent, answer, sources, answers}` or `{fallback: true}` (no LLM, over a limit, or any failure — the page
// then points to the FAQ and the strategy picker). Questions are never logged or stored.
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const FALLBACK = () => NextResponse.json({ fallback: true }, { headers: NO_STORE });

export async function POST(req: NextRequest) {
  if (!admitAsk(req.headers.get("cf-connecting-ip") ?? "unknown")) return FALLBACK();
  let body: { question?: unknown; history?: unknown };
  try {
    body = await req.json();
  } catch {
    return FALLBACK();
  }
  if (typeof body.question !== "string" || !body.question.trim() || body.question.length > MAX_QUESTION * 4) return FALLBACK();
  const r = await ask(body.question, cleanHistory(body.history));
  return NextResponse.json(r, { headers: NO_STORE });
}
