/**
 * Where a chain's JSON-RPC goes when its primary provider says "too many requests" (task_176).
 *
 * Production reads every chain through one provider key per chain, and on 2026-10-18 that key — shared
 * by the site, lp-insight, lp-monitor and fast_api — answered 429 for 35 minutes. The proxy had no second
 * upstream: one `process.env[envVar]`. `<VAR>_FALLBACK` (e.g. `ARBITRUM_RPC_URL_FALLBACK`) names one.
 * Unset, everything behaves exactly as before.
 *
 * What switches is "the key is out of requests", in any of the shapes providers say it (task_275): HTTP
 * 429, HTTP 402 (a monthly quota spent — the reason reserve keys were handed out on 2026-11-27), or an
 * HTTP 200 whose JSON-RPC error is a limit (`isLimitReply`). A connection that fails outright switches
 * too: it fails fast, so the second try costs the user almost nothing. A 403 is a key problem a fallback
 * would hide, and a 5xx or a timeout is a separate decision with its own trade-offs (a slow fallback
 * doubles a user's wait); neither is made here.
 *
 * After a 429 the primary is skipped for `FALLBACK_COOLDOWN_MS`: a provider that is throttling a key
 * gains nothing from being asked again by every request in the same second, and each refused attempt
 * costs the user a round-trip.
 */

export const FALLBACK_COOLDOWN_MS = 10_000;

export const fallbackVarOf = (envVar: string) => `${envVar}_FALLBACK`;

export function upstreamsFor(envVar: string, env: Record<string, string | undefined>): { primary?: string; fallback?: string } {
  const primary = env[envVar] || undefined;
  const fallback = env[fallbackVarOf(envVar)] || undefined;
  return { primary, fallback: fallback && fallback !== primary ? fallback : undefined };
}

type RpcErrorish = { code?: number; message?: string } | null | undefined;

/**
 * A JSON-RPC error that says "not now" rather than "no": the provider's limit inside an HTTP 200.
 * QuickNode answers -32007 ("request limit reached"), others -32005/-32029 or a plain 429 in the code;
 * the message is the more stable signal across providers.
 */
export function isLimitError(error: RpcErrorish): boolean {
  if (!error) return false;
  if ([-32005, -32007, -32029, 429].includes(error.code ?? 0)) return true;
  return /rate.?limit|request limit|too many|capacity|quota|throttl|credit limit|out of credits|upgrade your plan/i.test(error.message ?? "");
}

/**
 * The upstream's reply means its key is out of requests: 429, 402, or a JSON-RPC body whose single
 * reply — or every row of a batch — is a limit error. One limited row among answered ones is a blink the
 * client's own retry handles; the whole reply refused is the key, and that is what the fallback is for.
 */
export function isLimitReply(status: number, text: string): boolean {
  if (status === 429 || status === 402) return true;
  if (status !== 200 || !text.includes("error")) return false;
  try {
    const body = JSON.parse(text) as unknown;
    const rows = (Array.isArray(body) ? body : [body]) as { error?: RpcErrorish }[];
    return rows.length > 0 && rows.every((r) => isLimitError(r?.error));
  } catch {
    return false;
  }
}

/** Per-variable "primary throttled until" — module state, one per process, which is what a key's limit is. */
const throttledUntil = new Map<string, number>();

export function primaryCoolingDown(envVar: string, now = Date.now()): boolean {
  return (throttledUntil.get(envVar) ?? 0) > now;
}

export function notePrimaryThrottled(envVar: string, now = Date.now()): void {
  throttledUntil.set(envVar, now + FALLBACK_COOLDOWN_MS);
}

/** Tests only. */
export function resetFallbackState(): void {
  throttledUntil.clear();
}

/**
 * How long to wait before retrying a 429: at least one provider RPS window and a little, longer when
 * the provider says so in `Retry-After` (seconds), never longer than `capMs` — the caller has a budget.
 */
export function throttleDelayMs(retryAfter: string | null | undefined, floorMs = 1100, capMs = 2000): number {
  const sec = retryAfter ? Number(retryAfter) : NaN;
  const asked = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
  return Math.min(capMs, Math.max(floorMs, asked));
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "upstream";
  }
}
