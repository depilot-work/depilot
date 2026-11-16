import { NextResponse, type NextRequest } from "next/server";
import { admitRate, ask, cleanHistory, MAX_QUESTION, spendBudget } from "@/lib/server/startAsk";

// POST /api/start/ask — the Hero chat (task_255). Body `{question, history, stream?}`; reply
// `{intent, answer, sources, answers}` or `{fallback: true}` (no LLM, over a limit, or any failure — the page
// then points to the FAQ and the strategy picker). Questions are never logged or stored.
//
// With `stream: true` (task_256) the reply is NDJSON, one event a line:
//   {"t":"start"}                     at once, so the connection shows life while the model thinks;
//   {"t":"text","text":"…"}           the answer so far — whole sentences, each through the server filter;
//   {"t":"done","reply":{…}}          the reply as above; it REPLACES the text (it may say "not in the docs").
// Decision by stack-advisor 2026-11-14: NDJSON over the POST (EventSource cannot POST), `content-encoding:
// identity` so Next's compression does not hold it back, `no-transform` for Cloudflare.
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const FALLBACK = () => NextResponse.json({ fallback: true }, { headers: NO_STORE });

export async function POST(req: NextRequest) {
  const client = req.headers.get("cf-connecting-ip") ?? "unknown";
  if (!admitRate(client)) return FALLBACK();
  let body: { question?: unknown; history?: unknown; stream?: unknown };
  try {
    body = await req.json();
  } catch {
    return FALLBACK();
  }
  if (typeof body.question !== "string" || !body.question.trim() || body.question.length > MAX_QUESTION * 4) return FALLBACK();
  // The daily budget only for a question that reaches the model (task_271).
  if (!spendBudget(client)) return FALLBACK();
  const question = body.question;
  const history = cleanHistory(body.history);
  if (body.stream !== true) return NextResponse.json(await ask(question, history), { headers: NO_STORE });

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      const send = (ev: unknown) => {
        try {
          c.enqueue(enc.encode(JSON.stringify(ev) + "\n"));
        } catch {
          // the visitor left; the call is aborted through req.signal
        }
      };
      send({ t: "start" });
      const reply = await ask(question, history, undefined, { onText: (text) => send({ t: "text", text }), signal: req.signal });
      send({ t: "done", reply });
      try {
        c.close();
      } catch {
        // already closed
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "content-encoding": "identity",
      "x-accel-buffering": "no",
    },
  });
}
