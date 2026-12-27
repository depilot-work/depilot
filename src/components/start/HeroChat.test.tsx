import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HeroChat, RichText } from "./HeroChat";
import { track } from "@/lib/analytics";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
import type { StartItem } from "@/lib/start/model";

const ITEMS: StartItem[] = [
  {
    id: "eth-steady",
    slug: "eth-steady",
    title: "ETH steady fees",
    pair: "ETH/USDC",
    chainId: 8453,
    stage: "paper",
    early: false,
    feeAprPct: null,
    backtest: { returnPct: 3, hodlPct: 1, beatsHodlShare: 0.6, worstDrawdownPct: 4, horizon: "30d" },
    operatorActs: false,
    profile: { risk: "conservative", objective: ["cash_flow"], accumulates: null, entry_assets: ["ETH", "stable"], why: "Wide range, few moves." },
  },
];

// task_255: the Hero chat renders a model's words as text and the server's links only.

const reply = (body: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body)));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.location.hash = "";
});

describe("RichText", () => {
  it("renders paragraphs, lists and bold as nodes, and markup as text", () => {
    const { container } = render(<RichText text={"A **Manager** <img src=x onerror=alert(1)>\n\n- one\n- two"} />);
    expect(container.querySelector("strong")?.textContent).toBe("Manager");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x");
  });
});

