// Thin, typed wrapper around GTM's dataLayer (via @next/third-parties' sendGTMEvent). No-ops when no
// GTM container is configured (NEXT_PUBLIC_GTM_ID unset), so dev/preview builds never emit events.
//
// Privacy: we intentionally do NOT send wallet addresses or any PII as event params — only chain id,
// counts, USD amounts, token symbols, and coarse mode/kind labels. A manager's contract address is
// not PII and may be included.
//
// Consent note (known debt): there is no consent banner yet, so GA4 runs with analytics_storage
// granted by default — not GDPR-compliant for the EEA. When Consent Mode v2 is added, gate track()
// / the GTM mount on consent here; call sites won't need to change.
//
// No "use client" here: this is a plain module (sendGTMEvent is a no-op on the server, and track()
// is only ever called from client components / event handlers, which carry their own directive).

import { sendGTMEvent } from "@next/third-parties/google";
import { GTM_ID } from "@config/app";

// Core-funnel events + their allowed params. Keep names snake_case (GA4 convention).
export type AnalyticsEvents = {
  wallet_connect: { connector?: string; chain_id?: number };
  wallet_disconnect: { chain_id?: number };
  create_manager: { chain_id: number; pool_count: number; manager?: string };
  deposit: { chain_id: number; token?: string; usd_total?: number };
  allocate: { chain_id: number; positions: number; usd_total: number; mode: string };
  withdraw: { chain_id: number; kind: "idle" | "positions" | "all"; usd_total?: number };
  // Idle converted inside the manager (withdrawTo with no pulls) — never leaves, so not a withdraw.
  swap_idle: { chain_id: number; fee_bps: number };
  // task_243: the newcomer wizard — answer values are the wizard's own enums, never typed text.
  start_open: { via: "composer" | "quick" | "chat" };
  start_answer: { question: string; answer: string; via: "chip" | "text" | "quick" };
  start_result: { strategies: number; exact: number; who: string };
  start_next: { strategy: string; who: string };
  // task_265: the Hero chat — never the question's text, only what kind of answer it got and how fast.
  chat_ask: { intent: "answer" | "wizard" | "unknown" | "off_topic" | "fallback"; ms: number; via: "chip" | "text" };
  // One of the picker's four questions shown in the chat (once per question per answer set).
  chat_question: { question: string };
};

export type AnalyticsEvent = keyof AnalyticsEvents;

/**
 * The same map at runtime, for the provisioning config to be checked against (task_111): `swap_idle`
 * shipped in the type and in `track()` calls and never reached `analytics/config.mjs`, so GTM had no
 * trigger for it and GA4 never saw one. `satisfies` makes TypeScript refuse an event here that the
 * type does not have and vice versa; `analytics.test.ts` holds config.mjs to this list both ways.
 */
export const ANALYTICS_EVENT_PARAMS = {
  wallet_connect: ["connector", "chain_id"],
  wallet_disconnect: ["chain_id"],
  create_manager: ["chain_id", "pool_count", "manager"],
  deposit: ["chain_id", "token", "usd_total"],
  allocate: ["chain_id", "positions", "usd_total", "mode"],
  withdraw: ["chain_id", "kind", "usd_total"],
  swap_idle: ["chain_id", "fee_bps"],
  start_open: ["via"],
  start_answer: ["question", "answer", "via"],
  start_result: ["strategies", "exact", "who"],
  start_next: ["strategy", "who"],
  chat_ask: ["intent", "ms", "via"],
  chat_question: ["question"],
} as const satisfies { [E in AnalyticsEvent]: readonly (keyof AnalyticsEvents[E] & string)[] };

// Emit a typed event to the dataLayer. Safe to call from any client component; no-op without a
// container. GTM triggers/tags (configured via analytics/ scripts) forward these to GA4.
export function track<E extends AnalyticsEvent>(event: E, params: AnalyticsEvents[E]): void {
  if (!GTM_ID) return;
  try {
    sendGTMEvent({ event, ...params });
  } catch {
    // never let analytics break the app
  }
}
