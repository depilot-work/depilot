"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { track } from "@/lib/analytics";
import {
  cleanAnswers,
  labelOf,
  matchStrategies,
  ORDER,
  QUESTIONS,
  type Answers,
  type Option,
  type QuestionKey,
  type StartItem,
} from "@/lib/start/model";
import { Results } from "./StartWizard";

// The Hero chat (task_255): ask anything about unisafe, answered from the site's docs and the Envelop skill
// (POST /api/start/ask). Decision by stack-advisor 2026-11-14: the chat sits IN the Hero, under the H1, as a
// familiar composer with suggestion chips; the conversation unrolls in place, no dialog. The four-question
// strategy picker stays a path out of it: a chip, or a button when the visitor said what they want.
//
// The model's text is rendered as text — paragraphs, "- " lists and **bold**, built as React nodes, never as
// HTML — and its links are the server's, from the cited sources. The disclaimer is ours, not the model's.

type Source = { id: string; title: string; url: string };
type Reply = { fallback?: boolean; intent?: "answer" | "wizard" | "unknown" | "off_topic"; answer?: string; sources?: Source[]; answers?: Answers };
// The thread: the visitor's words, the model's replies, and the strategy picker's questions asked in the chat
// itself (task_261): `q` is a question the visitor answered (their answer follows as a user turn), `results`
// the strategies that fit once all four are known.
type Msg = { role: "user"; text: string } | { role: "assistant"; reply: Reply } | { role: "q"; key: QuestionKey } | { role: "results"; answers: Answers };

const STORE = "unisafe.chat.v2";

// The order the chat asks in (task_261): what you hold and how much risk you take come first — that is what a
// newcomer can answer — then the goal, then who runs it. The dialog behind #start keeps its own order.
export const CHAT_ORDER: readonly QuestionKey[] = ["asset", "risk", "goal", "who"];
const missing = (a: Answers) => CHAT_ORDER.find((k) => a[k] === undefined) ?? null;
// The server sends only these; the thread is also restored from sessionStorage, which is not the server.
const SAFE_URL = /^(\/(?!\/)|https:\/\/gitlab\.com\/envelop\/)/;
const MAX_KEPT = 12;

const SUGGESTIONS = [
  { label: "What is a manager?", ask: "What is a manager and what is it for?" },
  { label: "Is it safe?", ask: "Is Depilot safe? Who controls my funds?" },
  { label: "Pick a strategy for me", wizard: true },
  { label: "Use it with my AI agent", ask: "How do I use Depilot with my own AI agent?" },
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

type Saved = { msgs: Msg[]; answers: Answers; started: boolean };
const EMPTY: Saved = { msgs: [], answers: {}, started: false };

function load(): Saved {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as Partial<Saved> | null;
    if (!v || !Array.isArray(v.msgs)) return EMPTY;
    // Restored from storage, which is not the server: keep only well-formed turns and known answers.
    const msgs = v.msgs.slice(-MAX_KEPT).flatMap((m): Msg[] => {
      if (m?.role === "user" && typeof m.text === "string") return [m];
      if (m?.role === "assistant" && m.reply && typeof m.reply === "object") return [m];
      if (m?.role === "q" && ORDER.includes(m.key)) return [m];
      if (m?.role === "results" && m.answers) return [{ role: "results", answers: cleanAnswers(m.answers as Record<string, unknown>) }];
      return [];
    });
    return { msgs, answers: cleanAnswers((v.answers ?? {}) as Record<string, unknown>), started: v.started === true };
  } catch {
    return EMPTY;
  }
}

function save(s: Saved) {
  try {
    sessionStorage.setItem(STORE, JSON.stringify({ ...s, msgs: s.msgs.slice(-MAX_KEPT) }));
  } catch {
    // private mode, blocked storage: the chat works, it just forgets on reload
  }
}

/** The last three turns as the server reads them; a reply without text is not a turn. */
type Turn = { role: "user" | "assistant"; content: string };

