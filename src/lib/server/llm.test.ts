import { describe, expect, it, vi } from "vitest";
import * as z from "zod/v4";
import { chainLlm, createLlm, FIRST_LINK_TIMEOUT_MS, MAX_TIMEOUT_MS, readLlmChain, readLlmConfig, strictJsonSchema, type Llm, type LlmConfig } from "./llm";

// task_252: the wizard's LLM is configuration — vendor, model, key — and every vendor fails the same way:
// null, so the wizard falls back to its chips.

const Schema = z.object({ risk: z.enum(["none", "conservative", "aggressive"]) });
const ask = { system: "rules", user: "<user_answer>\nsafe\n</user_answer>", schema: Schema, name: "wizard_answers" };

describe("readLlmConfig", () => {
  it("is off without a key, and keeps task_243's ANTHROPIC_API_KEY working", () => {
    expect(readLlmConfig({}).config).toBeNull();
    expect(readLlmConfig({ ANTHROPIC_API_KEY: "a" }).config).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", apiKey: "a", timeoutMs: 1500, maxOutputTokens: 200, effort: "low" });
  });

  it("never sends the Anthropic key to another vendor", () => {
    expect(readLlmConfig({ LLM_PROVIDER: "kimi", ANTHROPIC_API_KEY: "a" }).config).toBeNull();
  });

  it("presets Kimi: base URL, a fast K3 model, a timeout and a budget that fit its thinking", () => {
    expect(readLlmConfig({ LLM_PROVIDER: "Kimi", LLM_API_KEY: "k" }).config).toEqual({
      provider: "kimi",
      model: "kimi-k3.1-pro",
      apiKey: "k",
      baseUrl: "https://api.moonshot.ai/v1",
      timeoutMs: 10_000,
      maxOutputTokens: 3000,
      effort: "low",
    } satisfies LlmConfig);
  });

  it("takes overrides, caps the timeout, strips a trailing slash", () => {
    const c = readLlmConfig({ LLM_PROVIDER: "kimi", LLM_API_KEY: "k", LLM_MODEL: "kimi-k3", LLM_BASE_URL: "https://x.test/v1/", LLM_TIMEOUT_MS: "99000", LLM_MAX_OUTPUT_TOKENS: "500", LLM_EFFORT: "high" }).config!;
    expect(c).toMatchObject({ model: "kimi-k3", baseUrl: "https://x.test/v1", timeoutMs: MAX_TIMEOUT_MS, maxOutputTokens: 500, effort: "high" });
  });

  it("refuses a misconfiguration with a reason that carries no secret", () => {
    const bad = [
      { LLM_PROVIDER: "gemini", LLM_API_KEY: "secret" },
      { LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "secret", LLM_MODEL: "m" },
      { LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "secret", LLM_BASE_URL: "https://x.test" },
      { LLM_PROVIDER: "kimi", LLM_API_KEY: "secret", LLM_BASE_URL: "http://plain.test" },
      { LLM_PROVIDER: "kimi", LLM_API_KEY: "secret", LLM_EFFORT: "max" },
    ];
    for (const env of bad) {
      const r = readLlmConfig(env);
      expect(r.config).toBeNull();
      expect(r.problem).toBeTruthy();
      expect(r.problem).not.toContain("secret");
    }
  });
});

