"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CHAIN_BY_ID, type SupportedChainId } from "@config/chains";
import { Modal } from "@/components/ui/Modal";
import { track } from "@/lib/analytics";
import { FAQ, type FaqId } from "@/lib/start/faq";
import {
  labelOf,
  matchStrategies,
  nextQuestion,
  ORDER,
  parseStartHash,
  QUESTIONS,
  QUICK_STARTS,
  startHash,
  type Answers,
  type Match,
  type Option,
  type QuestionKey,
  type StartItem,
  type Who,
} from "@/lib/start/model";

// The newcomer entry on the landing (task_243): a composer in the Hero — a text field and quick-start
// chips — that opens a conversation in a dialog. Four questions, each answered by a chip or in words
// (POST /api/start/interpret), then the Think Tank strategies whose profile fits, with the next step for
// whoever runs it. Answers live in the URL hash (#start?…), so a link reopens the same conversation.
//
// `inline` is false while the shelf carries no profiles: the composer is not shown, but a #start link
// still opens the dialog (to preview it before the factory publishes).

type Note = { after: QuestionKey | null; text: string; tone?: "warn" };

const chainName = (id: number) => CHAIN_BY_ID[id as SupportedChainId]?.name ?? `chain ${id}`;
const pct = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : ""}${x.toFixed(1)}%`);

export function StartWizard({ items, inline }: { items: StartItem[]; inline: boolean }) {
  const [open, setOpen] = useState(false);
  const [answers, setAnswers] = useState<Answers>({});
  const [notes, setNotes] = useState<Note[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);

  // A #start link opens the dialog with its answers — on load and on a later hash change.
  useEffect(() => {
    const fromHash = () => {
      const a = parseStartHash(window.location.hash);
      if (!a) return;
      setAnswers(a);
      setNotes([]);
      setOpen(true);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  // While open, the hash mirrors the answers; replaceState, so Back leaves the page rather than
  // stepping through every chip.
  useEffect(() => {
    if (!open) return;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${startHash(answers)}`);
  }, [open, answers]);

  const close = useCallback(() => {
    setOpen(false);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }, []);

  const answer = (patch: Answers, via: "chip" | "text" | "quick") => {
    const next = { ...answers, ...patch };
    for (const k of ORDER) if (patch[k] !== undefined) track("start_answer", { question: k, answer: String(patch[k]), via });
    if (!nextQuestion(next) && nextQuestion(answers)) {
      const m = matchStrategies(items, next);
      track("start_result", { strategies: m.length, exact: m.some((x) => x.exact) ? 1 : 0, who: next.who ?? "" });
    }
    setAnswers(next);
  };

  const change = (k: QuestionKey) => {
    setAnswers((a) => {
      const next = { ...a };
      // Undo this answer and everything asked after it: the conversation resumes from here.
      for (const key of ORDER.slice(ORDER.indexOf(k))) delete next[key];
      return next;
    });
    setNotes((n) => n.filter((x) => x.after === null || ORDER.indexOf(x.after) < ORDER.indexOf(k)));
  };

  const send = async (text: string, from: "composer" | "dialog") => {
    const t = text.trim();
    if (!t) return;
    setDraft("");
    if (from === "composer") setOpen(true);
    const at = lastAnswered(answers);
    setNotes((n) => [...n, { after: at, text: `“${t.length > 120 ? `${t.slice(0, 117)}…` : t}”`, tone: undefined }]);
    setThinking(true);
    try {
      const res = await fetch("/api/start/interpret", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: t, answers }),
        // The server gives up first (LLM_TIMEOUT_MS, at most 15 s — a reasoning model such as Kimi K3 thinks for
        // seconds; task_252) and answers `{fallback: true}`; this only covers a lost connection.
        signal: AbortSignal.timeout(17_000),
      });
      const r = (await res.json()) as { fallback?: boolean; answers?: Answers; clarify?: QuestionKey | null; faq?: FaqId | null };
      if (r.fallback) {
        setNotes((n) => [...n, { after: at, text: "I could not read that one — pick one of the options instead.", tone: "warn" }]);
        return;
      }
      const got = r.answers ?? {};
      const filled = ORDER.filter((k) => got[k] !== undefined);
      if (filled.length) answer(got, "text");
      const lines: string[] = [];
      if (filled.length) lines.push(`Got it: ${filled.map((k) => `${QUESTIONS[k].ask.replace(/\?$/, "")} → ${labelOf(k, got[k] as never)}`).join("; ")}.`);
      if (r.faq) lines.push(FAQ[r.faq].a);
      if (r.clarify && !filled.length) lines.push(`Not sure I understood. ${QUESTIONS[r.clarify].ask} Pick the closest below.`);
      if (!lines.length) lines.push("Not sure I understood — pick one of the options instead.");
      setNotes((n) => [...n, { after: at, text: lines.join(" ") }]);
    } catch {
      setNotes((n) => [...n, { after: at, text: "That did not go through — pick one of the options instead.", tone: "warn" }]);
    } finally {
      setThinking(false);
    }
  };

  const current = nextQuestion(answers);
  const matches = current === null ? matchStrategies(items, answers) : [];

  return (
    <>
      {inline && (
        <div data-testid="start-composer" className="mt-6 max-w-[620px]">
          <div className="text-[12.5px] font-semibold text-tx">New to this? Tell us what you want — we&apos;ll pick a strategy.</div>
          <form
            className="mt-2 flex items-center gap-2 rounded-[14px] border border-line2 bg-s1 px-3 py-2 focus-within:border-accent-line"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) void send(draft, "composer");
              else setOpen(true);
            }}
          >
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={() => track("start_open", { via: "composer" })}
              maxLength={500}
              placeholder="e.g. I have 2 ETH and want steady income without much risk"
              aria-label="Tell us what you want from your money"
              className="min-w-0 flex-1 bg-transparent text-[14px] text-tx placeholder:text-tx3 focus:outline-none"
            />
            <button type="submit" className="btn-accent shrink-0 px-3 py-1.5 text-[12.5px]">
              {draft.trim() ? "Ask" : "Start"}
            </button>
          </form>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {QUICK_STARTS.map((q) => (
              <button
                key={q.label}
                onClick={() => {
                  track("start_open", { via: "quick" });
                  setAnswers(q.answers);
                  setNotes([]);
                  for (const k of ORDER) if (q.answers[k]) track("start_answer", { question: k, answer: String(q.answers[k]), via: "quick" });
                  setOpen(true);
                }}
                className="rounded-full border border-line2 bg-s1/70 px-3 py-1 text-[12px] text-tx2 transition hover:border-accent-line hover:text-tx"
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <Modal open={open} onClose={close}>
        <div role="dialog" aria-modal="true" aria-labelledby="start-title" data-testid="start-dialog" className="flex max-h-[calc(100dvh-2rem)] flex-col">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <div id="start-title" className="text-[14px] font-semibold">
              Find a strategy · 4 questions
            </div>
            <button onClick={close} aria-label="Close" className="px-1 text-[20px] leading-none text-tx3 hover:text-tx">
              ×
            </button>
          </div>

          <Feed answers={answers} notes={notes} current={current} onAnswer={(p) => answer(p, "chip")} onChange={change} />

          {current === null && <Results matches={matches} answers={answers} onChange={change} />}

          <form
            className="flex items-center gap-2 border-t border-line px-4 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft, "dialog");
            }}
          >
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={500}
              disabled={thinking}
              placeholder={current ? "Or answer in your own words…" : "Ask anything about these strategies…"}
              aria-label="Answer in your own words"
              className="min-w-0 flex-1 rounded-[10px] border border-line2 bg-bg px-3 py-2 text-[13.5px] text-tx placeholder:text-tx3 focus:border-accent-line focus:outline-none"
            />
            <button type="submit" disabled={thinking || !draft.trim()} className="btn-accent shrink-0 px-3 py-2 text-[12.5px] disabled:opacity-50">
              {thinking ? "…" : "Send"}
            </button>
          </form>
        </div>
      </Modal>
    </>
  );
}

