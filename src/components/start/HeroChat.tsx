"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { track } from "@/lib/analytics";
import { startHash, type Answers } from "@/lib/start/model";

// The Hero chat (task_255): ask anything about unisafe, answered from the site's docs and the Envelop skill
// (POST /api/start/ask). Decision by stack-advisor 2026-11-14: the chat sits IN the Hero, under the H1, as a
// familiar composer with suggestion chips; the conversation unrolls in place, no dialog. The four-question
// strategy picker stays a path out of it: a chip, or a button when the visitor said what they want.
//
// The model's text is rendered as text — paragraphs, "- " lists and **bold**, built as React nodes, never as
// HTML — and its links are the server's, from the cited sources. The disclaimer is ours, not the model's.

type Source = { id: string; title: string; url: string };
type Reply = { fallback?: boolean; intent?: "answer" | "wizard" | "unknown" | "off_topic"; answer?: string; sources?: Source[]; answers?: Answers };
type Msg = { role: "user"; text: string } | { role: "assistant"; reply: Reply };

const STORE = "unisafe.chat.v1";
// The server sends only these; the thread is also restored from sessionStorage, which is not the server.
const SAFE_URL = /^(\/(?!\/)|https:\/\/gitlab\.com\/envelop\/)/;
const MAX_KEPT = 12;

const SUGGESTIONS = [
  { label: "What is a manager?", ask: "What is a manager and what is it for?" },
  { label: "Is it safe?", ask: "Is unisafe safe? Who controls my funds?" },
  { label: "Pick a strategy for me", wizard: true },
  { label: "Use it with my AI agent", ask: "How do I use unisafe with my own AI agent?" },
] as const;

/** **bold** inside a line → nodes. */
function inline(line: string): ReactNode[] {
  return line.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={i} className="font-semibold text-tx">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

/** The answer's three constructs — paragraphs, "- " lists, **bold** — as React nodes. Exported for the test. */
export function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n{2,}/).map((block, i) => {
        const lines = block.split("\n").filter((l) => l.trim());
        if (lines.length && lines.every((l) => /^\s*[-*•]\s+/.test(l)))
          return (
            <ul key={i} className="list-disc space-y-0.5 pl-5">
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*[-*•]\s+/, ""))}</li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

function load(): Msg[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE) ?? "[]");
    return Array.isArray(v) ? (v as Msg[]).slice(-MAX_KEPT) : [];
  } catch {
    return [];
  }
}

function save(msgs: Msg[]) {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(msgs.slice(-MAX_KEPT)));
  } catch {
    // private mode, blocked storage: the chat works, it just forgets on reload
  }
}

/** The last three turns as the server reads them; a reply without text is not a turn. */
function historyOf(msgs: Msg[]) {
  return msgs
    .map((m) => (m.role === "user" ? { role: "user" as const, content: m.text } : { role: "assistant" as const, content: m.reply.answer ?? "" }))
    .filter((t) => t.content)
    .slice(-6);
}

/** The NDJSON reply (see app/api/start/ask): text events to `onText`, the final reply returned. */
async function readEvents(body: ReadableStream<Uint8Array>, onText: (t: string) => void): Promise<Reply> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line) as { t?: string; text?: unknown; reply?: Reply };
      if (ev.t === "text" && typeof ev.text === "string") onText(ev.text);
      if (ev.t === "done" && ev.reply) return ev.reply;
    }
  }
  return { fallback: true };
}

const openPicker = (a: Answers = {}) => {
  window.location.hash = startHash(a);
};

