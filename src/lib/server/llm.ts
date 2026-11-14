import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod/v4";

// The site's one server-side LLM call, any vendor (task_252). Decision by stack-advisor 2026-11-13: a thin
// adapter over two protocols and no new dependency — the Anthropic SDK for `anthropic`, one plain
// `fetch` of `/chat/completions` for every OpenAI-compatible API (Kimi, DeepSeek, OpenAI, OpenRouter…).
// The caller gives a zod schema, sent as the vendor's structured-output format. What comes back is a
// plain JSON object, not yet trusted: the caller re-checks every field against its own lists (an API may
// change an enum value's case, and a vendor's "strict" is its promise, not ours). No retries, a hard timeout, and any failure is `null` — the caller has a fallback.
//
// Configuration, all from the environment (the host's llm.env, see DEPLOY.md):
//   LLM_PROVIDER     anthropic | kimi | openai-compatible           (default: anthropic)
//   LLM_MODEL        default per provider (claude-haiku-5-5, kimi-k3.1-pro)
//   LLM_API_KEY      the vendor's key; for anthropic, ANTHROPIC_API_KEY still works (task_243)
//   LLM_BASE_URL     default per provider; required for openai-compatible
//   LLM_TIMEOUT_MS   default 1500 (anthropic) / 10000 (kimi, openai-compatible); at most MAX_TIMEOUT_MS
//   LLM_MAX_OUTPUT_TOKENS  default 200 / 3000 — a reasoning model spends its thinking out of this budget
//   LLM_EFFORT       low | medium | high                            (default: low)
// ANTHROPIC_API_KEY is never sent to another vendor.

