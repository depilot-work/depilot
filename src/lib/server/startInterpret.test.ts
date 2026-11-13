import { describe, expect, it, vi } from "vitest";
import { admit, cleanText, interpret, toInterpreted, type Reply } from "./startInterpret";

const reply = (over: Partial<Reply>): Reply => ({ who: "none", risk: "none", goal: "none", asset: "none", clarify: "none", faq: "none", ...over });

describe("interpret", () => {
  const llm = (impl: () => unknown) => ({ json: vi.fn(async () => impl()) }) as never;

  it("maps the answer to the wizard's values and fences the visitor's text", async () => {
    const l = llm(() => reply({ goal: "accumulate", asset: "ETH", risk: "Conservative" }));
    expect(await interpret("I want more ETH, safely", {}, l)).toEqual({ answers: { goal: "accumulate", asset: "ETH", risk: "conservative" }, clarify: null, faq: null });
    const [ask] = (l as { json: ReturnType<typeof vi.fn> }).json.mock.calls[0];
    expect(ask.user).toContain("<user_answer>\nI want more ETH, safely\n</user_answer>");
    expect(ask.system).not.toContain("I want more ETH");
    expect(ask.name).toMatch(/^[a-z_-]+$/);
  });

  it("falls back on no LLM, a failed call or an empty text", async () => {
    expect(await interpret("hi", {}, null)).toEqual({ fallback: true });
    expect(await interpret("hi", {}, llm(() => null))).toEqual({ fallback: true });
    expect(await interpret("   ", {}, llm(() => reply({})))).toEqual({ fallback: true });
  });

  it("drops values outside the wizard's lists, whatever the model returns", async () => {
    expect(await interpret("x", {}, llm(() => ({ who: "<script>", risk: 7, goal: "cash_flow", extra: "ignore me" })))).toEqual({
      answers: { goal: "cash_flow" },
      clarify: null,
      faq: null,
    });
  });

  it("passes only known values through", () => {
    expect(toInterpreted(reply({ who: "LOCAL_AGENT", clarify: "risk", faq: "is_it_safe" }))).toEqual({
      answers: { who: "local_agent" },
      clarify: "risk",
      faq: "is_it_safe",
    });
  });

  it("cleans and caps the text", () => {
    expect(cleanText("a\u0000\nb   c")).toBe("a b c");
    expect(cleanText("x".repeat(900))).toHaveLength(500);
  });
});

describe("admit", () => {
  it("lets a burst through, then throttles one client without touching another", () => {
    const t = Date.parse("2026-11-10T12:00:00Z");
    const ip = `1.2.3.${Math.random()}`;
    for (let i = 0; i < 10; i++) expect(admit(ip, t)).toBe(true);
    expect(admit(ip, t)).toBe(false);
    expect(admit(`${ip}-other`, t)).toBe(true);
  });
});