export function HeroChat({ wizard }: { wizard: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  // The answer as it streams in (task_256): checked sentences from the server, replaced by the final reply.
  const [live, setLive] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);

  // Restore after hydration, not during render: the server renders an empty thread.
  useEffect(() => {
    const m = load();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot restore from sessionStorage after hydration
    if (m.length) setMsgs(m);
  }, []);

  // Scroll the thread, not the page: the Hero must not jump under the reader.
  useEffect(() => {
    const t = thread.current;
    if (t && end.current) t.scrollTop = t.scrollHeight;
  }, [msgs, busy, live]);

  const send = async (text: string) => {
    const q = text.trim().slice(0, 500);
    if (!q || busy) return;
    track("start_open", { via: "chat" });
    const before = msgs;
    const withQ: Msg[] = [...before, { role: "user", text: q }];
    setMsgs(withQ);
    setDraft("");
    setBusy(true);
    let reply: Reply;
    try {
      const res = await fetch("/api/start/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, history: historyOf(before), stream: true }),
        // The server gives up first (Claude at most 8 s, then Kimi at most 15 s) and answers {fallback: true};
        // this covers a lost connection.
        signal: AbortSignal.timeout(26_000),
      });
      reply = res.headers.get("content-type")?.includes("ndjson") && res.body ? await readEvents(res.body, setLive) : ((await res.json()) as Reply);
    } catch {
      reply = { fallback: true };
    }
    setLive("");
    const next: Msg[] = [...withQ, { role: "assistant", reply }];
    setMsgs(next);
    save(next);
    setBusy(false);
  };

  const reset = () => {
    setMsgs([]);
    save([]);
  };

  return (
    <div data-testid="hero-chat" className="mt-6 w-full max-w-[680px]">
      {(msgs.length > 0 || busy) && (
        <div className="mb-3 overflow-hidden rounded-[16px] border border-line bg-bg/60">
          {/* The thread's own bar: clearing it is one obvious click, not a link in the small print (task_259). */}
          <div className="flex items-center justify-between border-b border-line px-3 py-1.5 sm:px-4">
            <span className="text-[11.5px] font-semibold uppercase tracking-[.08em] text-tx3">Chat</span>
            <button
              type="button"
              onClick={reset}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-full border border-line2 px-2.5 py-0.5 text-[12px] text-tx2 transition hover:border-accent-line hover:text-tx disabled:opacity-50"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
              </svg>
              Clear chat
            </button>
          </div>
          <div
            ref={thread}
            data-testid="chat-thread"
            aria-live="polite"
            className="max-h-[min(60vh,520px)] space-y-2.5 overflow-y-auto overscroll-contain p-3 sm:p-4"
          >
            {msgs.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-[14px] rounded-tr-[4px] bg-accent-soft px-3.5 py-2 text-[14px] text-accent">{m.text}</div>
                </div>
              ) : (
                <Answer key={i} reply={m.reply} wizard={wizard} />
              ),
            )}
            {busy &&
              (live ? (
                <div className="max-w-[92%] space-y-2 rounded-[14px] rounded-tl-[4px] bg-s2 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-tx2" data-testid="chat-live">
                  <RichText text={live} />
                </div>
              ) : (
                <div
                  className="inline-flex max-w-[85%] items-center gap-2 rounded-[14px] rounded-tl-[4px] bg-s2 px-3.5 py-2.5 text-[13.5px] text-tx3"
                  data-testid="chat-busy"
                  role="status"
                >
                  {/* Three dots that rise in turn; still under prefers-reduced-motion (task_258). */}
                  <span className="inline-flex items-end gap-[3px]" aria-hidden>
                    {[0, 150, 300].map((d) => (
                      <span key={d} className="h-1.5 w-1.5 rounded-full bg-accent motion-safe:animate-bounce" style={{ animationDelay: `${d}ms` }} />
                    ))}
                  </span>
                  <span className="motion-safe:animate-pulse">Reading the docs…</span>
                </div>
              ))}
            <div ref={end} />
          </div>
        </div>
      )}

      <form
        className="flex items-end gap-2 rounded-[16px] border border-line2 bg-s1 px-3.5 py-2.5 shadow-[0_10px_40px_-20px_rgba(0,0,0,.6)] focus-within:border-accent-line"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(draft);
            }
          }}
          rows={1}
          maxLength={500}
          placeholder="Ask anything about unisafe…"
          aria-label="Ask a question about unisafe"
          // 16px: iOS zooms into a smaller input on focus.
          className="max-h-32 min-h-[28px] min-w-0 flex-1 resize-none bg-transparent py-1 text-[16px] leading-snug text-tx placeholder:text-tx3 focus:outline-none [field-sizing:content]"
        />
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send" className="btn-accent shrink-0 px-3.5 py-1.5 text-[13px] disabled:opacity-50">
          {busy ? "…" : "Ask"}
        </button>
      </form>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((s) => (
          <button
            key={s.label}
            type="button"
            disabled={busy}
            onClick={() => {
              if (!("wizard" in s)) return void send(s.ask);
              if (!wizard) return void send("Which strategy fits me?");
              track("start_open", { via: "quick" });
              openPicker();
            }}
            className="rounded-full border border-line2 bg-s1/70 px-3 py-1 text-[12.5px] text-tx2 transition hover:border-accent-line hover:text-tx disabled:opacity-50"
          >
            {s.label}
          </button>
        ))}
      </div>

      <p className="mt-2.5 text-[11.5px] leading-relaxed text-tx3">
        Answers come from the unisafe docs and can be wrong · not financial advice · unisafe never asks for a seed phrase or a private key.
      </p>
    </div>
  );
}

function Answer({ reply, wizard }: { reply: Reply; wizard: boolean }) {
  const bubble = "max-w-[92%] space-y-2 rounded-[14px] rounded-tl-[4px] bg-s2 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-tx2";
  const link = "text-accent underline underline-offset-2";
  if (reply.fallback)
    return (
      <div className={bubble} data-intent="fallback">
        <p>I can&apos;t answer right now. The answers to common questions are in the{" "}
          <Link href="/#faq" className={link}>
            FAQ
          </Link>
          {wizard && (
            <>
              , and the{" "}
              <button type="button" className={link} onClick={() => openPicker()}>
                strategy picker
              </button>{" "}
              works without me
            </>
          )}
          .
        </p>
      </div>
    );
  const text = reply.answer?.trim() || (reply.intent === "off_topic" ? "I can only help with unisafe here." : "That is not in the unisafe docs.");
  return (
    <div className={bubble} data-intent={reply.intent}>
      <RichText text={text} />
      {reply.intent === "unknown" && (
        <p className="text-[12.5px]">
          Try the{" "}
          <Link href="/#faq" className={link}>
            FAQ
          </Link>{" "}
          or{" "}
          <Link href="/agents" className={link}>
            the agents page
          </Link>
          .
        </p>
      )}
      {reply.intent === "wizard" && wizard && (
        <button type="button" onClick={() => openPicker(reply.answers)} className="btn-accent px-3 py-1.5 text-[12.5px]">
          Find a strategy · 4 questions
        </button>
      )}
      {!!reply.sources?.length && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line pt-2 text-[11.5px] text-tx3">
          <span>Sources:</span>
          {reply.sources.filter((s) => SAFE_URL.test(s.url)).map((s) => {
            const external = /^https?:/.test(s.url);
            return external ? (
              <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-tx2">
                {s.title} ↗
              </a>
            ) : (
              <Link key={s.id} href={s.url} className="underline underline-offset-2 hover:text-tx2">
                {s.title}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