export const PROVIDERS = ["anthropic", "kimi", "openai-compatible"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const MAX_TIMEOUT_MS = 15_000;

type Preset = { model?: string; baseUrl?: string; timeoutMs: number; maxOutputTokens: number };
const PRESETS: Record<Provider, Preset> = {
  anthropic: { model: "claude-haiku-5-5", timeoutMs: 1500, maxOutputTokens: 200 },
  // K3.x always thinks (it cannot be turned off) and fixes its own sampling: send no temperature/top_p,
  // keep reasoning_effort low (its default is max), and leave room for the reasoning in the output budget.
  // Not "-highspeed": on 14.11 it hung 25–60 s and then answered 429 engine_overloaded while kimi-k3.1-pro
  // answered in 2–5 s on the same key (task_257).
  kimi: { model: "kimi-k3.1-pro", baseUrl: "https://api.moonshot.ai/v1", timeoutMs: 10_000, maxOutputTokens: 3000 },
  "openai-compatible": { timeoutMs: 10_000, maxOutputTokens: 3000 },
};

export type LlmConfig = {
  provider: Provider;
  model: string;
  apiKey: string;
  baseUrl?: string;
  timeoutMs: number;
  maxOutputTokens: number;
  effort: "low" | "medium" | "high";
};

const int = (v: string | undefined) => (v && /^\d+$/.test(v.trim()) ? Number(v.trim()) : undefined);
const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/**
 * The environment → a config, or null when the LLM is off (no key) or misconfigured. Never throws:
 * a bad config costs the site its free-text answers, not a page. `problem` says why, without values.
 */
export function readLlmConfig(env: Record<string, string | undefined> = process.env): { config: LlmConfig | null; problem?: string } {
  const provider = (blank(env.LLM_PROVIDER)?.toLowerCase() ?? "anthropic") as Provider;
  if (!PROVIDERS.includes(provider)) return { config: null, problem: `unknown LLM_PROVIDER "${env.LLM_PROVIDER}" (${PROVIDERS.join(", ")})` };
  const p = PRESETS[provider];
  const apiKey = blank(env.LLM_API_KEY) ?? (provider === "anthropic" ? blank(env.ANTHROPIC_API_KEY) : undefined);
  if (!apiKey) return { config: null };
  const model = blank(env.LLM_MODEL) ?? p.model;
  if (!model) return { config: null, problem: `LLM_MODEL is required for ${provider}` };
  const baseUrl = blank(env.LLM_BASE_URL)?.replace(/\/+$/, "") ?? p.baseUrl;
  if (provider === "openai-compatible" && !baseUrl) return { config: null, problem: "LLM_BASE_URL is required for openai-compatible" };
  if (baseUrl && !/^https:\/\//.test(baseUrl)) return { config: null, problem: "LLM_BASE_URL must be https" };
  const effortRaw = blank(env.LLM_EFFORT)?.toLowerCase() ?? "low";
  if (!["low", "medium", "high"].includes(effortRaw)) return { config: null, problem: `unknown LLM_EFFORT "${env.LLM_EFFORT}"` };
  return {
    config: {
      provider,
      model,
      apiKey,
      baseUrl,
      timeoutMs: Math.min(int(env.LLM_TIMEOUT_MS) ?? p.timeoutMs, MAX_TIMEOUT_MS),
      maxOutputTokens: int(env.LLM_MAX_OUTPUT_TOKENS) ?? p.maxOutputTokens,
      effort: effortRaw as LlmConfig["effort"],
    },
  };
}

export type Turn = { role: "user" | "assistant"; content: string };

export type JsonAsk = {
  system: string;
  /** Earlier turns, oldest first, sent after the system prompt (task_255: the Hero chat). */
  history?: Turn[];
  user: string;
  /** Per-call overrides: a free-text answer needs more time and room than an enum pick. */
  timeoutMs?: number;
  maxOutputTokens?: number;
  schema: z.ZodType;
  /** A name for the schema (OpenAI's json_schema.name): letters, digits, _ and -. */
  name: string;
  /**
   * Called with the answer's JSON text so far, as it arrives (task_256: the Hero chat streams its words).
   * Untrusted and incomplete: the caller may show only what it re-checks itself. The promise still resolves
   * to the whole object (or null), which is what counts. Ignored by the anthropic path (it answers at once).
   */
  onContent?: (soFar: string) => void;
  /** Aborts the call (the visitor left); the timeout still applies. */
  signal?: AbortSignal;
};

export type JsonObject = Record<string, unknown>;
const isObj = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** One structured answer as an untrusted JSON object, or null on any failure (timeout, HTTP error, refusal, cut-off, not JSON). */
export type Llm = { config: LlmConfig; json(ask: JsonAsk): Promise<JsonObject | null> };

export function createLlm(config: LlmConfig, deps: { fetch?: typeof fetch; anthropic?: Pick<Anthropic, "messages"> } = {}): Llm {
  return config.provider === "anthropic" ? anthropicLlm(config, deps.anthropic) : openAiCompatibleLlm(config, deps.fetch ?? fetch);
}

function anthropicLlm(config: LlmConfig, injected?: Pick<Anthropic, "messages">): Llm {
  const client = injected ?? new Anthropic({ apiKey: config.apiKey, baseURL: config.baseUrl, timeout: config.timeoutMs, maxRetries: 0 });
  // Claude 5.x rejects sampling parameters; determinism comes from thinking off, low effort and enum answers.
  const claude = config.model.startsWith("claude-");
  return {
    config,
    async json({ system, history = [], user, schema, name, timeoutMs, maxOutputTokens, onContent, signal }: JsonAsk) {
      const timeout = Math.min(timeoutMs ?? config.timeoutMs, MAX_TIMEOUT_MS);
      const t0 = Date.now();
      const log = (outcome: string) => console.log(`[llm] ${config.model} ${name} ${outcome} ${Date.now() - t0}ms`);
      const params = {
        model: config.model,
        max_tokens: maxOutputTokens ?? config.maxOutputTokens,
        ...(claude ? { thinking: { type: "disabled" as const } } : {}),
        output_config: { effort: config.effort, format: zodOutputFormat(schema) },
        system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }],
        messages: [...history, { role: "user" as const, content: user }],
      };
      const opts = { timeout, maxRetries: 0, signal };
      try {
        let msg: { stop_reason: string | null; parsed_output?: unknown };
        if (onContent) {
          // task_258: the Hero chat reads Claude's JSON as it is written, like Kimi's.
          const stream = client.messages.stream(params, opts);
          stream.on("text", (_delta, snapshot) => onContent(snapshot));
          msg = await stream.finalMessage();
        } else msg = await client.messages.parse(params, opts);
        if (msg.stop_reason !== "end_turn") {
          log(`stop_${msg.stop_reason}`);
          return null;
        }
        log(isObj(msg.parsed_output) ? "ok" : "not_object");
        return isObj(msg.parsed_output) ? msg.parsed_output : null;
      } catch (e) {
        const st = (e as { status?: number })?.status;
        const n = (e as { name?: string })?.name ?? "";
        log(st ? `http_${st}` : /Timeout/.test(n) ? "timeout" : /Abort/.test(n) ? "aborted" : "error");
        return null;
      }
    },
  };
}

/** zod → a JSON Schema strict mode accepts: no `$schema`, every object closed. */
export function strictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  void _drop;
  return rest;
}

function openAiCompatibleLlm(config: LlmConfig, doFetch: typeof fetch): Llm {
  const url = `${config.baseUrl}/chat/completions`;
  return {
    config,
    async json({ system, history = [], user, schema, name, timeoutMs, maxOutputTokens, onContent, signal }: JsonAsk) {
      const t0 = Date.now();
      // One line a call (task_257): model, outcome, time — never the question, the answer or the key. Without it a
      // vendor that hangs looks like nothing at all in the logs.
      const log = (outcome: string) => console.log(`[llm] ${config.model} ${name} ${outcome} ${Date.now() - t0}ms`);
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            model: config.model,
            messages: [
              { role: "system", content: system },
              ...history,
              { role: "user", content: user },
            ],
            response_format: { type: "json_schema", json_schema: { name, strict: true, schema: strictJsonSchema(schema) } },
            max_completion_tokens: maxOutputTokens ?? config.maxOutputTokens,
            reasoning_effort: config.effort,
            ...(onContent ? { stream: true } : {}),
          }),
          signal: AbortSignal.any([AbortSignal.timeout(Math.min(timeoutMs ?? config.timeoutMs, MAX_TIMEOUT_MS)), ...(signal ? [signal] : [])]),
        });
        if (!res.ok) {
          log(`http_${res.status}`);
          return null;
        }
        const c = onContent ? await readStream(res, onContent) : ((await res.json()) as Completion).choices?.[0];
        // Only `content`: a reasoning model's thinking (`reasoning_content`) is not the answer.
        if (!c || c.finish_reason !== "stop" || c.message?.refusal || typeof c.message?.content !== "string") {
          log(`finish_${c?.finish_reason ?? "none"}`);
          return null;
        }
        const out: unknown = JSON.parse(c.message.content);
        log(isObj(out) ? "ok" : "not_object");
        return isObj(out) ? out : null;
      } catch (e) {
        const n = (e as { name?: string })?.name;
        log(n === "TimeoutError" ? "timeout" : n === "AbortError" ? "aborted" : "error");
        return null;
      }
    },
  };
}