function historyOf(msgs: Msg[]): Turn[] {
  return msgs
    .flatMap((m): Turn[] =>
      m.role === "user"
        ? [{ role: "user" as const, content: m.text }]
        : m.role === "assistant"
          ? [{ role: "assistant" as const, content: m.reply.answer ?? "" }]
          : m.role === "q"
            ? [{ role: "assistant" as const, content: QUESTIONS[m.key].ask }]
            : [],
    )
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

const complete = (a: Answers) => missing(a) === null;

export function HeroChat({ items }: { items: StartItem[] }) {
  // The picker is offered once the Think Tank shelf carries strategy profiles (task_243).
  const wizard = items.length > 0;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [answers, setAnswers] = useState<Answers>({});
  // The visitor asked to be guided before asking anything ("Pick a strategy for me").
  const [started, setStarted] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  // The answer as it streams in (task_256): checked sentences from the server, replaced by the final reply.
  const [live, setLive] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);

  // Restore after hydration, not during render: the server renders an empty thread.
  useEffect(() => {
    const v = load();
    /* eslint-disable react-hooks/set-state-in-effect -- one-shot restore from sessionStorage after hydration */
    setMsgs(v.msgs);
    setAnswers(v.answers);
    setStarted(v.started);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const commit = (next: Saved) => {
    setMsgs(next.msgs);
    setAnswers(next.answers);
    setStarted(next.started);
    save(next);
  };

  /** New answers in: the merged set, and the strategies that fit once all four are known. */
  const withAnswers = (thread: Msg[], got: Answers, via: "chip" | "text"): Saved => {
    const merged = { ...answers, ...got };
    for (const k of ORDER) if (got[k] !== undefined && got[k] !== answers[k]) track("start_answer", { question: k, answer: String(got[k]), via });
    if (!wizard || !complete(merged) || complete(answers)) return { msgs: thread, answers: merged, started };
    const m = matchStrategies(items, merged);
    track("start_result", { strategies: m.length, exact: m.some((x) => x.exact) ? 1 : 0, who: merged.who ?? "" });
    return { msgs: [...thread, { role: "results", answers: merged }], answers: merged, started };
  };

  const pick = (key: QuestionKey, value: string) => {
    const got = { [key]: value } as Answers;
    commit(withAnswers([...msgs, { role: "q", key }, { role: "user", text: labelOf(key, value as never) }], got, "chip"));
  };

  /** Ask a question of the four again: its answer goes, the chat asks it next. */
  const change = (key: QuestionKey) => {
    const next = { ...answers };
    delete next[key];
    commit({ msgs, answers: next, started: true });
  };

  // Scroll the thread, not the page: the Hero must not jump under the reader.
  useEffect(() => {
    const t = thread.current;
    if (t && end.current) t.scrollTop = t.scrollHeight;
  }, [msgs, busy, live]);

  const send = async (text: string, via: "chip" | "text" = "text") => {
    const q = text.trim().slice(0, 500);
    if (!q || busy) return;
    track("start_open", { via: "chat" });
    const t0 = performance.now();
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
    track("chat_ask", { intent: reply.fallback ? "fallback" : (reply.intent ?? "unknown"), ms: Math.round(performance.now() - t0), via });
    // What the visitor said about their money fills the picker's answers; the chat then asks only what is left.
    const got = reply.fallback ? {} : cleanAnswers((reply.answers ?? {}) as Record<string, unknown>);
    commit(withAnswers([...withQ, { role: "assistant", reply }], got, "text"));
    setBusy(false);
  };

  const reset = () => commit(EMPTY);

  const open = missing(answers);
  const shownKey = wizard && !busy && open !== null && (msgs.length > 0 || started) ? `${open}:${JSON.stringify(answers)}` : null;
  // The picker's next question in the chat, counted once per question per set of answers (task_265).
  useEffect(() => {
    if (shownKey) track("chat_question", { question: shownKey.split(":")[0] });
  }, [shownKey]);
  // The next of the four questions sits under the last reply, as the chat's own next line (task_261): the chat's
  // job is to bring a newcomer to a strategy and a Manager, so after each answer it asks the next thing it needs.
  const asking = shownKey !== null;

  return (
    <div data-testid="hero-chat" className="mt-6 w-full max-w-[680px]">
      {(msgs.length > 0 || busy || asking) && (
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
              ) : m.role === "q" ? (
                <div key={i} className={BUBBLE}>
                  {QUESTIONS[m.key].ask}
                </div>
              ) : m.role === "results" ? (
                <div key={i} data-testid="chat-results" className="-mx-1 overflow-hidden rounded-[14px] border border-line bg-s1/40 [&>[data-testid=start-results]]:border-t-0">
                  <Results matches={matchStrategies(items, m.answers)} answers={m.answers} onChange={change} />
                </div>
              ) : (
                <Answer key={i} reply={m.reply} />
              ),
            )}
            {asking && open && <Ask question={open} first={!Object.keys(answers).length} afterReply={msgs.length > 0} onPick={pick} />}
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
          placeholder="Ask anything about Depilot…"
          aria-label="Ask a question about Depilot"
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
              if (!("wizard" in s)) return void send(s.ask, "chip");
              if (!wizard) return void send("Which strategy fits me?");
              track("start_open", { via: "quick" });
              // Once all four are answered the chip starts over: a new set of answers, new strategies.
              commit({ msgs, answers: complete(answers) ? {} : answers, started: true });
            }}
            className="rounded-full border border-line2 bg-s1/70 px-3 py-1 text-[12.5px] text-tx2 transition hover:border-accent-line hover:text-tx disabled:opacity-50"
          >
            {s.label}
          </button>
        ))}
      </div>

      <p className="mt-2.5 text-[11.5px] leading-relaxed text-tx3">
        Answers come from the Depilot docs and can be wrong · not financial advice · Depilot never asks for a seed phrase or a private key.
      </p>
    </div>
  );
}

