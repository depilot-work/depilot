/**
 * Where a chain's JSON-RPC goes when its primary provider says "too many requests" (task_176).
 *
 * Production reads every chain through one provider key per chain, and on 2026-10-18 that key — shared
 * by the site, lp-insight, lp-monitor and fast_api — answered 429 for 35 minutes. The proxy had no second
 * upstream: one `process.env[envVar]`. `<VAR>_FALLBACK` (e.g. `ARBITRUM_RPC_URL_FALLBACK`) names one.
 * Unset, everything behaves exactly as before.
 *
 * Only a 429 switches. A 403 is a key problem a fallback would hide, and a 5xx or a timeout is a separate
 * decision with its own trade-offs (a slow fallback doubles a user's wait); neither is made here.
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