describe("OpenAI-compatible (Kimi)", () => {
  const config = readLlmConfig({ LLM_PROVIDER: "kimi", LLM_API_KEY: "k" }).config!;
  const answer = (content: unknown, finish = "stop", status = 200) =>
    vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ choices: [{ finish_reason: finish, message: { content, reasoning_content: "thinking…" } }] }), { status }));

  it("posts a strict json_schema with low reasoning effort and no sampling parameters", async () => {
    const f = answer(JSON.stringify({ risk: "conservative" }));
    expect(await createLlm(config, { fetch: f as never }).json(ask)).toEqual({ risk: "conservative" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.moonshot.ai/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "kimi-k3.1-pro",
      reasoning_effort: "low",
      max_completion_tokens: 3000,
      response_format: { type: "json_schema", json_schema: { name: "wizard_answers", strict: true } },
    });
    expect(body.response_format.json_schema.schema).not.toHaveProperty("$schema");
    expect(body.response_format.json_schema.schema.properties.risk.enum).toEqual(["none", "conservative", "aggressive"]);
    for (const k of ["temperature", "top_p", "max_tokens", "thinking"]) expect(body).not.toHaveProperty(k);
    expect(body.messages).toEqual([
      { role: "system", content: "rules" },
      { role: "user", content: ask.user },
    ]);
  });

  it("returns null on HTTP error, a cut-off answer, empty content, non-JSON, a non-object or a network error", async () => {
    const cases = [
      answer(JSON.stringify({ risk: "conservative" }), "stop", 429),
      answer(JSON.stringify({ risk: "conservative" }), "length"),
      answer(null),
      answer("not json"),
      answer("[1,2]"),
      vi.fn(async () => {
        throw new DOMException("timed out", "TimeoutError");
      }),
    ];
    for (const f of cases) expect(await createLlm(config, { fetch: f as never }).json(ask)).toBeNull();
  });
});

describe("Anthropic", () => {
  const config = readLlmConfig({ ANTHROPIC_API_KEY: "a" }).config!;
  const client = (impl: () => unknown) => ({ messages: { parse: vi.fn(async () => impl()) } });

  it("asks Claude with thinking off, low effort, no sampling, no retries", async () => {
    const c = client(() => ({ stop_reason: "end_turn", parsed_output: { risk: "Conservative" } }));
    expect(await createLlm(config, { anthropic: c as never }).json(ask)).toEqual({ risk: "Conservative" });
    const [params, opts] = c.messages.parse.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(params).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 200, thinking: { type: "disabled" }, output_config: { effort: "low" } });
    expect(params).not.toHaveProperty("temperature");
    expect(opts).toEqual({ timeout: 1500, maxRetries: 0 });
  });

  it("returns null on an error, a refusal or a cut-off answer", async () => {
    for (const impl of [() => Promise.reject(new Error("timeout")), () => ({ stop_reason: "refusal", parsed_output: null }), () => ({ stop_reason: "max_tokens", parsed_output: { risk: "none" } })])
      expect(await createLlm(config, { anthropic: client(impl) as never }).json(ask)).toBeNull();
  });
});

describe("strictJsonSchema", () => {
  it("closes the object and drops $schema", () => {
    const s = strictJsonSchema(Schema);
    expect(s).not.toHaveProperty("$schema");
    expect(s).toMatchObject({ type: "object", additionalProperties: false, required: ["risk"] });
  });
});

describe("history and per-call overrides (task_255)", () => {
  it("sends earlier turns between the system prompt and the question, with the call's own budget", async () => {
    const config = readLlmConfig({ LLM_PROVIDER: "kimi", LLM_API_KEY: "k" }).config!;
    const f = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: '{"risk":"none"}' } }] })));
    await createLlm(config, { fetch: f as unknown as typeof fetch }).json({
      ...ask,
      history: [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" },
      ],
      maxOutputTokens: 1234,
      timeoutMs: 99_000,
    });
    const body = JSON.parse((f.mock.calls[0][1] as RequestInit).body as string);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(body.max_completion_tokens).toBe(1234);
  });

});

describe("streaming (task_256)", () => {
  const config = readLlmConfig({ LLM_PROVIDER: "kimi", LLM_API_KEY: "k" }).config!;

  it("streams: passes the content so far, skips the thinking, and adds up to the same object", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"risk\\":"}}]}\n\ndata: {"choices":[{"delta":{"con',
      'tent":"\\"conservative\\"}"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ];
    const body = new ReadableStream({ start(c) { for (const x of sse) c.enqueue(new TextEncoder().encode(x)); c.close(); } });
    const f = vi.fn(async (..._a: unknown[]) => new Response(body));
    const seen: string[] = [];
    const out = await createLlm(config, { fetch: f as unknown as typeof fetch }).json({ ...ask, onContent: (s) => seen.push(s) });
    expect(out).toEqual({ risk: "conservative" });
    expect(seen).toEqual(['{"risk":', '{"risk":"conservative"}']);
    expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string).stream).toBe(true);
  });

  it("a stream cut off before stop is null", async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"length"}]}\n\n')); c.close(); } });
    const f = vi.fn(async () => new Response(body));
    expect(await createLlm(config, { fetch: f as unknown as typeof fetch }).json({ ...ask, onContent: () => {} })).toBeNull();
  });
});

