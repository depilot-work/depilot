import type { Condition } from "./checks.js";

/**
 * The relayer, as the monitor sees it (task_249, stage 2). The relayer has no Telegram token; this process
 * reads its /status every cycle and turns what needs a person into conditions of kind `relayer` — an ops
 * kind like rpc and sequencer, so it goes to the duty chat (Envelop-WatchDog), never to the positions one.
 *
 *   - a chain with fewer than LOW creations of gas left: top it up (the address is in the text);
 *   - a chain paused by the circuit breaker, or unavailable (its RPC);
 *   - the relayer itself not answering.
 *
 * Capacity has hysteresis like the market checks: it fires below LOW and clears only at CLEAR or more, so a
 * balance hovering at the bar does not flap.
 */

export const RELAYER_LOW = 5;
export const RELAYER_CLEAR = 7;

type ChainStatus = { chainId: number; name: string; balance: string; capacity: number; status: string };
export type RelayerStatus = { address: string; updatedAt: number; chains: ChainStatus[] };

export const RELAYER_DOWN_KEY = "relayer:down";
export const isRelayerKey = (key: string) => key.startsWith("relayer:");

export function relayerConditions(s: RelayerStatus | { error: string }, opts: { downDwellSec: number; dwellSec?: number }): Condition[] {
  if ("error" in s) {
    return [{ key: RELAYER_DOWN_KEY, kind: "relayer", dwellSec: opts.downDwellSec, text: `Релейер не отвечает: ${s.error} — создания за USDC недоступны` }];
  }
  const out: Condition[] = [];
  const dwell = opts.dwellSec ?? 0;
  for (const c of s.chains) {
    const key = `relayer:${c.chainId}`;
    if (c.status === "paused") {
      out.push({ key: `${key}:paused`, kind: "relayer", dwellSec: 0, text: `${c.name} — релейер на паузе (circuit breaker): создания остановлены, см. логи lp_relayer_prod` });
    } else if (c.status === "unavailable") {
      out.push({ key: `${key}:unavailable`, kind: "relayer", dwellSec: opts.downDwellSec, text: `${c.name} — релейер не видит сеть (RPC): создания недоступны` });
    }
    if (c.status === "unavailable") continue;
    const text = `${c.name} — у релейера газа на ${c.capacity} созданий (${c.balance} ETH); пополнить ${s.address}`;
    if (c.capacity < RELAYER_LOW) out.push({ key: `${key}:low`, kind: "relayer", dwellSec: dwell, text });
    else if (c.capacity < RELAYER_CLEAR) out.push({ key: `${key}:low`, kind: "relayer", dwellSec: dwell, text, sustain: true });
  }
  return out;
}

/**
 * Which relayer keys this cycle looked at: all of them when /status answered; when it did not, only the
 * "down" key — a silent relayer must not resolve its chains' open alerts as if they were fine.
 */
export function relayerObserved(answered: boolean) {
  return (key: string) => key === RELAYER_DOWN_KEY || (answered && isRelayerKey(key));
}

/** /status, or why not. */
export async function readRelayer(baseUrl: string, fetchFn: typeof fetch = fetch): Promise<RelayerStatus | { error: string }> {
  try {
    const r = await fetchFn(`${baseUrl.replace(/\/$/, "")}/status`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return { error: `HTTP ${r.status}` };
    const j = (await r.json()) as RelayerStatus;
    if (!j || !Array.isArray(j.chains)) return { error: "bad /status" };
    return j;
  } catch (e) {
    return { error: String((e as Error).message ?? e).replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>").slice(0, 120) };
  }
}