describe("HeroChat", () => {
  it("asks from a suggestion and shows the answer with its sources", async () => {
    const f = reply({ intent: "answer", answer: "A Manager is a wallet that is an NFT.", sources: [{ id: "faq_1", title: "What is unisafe?", url: "/#faq" }], answers: {} });
    render(<HeroChat items={ITEMS} />);
    fireEvent.click(screen.getByRole("button", { name: "What is a manager?" }));
    await screen.findByText("A Manager is a wallet that is an NFT.");
    expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({ question: "What is a manager and what is it for?", history: [], stream: true });
    expect(screen.getByRole("link", { name: "What is unisafe?" }).getAttribute("href")).toBe("/#faq");
  });

  it("sends the earlier turns as history", async () => {
    const f = reply({ intent: "answer", answer: "First.", sources: [{ id: "faq_1", title: "t", url: "/#faq" }], answers: {} });
    render(<HeroChat items={ITEMS} />);
    const box = screen.getByRole("textbox", { name: "Ask a question about Depilot" });
    fireEvent.change(box, { target: { value: "one" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText("First.");
    fireEvent.change(box, { target: { value: "two" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    expect(JSON.parse((f.mock.calls[1][1] as RequestInit).body as string).history).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "First." },
    ]);
  });

  it("drops a source link that is not the site's (a tampered sessionStorage)", async () => {
    reply({ intent: "answer", answer: "x", sources: [{ id: "a", title: "evil", url: "javascript:alert(1)" }, { id: "b", title: "ext", url: "//evil.test" }], answers: {} });
    render(<HeroChat items={ITEMS} />);
    fireEvent.click(screen.getByRole("button", { name: "Is it safe?" }));
    await screen.findByText("x");
    expect(screen.queryByText("evil")).toBeNull();
    expect(screen.queryByText("ext")).toBeNull();
  });

  it("fills the picker from what the visitor said and asks only what is left, in the chat (task_261)", async () => {
    reply({ intent: "wizard", answer: "Strategies show their backtests.", sources: [{ id: "site_strategies", title: "s", url: "/strategies" }], answers: { risk: "conservative", asset: "ETH" } });
    render(<HeroChat items={ITEMS} />);
    const box = screen.getByRole("textbox", { name: "Ask a question about Depilot" });
    fireEvent.change(box, { target: { value: "I have ETH and want low risk" } });
    fireEvent.submit(box.closest("form")!);
    await screen.findByText("Strategies show their backtests.");
    // asset and risk are known: the chat goes on with the goal, then who runs it, then the strategies
    expect(screen.getByTestId("chat-ask").getAttribute("data-question")).toBe("goal");
    fireEvent.click(screen.getByRole("button", { name: /Steady fees/ }));
    expect(screen.getByTestId("chat-ask").getAttribute("data-question")).toBe("who");
    fireEvent.click(screen.getByRole("button", { name: /I will, myself/ }));
    expect(screen.queryByTestId("chat-ask")).toBeNull();
    expect(screen.getByTestId("chat-results").textContent).toContain("ETH steady fees");
    expect(screen.getByRole("link", { name: "Create a vault for it" }).getAttribute("href")).toBe("/app?strategy=eth-steady");
    expect(window.location.hash).toBe("");
  });

  it("the picker chip starts the four questions in the chat, without a call", () => {
    const f = vi.spyOn(globalThis, "fetch");
    render(<HeroChat items={ITEMS} />);
    expect(screen.queryByTestId("chat-ask")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pick a strategy for me" }));
    expect(screen.getByTestId("chat-ask").getAttribute("data-question")).toBe("asset");
    expect(screen.getByText(/Four quick questions/)).toBeTruthy();
    expect(f).not.toHaveBeenCalled();
  });

  it("asks the first question after any answer, and nothing when there are no strategies", async () => {
    reply({ intent: "answer", answer: "A Manager is a wallet.", sources: [{ id: "faq_1", title: "t", url: "/#faq" }], answers: {} });
    const { unmount } = render(<HeroChat items={ITEMS} />);
    fireEvent.click(screen.getByRole("button", { name: "What is a manager?" }));
    await screen.findByText("A Manager is a wallet.");
    expect(screen.getByTestId("chat-ask").getAttribute("data-question")).toBe("asset");
    unmount();
    sessionStorage.clear();
    vi.restoreAllMocks();
    reply({ intent: "answer", answer: "A Manager is a wallet.", sources: [{ id: "faq_1", title: "t", url: "/#faq" }], answers: {} });
    render(<HeroChat items={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "What is a manager?" }));
    await screen.findByText("A Manager is a wallet.");
    expect(screen.queryByTestId("chat-ask")).toBeNull();
  });

  it("falls back to the FAQ when the server cannot answer", async () => {
    reply({ fallback: true });
    render(<HeroChat items={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Is it safe?" }));
    await screen.findByText(/can.t answer right now/);
    expect(screen.getByRole("link", { name: "FAQ" }).getAttribute("href")).toBe("/#faq");
  });

  it("shows the streamed sentences, then replaces them with the final reply (task_256)", async () => {
    let push!: (s: string) => void;
    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        push = (x) => c.enqueue(new TextEncoder().encode(x));
        end = () => c.close();
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
    render(<HeroChat items={ITEMS} />);
    fireEvent.click(screen.getByRole("button", { name: "Is it safe?" }));
    push('{"t":"start"}\n{"t":"text","text":"Non-custodial."}\n');
    expect((await screen.findByTestId("chat-live")).textContent).toBe("Non-custodial.");
    push('{"t":"done","reply":{"intent":"unknown","answer":"","sources":[],"answers":{}}}\n');
    end();
    await screen.findByText("That is not in the Depilot docs.");
    expect(screen.queryByTestId("chat-live")).toBeNull();
    expect(screen.queryByText("Non-custodial.")).toBeNull();
  });

  it("clears the thread and its stored copy from the thread's own bar (task_259)", async () => {
    reply({ intent: "answer", answer: "Kept.", sources: [{ id: "faq_1", title: "t", url: "/#faq" }], answers: {} });
    render(<HeroChat items={ITEMS} />);
    fireEvent.click(screen.getByRole("button", { name: "Is it safe?" }));
    await screen.findByText("Kept.");
    expect(sessionStorage.getItem("unisafe.chat.v2")).toContain("Kept.");
    fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));
    expect(screen.queryByTestId("chat-thread")).toBeNull();
    expect(JSON.parse(sessionStorage.getItem("unisafe.chat.v2") ?? "{}").msgs).toEqual([]);
  });

  it("counts each question by the kind of answer and its time, never its text (task_265)", async () => {
    reply({ intent: "answer", answer: "A Manager is a wallet.", sources: [{ id: "faq_1", title: "t", url: "/#faq" }], answers: {} });
    render(<HeroChat items={ITEMS} />);
    fireEvent.click(screen.getByRole("button", { name: "What is a manager?" }));
    await screen.findByText("A Manager is a wallet.");
    const calls = vi.mocked(track).mock.calls;
    const ask = calls.find(([e]) => e === "chat_ask")![1] as { intent: string; ms: number; via: string };
    expect(ask).toMatchObject({ intent: "answer", via: "chip" });
    expect(ask.ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(calls)).not.toContain("What is a manager");
    expect(calls.some(([e, p]) => e === "chat_question" && (p as { question: string }).question === "asset")).toBe(true);
  });
});