const BUBBLE = "max-w-[92%] space-y-2 rounded-[14px] rounded-tl-[4px] bg-s2 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-tx2";

/** One of the picker's four questions, asked in the chat with its options as buttons; words work too. */
function Ask({ question, first, afterReply, onPick }: { question: QuestionKey; first: boolean; afterReply: boolean; onPick: (k: QuestionKey, v: string) => void }) {
  const q = QUESTIONS[question];
  return (
    <div data-testid="chat-ask" data-question={question} className={BUBBLE}>
      {first && (
        <p className="text-tx">
          {afterReply ? "Want me to find a tested strategy for you? " : "Let's find a tested strategy for you. "}
          Four quick questions, then a Manager set up for it.
        </p>
      )}
      <p className="font-semibold text-tx">{q.ask}</p>
      <div className="grid gap-1.5 sm:grid-cols-3">
        {(q.options as Option<string>[]).map((o) => (
          <button
            key={o.value}
            type="button"
            data-option={o.value}
            onClick={() => onPick(question, o.value)}
            className="rounded-[12px] border border-line2 bg-s1 px-3 py-2 text-left transition hover:border-accent-line"
          >
            <div className="text-[13px] font-semibold text-tx">{o.label}</div>
            <div className="mt-0.5 text-[11.5px] leading-snug text-tx3">{o.hint}</div>
          </button>
        ))}
      </div>
      <p className="text-[11.5px] text-tx3">Or answer in your own words below — or just ask anything.</p>
    </div>
  );
}

function Answer({ reply }: { reply: Reply }) {
  const bubble = BUBBLE;
  const link = "text-accent underline underline-offset-2";
  if (reply.fallback)
    return (
      <div className={bubble} data-intent="fallback">
        <p>I can&apos;t answer right now. The answers to common questions are in the{" "}
          <Link href="/#faq" className={link}>
            FAQ
          </Link>
          .
        </p>
      </div>
    );
  const text = reply.answer?.trim() || (reply.intent === "off_topic" ? "I can only help with Depilot here." : "That is not in the Depilot docs.");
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