// task_258: Claude first, Kimi when Claude does not answer.
describe("the chain", () => {
  it("LLM_PRIMARY=anthropic puts Claude (ANTHROPIC_API_KEY only) before the configured provider", () => {
    const env = { LLM_PRIMARY: "anthropic", LLM_PROVIDER: "kimi", LLM_API_KEY: "kimi-key", ANTHROPIC_API_KEY: "claude-key" };
    const { configs } = readLlmChain(env);
    expect(configs.map((c) => [c.provider, c.model, c.apiKey])).toEqual([
      ["anthropic", "claude-haiku-5-5", "claude-key"],
      ["kimi", "kimi-k3.1-pro", "kimi-key"],
    ]);
    // Without the Anthropic key, or without the switch, the chain is Kimi alone; Kimi's key never goes to Anthropic.
    expect(readLlmChain({ ...env, ANTHROPIC_API_KEY: "" }).configs.map((c) => c.provider)).toEqual(["kimi"]);
    expect(readLlmChain({ ...env, LLM_PRIMARY: "" }).configs.map((c) => c.provider)).toEqual(["kimi"]);
    expect(readLlmChain({ LLM_PRIMARY: "anthropic", ANTHROPIC_API_KEY: "a" }).configs).toHaveLength(1);
  });

  const link = (provider: string, timeoutMs: number, maxOutputTokens: number, out: Record<string, unknown> | null) => {
    const json = vi.fn(async (..._a: unknown[]) => out);
    return { llm: { config: { provider, timeoutMs, maxOutputTokens } as LlmConfig, json } as Llm, json };
  };

  it("asks the next model when the first does not answer, each with its own budget", async () => {
    const a = link("anthropic", 1500, 200, null);
    const b = link("kimi", 10_000, 3000, { risk: "none" });
    expect(await chainLlm([a.llm, b.llm]).json({ ...ask, timeoutMs: MAX_TIMEOUT_MS, maxOutputTokens: 1200 })).toEqual({ risk: "none" });
    expect(a.json.mock.calls[0][0]).toMatchObject({ timeoutMs: FIRST_LINK_TIMEOUT_MS, maxOutputTokens: 1200 });
    expect(b.json.mock.calls[0][0]).toMatchObject({ timeoutMs: MAX_TIMEOUT_MS, maxOutputTokens: 3000 });
  });

  it("stops at the first answer, and asks nobody once the visitor left", async () => {
    const a = link("anthropic", 1500, 200, { risk: "aggressive" });
    const b = link("kimi", 10_000, 3000, { risk: "none" });
    expect(await chainLlm([a.llm, b.llm]).json(ask)).toEqual({ risk: "aggressive" });
    expect(a.json.mock.calls[0][0]).toMatchObject({ timeoutMs: 1500 });
    expect(b.json).not.toHaveBeenCalled();
    const ctl = new AbortController();
    ctl.abort();
    const c = link("anthropic", 1500, 200, null);
    expect(await chainLlm([c.llm, b.llm]).json({ ...ask, signal: ctl.signal })).toBeNull();
    expect(c.json).not.toHaveBeenCalled();
  });

  it("streams Claude's JSON as it is written", async () => {
    const config = readLlmConfig({ ANTHROPIC_API_KEY: "a" }).config!;
    const handlers: Record<string, (d: string, s: string) => void> = {};
    const stream = vi.fn(() => {
      const s = {
        on: (ev: string, fn: (d: string, s: string) => void) => ((handlers[ev] = fn), s),
        finalMessage: async () => {
          handlers.text?.('{"risk"', '{"risk"');
          handlers.text?.(':"none"}', '{"risk":"none"}');
          return { stop_reason: "end_turn", parsed_output: { risk: "none" } };
        },
      };
      return s;
    });
    const seen: string[] = [];
    const out = await createLlm(config, { anthropic: { messages: { stream } } as never }).json({ ...ask, onContent: (x) => seen.push(x) });
    expect(out).toEqual({ risk: "none" });
    expect(seen).toEqual(['{"risk"', '{"risk":"none"}']);
  });
});
