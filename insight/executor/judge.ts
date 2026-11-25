import { apiBrain, buildRequest } from "../../mcp/engine.brain.js";
import type { Brain, BrainInput } from "../../mcp/engine.run.js";

/**
 * The cloud executor's judge (task_273, owner 2026-11-25): the same order as the site's chat — Claude Haiku
 * with ANTHROPIC_API_KEY first, the provider llm.env configures (Kimi) when Claude does not answer.
 *
 * Plain fetch on purpose, not src/lib/server/llm.ts: that module brings the Anthropic SDK into the relayer's
 * bundle, the one image that holds a key, and the build's secret scan rightly refuses its token constants.
 * Claude goes through the engine's own apiBrain (mcp/engine.brain.ts); the fallback is one OpenAI-compatible
 * chat/completions call with the same prompt and a JSON schema. ANTHROPIC_API_KEY is read only for Claude;
 * LLM_API_KEY only for the other vendor.
 *
 * The model answers with one of the opaque labels it was offered or "hold"; no answer, a label not offered,
 * the daily cap — all hold.
 */

type Env = Record<string, string | undefined>;
const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

const PRESETS: Record<string, { model?: string; baseUrl?: string }> = {
  kimi: { model: "kimi-k3.1-pro", baseUrl: "https://api.moonshot.ai/v1" },
  "openai-compatible": {},
};

export type JudgeDeps = { env?: Env; fetchFn?: typeof fetch; notify?: (t: string) => Promise<void>; now?: () => number; maxCallsPerDay: number };

/** The fallback: llm.env's provider (kimi | openai-compatible), or undefined when it is anthropic or absent. */
export function fallbackConfig(env: Env): { provider: string; model: string; baseUrl: string; apiKey: string } | undefined {
  const provider = blank(env.LLM_PROVIDER)?.toLowerCase();
  if (!provider || !(provider in PRESETS)) return undefined;
  const apiKey = blank(env.LLM_API_KEY);
  const model = blank(env.LLM_MODEL) ?? PRESETS[provider].model;
  const baseUrl = (blank(env.LLM_BASE_URL) ?? PRESETS[provider].baseUrl)?.replace(/\/+$/, "");
  if (!apiKey || !model || !baseUrl || !/^https:\/\//.test(baseUrl)) return undefined;
  return { provider, model, baseUrl, apiKey };
}

function openAiBrain(cfg: NonNullable<ReturnType<typeof fallbackConfig>>, deps: JudgeDeps): Brain {
  const fetchFn = deps.fetchFn ?? fetch;
  return {
    kind: "api",
    async decide(input: BrainInput) {
      const { labels, body } = buildRequest({ kind: "api", provider: "anthropic", model: cfg.model, apiKeyEnv: "", maxCallsPerDay: deps.maxCallsPerDay, baseUrl: cfg.baseUrl }, input);
      try {
        const res = await fetchFn(`${cfg.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({
            model: cfg.model,
            // A reasoning model spends its thinking out of this budget (llm.ts presets: 3000 for Kimi).
            max_tokens: 3000,
            ...(cfg.provider === "kimi" ? { reasoning_effort: "low" } : {}),
            messages: [
              { role: "system", content: body.system },
              { role: "user", content: body.messages[0].content },
            ],
            response_format: { type: "json_schema", json_schema: { name: "executor_judge", strict: true, schema: body.output_config.format.schema } },
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          await deps.notify?.(`⚠️ judge (${cfg.provider}): HTTP ${res.status} — holding`);
          return undefined;
        }
        const j = (await res.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[] };
        const text = j.choices?.[0]?.message?.content ?? "";
        const a = JSON.parse(text) as { decision?: unknown; reason?: unknown };
        const label = String(a.decision ?? "").toLowerCase();
        const why = String(a.reason ?? "").slice(0, 300);
        if (label === "hold") return { choice: "hold", why };
        const i = labels.indexOf(label);
        if (i < 0) return { choice: "hold", why: `answer named ${label}, which was not offered` };
        return { choice: input.candidates[i].id, why };
      } catch (e) {
        await deps.notify?.(`⚠️ judge (${cfg.provider}): ${String((e as Error).message ?? e).replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>").slice(0, 160)} — holding`);
        return undefined;
      }
    },
  };
}

/** The judge's chain as one Brain, or null when no key is configured (rules only). Also its name, for the log. */
export function executorJudge(deps: JudgeDeps): { brain: Brain; name: string } | null {
  const env = deps.env ?? process.env;
  const claude = blank(env.ANTHROPIC_API_KEY)
    ? apiBrain({ kind: "api", provider: "anthropic", model: "claude-haiku-5-5", apiKeyEnv: "ANTHROPIC_API_KEY", maxCallsPerDay: deps.maxCallsPerDay, baseUrl: "https://api.anthropic.com" }, { notify: deps.notify, fetchFn: deps.fetchFn, env, now: deps.now })
    : undefined;
  const fb = fallbackConfig(env);
  const other = fb ? openAiBrain(fb, deps) : undefined;
  const links = [claude, other].filter((b): b is Brain => !!b);
  if (!links.length) return null;
  const name = [claude ? "claude-haiku-5-5" : undefined, fb ? `${fb.provider} ${fb.model}` : undefined].filter(Boolean).join(" → ");
  const now = deps.now ?? Date.now;
  let calls: number[] = [];
  return {
    name,
    brain: {
      kind: "api",
      async decide(input) {
        if (!input.candidates.length) return { choice: "hold", why: "nothing to choose from" };
        calls = calls.filter((t) => now() - t < 86_400_000);
        if (calls.length >= deps.maxCallsPerDay) return { choice: "hold", why: `daily cap of ${deps.maxCallsPerDay} model calls reached` };
        calls.push(now());
        // The next link answers only when the one before gave no answer at all (an error or a timeout).
        for (const b of links) {
          const a = await b.decide(input);
          if (a) return a;
        }
        return undefined;
      },
    },
  };
}