function lastAnswered(a: Answers): QuestionKey | null {
  const done = ORDER.filter((k) => a[k] !== undefined);
  return done.length ? done[done.length - 1] : null;
}

function Bot({ children, tone }: { children: React.ReactNode; tone?: "warn" }) {
  return <div className={`max-w-[88%] rounded-[14px] rounded-tl-[4px] bg-s2 px-3.5 py-2.5 text-[13.5px] leading-relaxed ${tone === "warn" ? "text-warn" : "text-tx"}`}>{children}</div>;
}

function Me({ children, onChange }: { children: React.ReactNode; onChange?: () => void }) {
  return (
    <div className="flex items-center justify-end gap-2">
      {onChange && (
        <button onClick={onChange} className="text-[11.5px] text-tx3 underline underline-offset-2 hover:text-tx">
          change
        </button>
      )}
      <div className="max-w-[80%] rounded-[14px] rounded-tr-[4px] bg-accent-soft px-3.5 py-2 text-[13.5px] font-medium text-accent">{children}</div>
    </div>
  );
}

function Feed({
  answers,
  notes,
  current,
  onAnswer,
  onChange,
}: {
  answers: Answers;
  notes: Note[];
  current: QuestionKey | null;
  onAnswer: (a: Answers) => void;
  onChange: (k: QuestionKey) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: an arrow that returns scrollIntoView's result hands React a "cleanup". Recent Chrome
  // returns a Promise from scroll methods, and React then throws "destroy is not a function".
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [answers, notes, current]);
  const notesAfter = (k: QuestionKey | null) => notes.filter((n) => n.after === k).map((n, i) => <Bot key={`${k}-${i}`} tone={n.tone}>{n.text}</Bot>);
  return (
    <div className="min-h-[180px] flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
      <Bot>Hi! Four quick questions and I&apos;ll show the strategies that fit. Tap an option or answer in your own words below.</Bot>
      {notesAfter(null)}
      {ORDER.filter((k) => answers[k] !== undefined).map((k) => (
        <div key={k} className="space-y-2.5">
          <Bot>{QUESTIONS[k].ask}</Bot>
          <Me onChange={() => onChange(k)}>{labelOf(k, answers[k] as never)}</Me>
          {notesAfter(k)}
        </div>
      ))}
      {current && (
        <div className="space-y-2">
          <Bot>{QUESTIONS[current].ask}</Bot>
          <div className="grid gap-1.5 sm:grid-cols-1">
            {(QUESTIONS[current].options as Option<string>[]).map((o) => (
              <button
                key={o.value}
                data-option={o.value}
                onClick={() => onAnswer({ [current]: o.value } as Answers)}
                className="rounded-[12px] border border-line2 bg-s1 px-3.5 py-2.5 text-left transition hover:border-accent-line"
              >
                <div className="text-[13.5px] font-semibold text-tx">{o.label}</div>
                <div className="mt-0.5 text-[12px] leading-snug text-tx3">{o.hint}</div>
              </button>
            ))}
          </div>
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

const NEXT_STEP: Record<Who, string> = {
  self: "Create a vault for it, then place the liquidity as the playbook says. Turn on the Depilot Watcher for Telegram signals if you like (2 USDC per 30 days).",
  local_agent:
    "Create a vault for it and place the first liquidity. The vault page then shows one command that hands the strategy to your own agent (depilot-operator). It may rebalance, never withdraw.",
  envelop_watch:
    "Create a vault for it and place the first liquidity. Then turn on the Depilot Watcher on the vault page: Depilot watches and messages you in Telegram when the strategy calls for a step — you sign it. 2 USDC per 30 days.",
};

export function Results({ matches, answers, onChange }: { matches: Match[]; answers: Answers; onChange: (k: QuestionKey) => void }) {
  const who = answers.who ?? "self";
  if (!matches.length) {
    return (
      <div data-testid="start-results" className="space-y-2 border-t border-line px-4 py-4 text-[13px] leading-relaxed text-tx2">
        <p>
          <span className="font-semibold text-tx">No tested strategy fits all four answers yet.</span> The Depilot Think Tank adds new ones as
          they pass their tests.
        </p>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => onChange("risk")} className="btn-secondary px-3 py-1.5 text-[12px]">
            Try another risk level
          </button>
          <button onClick={() => onChange("goal")} className="btn-secondary px-3 py-1.5 text-[12px]">
            Try another goal
          </button>
          <Link href="/strategies" className="btn-secondary px-3 py-1.5 text-[12px]">
            See all strategies
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div data-testid="start-results" className="space-y-2.5 border-t border-line px-4 py-4">
      <div className="text-[12.5px] text-tx2">
        {matches[0].exact ? (matches.length === 1 ? "This one fits:" : `These ${matches.length} fit:`) : "Nothing fits exactly; the closest:"}
      </div>
      {matches.map(({ strategy: s, exact, differs }) => (
        <div key={s.id} data-strategy={s.id} className="rounded-[14px] border border-line2 bg-s1 px-4 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <Link href={`/strategies/${s.slug}`} className="text-[14px] font-semibold text-tx hover:underline">
              {s.title}
            </Link>
            <span className="text-[11.5px] text-tx3">
              {s.pair} · {chainName(s.chainId)}
            </span>
          </div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-tx2">{s.profile.why}</p>
          <p className="mt-1 text-[11.5px] text-tx3">
            Backtest{s.backtest.horizon ? ` (${s.backtest.horizon})` : ""}: {pct(s.backtest.returnPct)}
            {s.backtest.hodlPct !== null ? ` vs ${pct(s.backtest.hodlPct)} holding` : ""}
            {s.backtest.worstDrawdownPct !== null ? ` · worst drop ${s.backtest.worstDrawdownPct.toFixed(1)}%` : ""} · {s.stage === "paper" ? "now in a paper run" : `live: ${s.stage}`}. Tested, not promised.
          </p>
          {!exact && <p className="mt-1 text-[11.5px] text-warn">Differs in: {differs.map((k) => QUESTIONS[k].ask.replace(/\?$/, "").toLowerCase()).join(", ")}.</p>}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Link
              href={`/app?strategy=${s.slug}`}
              prefetch={false}
              onClick={() => track("start_next", { strategy: s.id, who })}
              className="btn-accent px-3 py-1.5 text-[12.5px]"
            >
              Create a vault for it
            </Link>
            <Link href={`/strategies/${s.slug}`} className="text-[12.5px] text-tx2 underline underline-offset-2 hover:text-tx">
              How it works
            </Link>
          </div>
        </div>
      ))}
      <p className="text-[12px] leading-relaxed text-tx3">{NEXT_STEP[who]}</p>
    </div>
  );
}
