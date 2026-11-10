import { describe, expect, it, vi } from "vitest";
import { admit, cleanText, interpret, MODEL, toInterpreted, type Reply } from "./startInterpret";

const reply = (over: Partial<Reply>): Reply => ({ who: "none", risk: "none", goal: "none", asset: "none", clarify: "none", faq: "none", ...over });
const client = (impl: () => unknown) => ({ messages: { parse: vi.fn(async () => impl()) } }) as never;

describe("interpret", () => {
  it("maps the parsed reply to answers and sends no sampling parameters", async () => {
    const c = client(() => ({ stop_reason: "end_turn", parsed_output: reply({ goal: "accumulate", asset: "ETH", risk: "Conservative" }) }));
    expect(await interpret("I want more ETH, safely", {}, c)).toEqual({ answers: { goal: "accumulate", asset: "ETH", risk: "conservative" }, clarify: null, faq: null });
    const [params, opts] = (c as { messages: { parse: ReturnType<typeof vi.fn> } }).messages.parse.mock.calls[0];
    expect(params).toMatchObject({ model: MODEL, thinking: { type: "disabled" }, output_config: { effort: "low" } });
    expect(params).not.toHaveProperty("temperature");
    expect(opts).toEqual({ timeout: 1500, maxRetries: 0 });
    expect(params.messages[0].content).toContain("<user_answer>\nI want more ETH, safely\n</user_answer>");
  });

  it("falls back on no client, an error, a refusal or a cut-off answer", async () => {
    expect(await interpret("hi", {}, null)).toEqual({ fallback: true });
    expect(await interpret("hi", {}, client(() => Promise.reject(new Error("timeout"))))).toEqual({ fallback: true });
    expect(await interpret("hi", {}, client(() => ({ stop_reason: "refusal", parsed_output: null })))).toEqual({ fallback: true });
    expect(await interpret("hi", {}, client(() => ({ stop_reason: "max_tokens", parsed_output: reply({}) })))).toEqual({ fallback: true });
    expect(await interpret("   ", {}, client(() => ({})))).toEqual({ fallback: true });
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