type Choice = { finish_reason?: string | null; message?: { content?: unknown; refusal?: unknown } };
type Completion = { choices?: Choice[] };
type Chunk = { choices?: { finish_reason?: string | null; delta?: { content?: unknown; refusal?: unknown } }[] };

/**
 * An OpenAI-style server-sent event stream → the one choice it adds up to, the same shape as a plain reply.
 * `data: {chunk}` lines, `data: [DONE]` at the end; the thinking (`delta.reasoning_content`) is skipped.
 */
async function readStream(res: Response, onContent: (soFar: string) => void): Promise<Choice | undefined> {
  if (!res.body) return undefined;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let content = "";
  let refusal = "";
  let finish: string | null | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      const ch = (JSON.parse(data) as Chunk).choices?.[0];
      if (!ch) continue;
      if (typeof ch.delta?.refusal === "string") refusal += ch.delta.refusal;
      if (typeof ch.delta?.content === "string" && ch.delta.content) {
        content += ch.delta.content;
        onContent(content);
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
  }
  return { finish_reason: finish, message: { content, refusal: refusal || undefined } };
}

// ---------------------------------------------------------------- a chain: the first that answers (task_258)

/** While a later model waits behind it, the first may not take the whole budget. */
export const FIRST_LINK_TIMEOUT_MS = 8000;

/**
 * Several LLMs as one: each in turn until one returns an object. A visitor who left (aborted signal) stops the
 * chain. Each link gets the call's budget raised to its own (a thinking model needs more room than Claude).
 */
export function chainLlm(links: Llm[]): Llm {
  if (links.length === 1) return links[0];
  return {
    config: links[0].config,
    async json(ask: JsonAsk) {
      for (const [i, l] of links.entries()) {
        if (ask.signal?.aborted) return null;
        const last = i === links.length - 1;
        const timeoutMs = Math.min(ask.timeoutMs ?? l.config.timeoutMs, last ? MAX_TIMEOUT_MS : FIRST_LINK_TIMEOUT_MS);
        const maxOutputTokens = Math.max(ask.maxOutputTokens ?? 0, l.config.maxOutputTokens);
        const r = await l.json({ ...ask, timeoutMs, maxOutputTokens });
        if (r) return r;
      }
      return null;
    },
  };
}

/**
 * The configured chain. `LLM_PRIMARY=anthropic` (set in CI's .env, task_258) puts Claude with ANTHROPIC_API_KEY
 * in front of the provider llm.env configures, which then answers only when Claude does not. Without it, or when
 * llm.env already says anthropic, the chain is that one provider.
 */
export function readLlmChain(env: Record<string, string | undefined> = process.env): { configs: LlmConfig[]; problem?: string } {
  const { config, problem } = readLlmConfig(env);
  const configs = config ? [config] : [];
  if (blank(env.LLM_PRIMARY)?.toLowerCase() === "anthropic" && config?.provider !== "anthropic") {
    // Only ANTHROPIC_API_KEY: LLM_API_KEY belongs to the other vendor and never goes to Anthropic.
    const claude = readLlmConfig({ ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, LLM_EFFORT: env.LLM_EFFORT }).config;
    if (claude) configs.unshift(claude);
  }
  return { configs, problem: configs.length ? undefined : problem };
}

// ---------------------------------------------------------------- the process's one LLM

const KEY = Symbol.for("unisafe.llm");
type Holder = { llm: Llm | null; logged?: boolean };

/** The configured LLM, built once per process (globalThis: Next compiles routes into separate chunks). */
export function siteLlm(): Llm | null {
  const g = globalThis as Record<symbol, unknown>;
  let h = g[KEY] as Holder | undefined;
  if (!h) {
    const { configs, problem } = readLlmChain();
    h = { llm: configs.length ? chainLlm(configs.map((c) => createLlm(c))) : null };
    g[KEY] = h;
    // One line per process, names only — never the key or the base URL's credentials.
    if (problem) console.error(`[llm] off: ${problem}`);
    else if (configs.length) console.log(`[llm] ${configs.map((c) => `${c.provider} ${c.model} timeout=${c.timeoutMs}ms`).join(" → ")}`);
  }
  return h.llm;
}

/** Test hook. */
export function resetSiteLlm(): void {
  delete (globalThis as Record<symbol, unknown>)[KEY];
}
