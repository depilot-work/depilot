// Declarative source of truth for the GA4 + GTM configuration. Consumed by apply-ga4.mjs and
// apply-gtm.mjs. Keep event/param names in sync with src/lib/analytics.ts (the code that emits them).

export const SITE_URL = process.env.SITE_URL || "https://unisafe.envelop.is";

// GA4
export const GA4_ACCOUNT_ID = process.env.GA4_ACCOUNT_ID; // numeric; required to CREATE a property
export const GA4_PROPERTY_ID = process.env.GA4_PROPERTY_ID; // optional; reuse an existing property
export const GA4_PROPERTY_NAME = process.env.GA4_PROPERTY_NAME || "unisafe";
export const GA4_TIME_ZONE = process.env.GA4_TIME_ZONE || "Etc/UTC";
export const GA4_CURRENCY = process.env.GA4_CURRENCY || "USD";
// Filled by apply-ga4 (data stream Measurement ID G-XXXX); pass to apply-gtm via env.
export const GA4_MEASUREMENT_ID = process.env.GA4_MEASUREMENT_ID;

// GTM
export const GTM_ACCOUNT_ID = process.env.GTM_ACCOUNT_ID; // numeric
export const GTM_CONTAINER_PUBLIC_ID = process.env.NEXT_PUBLIC_GTM_ID || process.env.GTM_CONTAINER_PUBLIC_ID; // GTM-XXXX
export const GTM_WORKSPACE_NAME = process.env.GTM_WORKSPACE_NAME || "analytics-provisioning";

// Core-funnel events (must match src/lib/analytics.ts) and the dataLayer params each carries.
export const EVENTS = [
  { name: "wallet_connect", params: ["connector", "chain_id"] },
  { name: "wallet_disconnect", params: ["chain_id"] },
  { name: "create_manager", params: ["chain_id", "pool_count", "manager"] },
  { name: "deposit", params: ["chain_id", "token", "usd_total"] },
  { name: "allocate", params: ["chain_id", "positions", "usd_total", "mode"] },
  { name: "withdraw", params: ["chain_id", "kind", "usd_total"] },
  // Idle converted inside the manager (task_084). Not a key event: it is not a conversion, and
  // promoting it for visibility would spoil the one funnel metric that is honest (task_111).
  { name: "swap_idle", params: ["chain_id", "fee_bps"] },
  // task_243: the newcomer wizard on the landing — opened → answered → result → went on.
  { name: "start_open", params: ["via"] },
  { name: "start_answer", params: ["question", "answer", "via"] },
  { name: "start_result", params: ["strategies", "exact", "who"] },
  { name: "start_next", params: ["strategy", "who"] },
  // task_265: the Hero chat — the kind of answer (never the text) and its time; a picker question shown.
  { name: "chat_ask", params: ["intent", "ms", "via"] },
  { name: "chat_question", params: ["question"] },
];

// Distinct dataLayer param names across all events → GTM Data Layer Variables + GA4 event params.
export const PARAMS = [...new Set(EVENTS.flatMap((e) => e.params))];

// GA4 event-scoped custom dimensions (segment/report on these). Numeric ones (usd_total, positions,
// pool_count) are left as raw event params; add custom metrics later if you want them in reports.
export const CUSTOM_DIMENSIONS = [
  { parameterName: "chain_id", displayName: "Chain ID", scope: "EVENT" },
  { parameterName: "connector", displayName: "Wallet connector", scope: "EVENT" },
  { parameterName: "mode", displayName: "Allocate mode", scope: "EVENT" },
  { parameterName: "kind", displayName: "Withdraw kind", scope: "EVENT" },
  { parameterName: "token", displayName: "Token", scope: "EVENT" },
  // Letters, digits, underscore and space only: the GA4 Admin API rejects a comma in a display name.
  { parameterName: "fee_bps", displayName: "Swap fee bps", scope: "EVENT" },
  // task_265: the newcomer funnel (wizard and chat) was sent but not reportable without these.
  { parameterName: "via", displayName: "Start via", scope: "EVENT" },
  { parameterName: "question", displayName: "Start question", scope: "EVENT" },
  { parameterName: "answer", displayName: "Start answer", scope: "EVENT" },
  { parameterName: "who", displayName: "Start who runs it", scope: "EVENT" },
  { parameterName: "strategy", displayName: "Strategy", scope: "EVENT" },
  { parameterName: "intent", displayName: "Chat answer intent", scope: "EVENT" },
];

// Events promoted to GA4 key events (conversions).
// start_next = "Create a vault for it" on a matched strategy (wizard or chat): the newcomer funnel's goal (task_265).
export const KEY_EVENTS = ["create_manager", "deposit", "allocate", "withdraw", "start_next"];

// GTM naming (used for idempotent upsert-by-name).
export const gtmNames = {
  dlv: (p) => `DLV - ${p}`,
  trigger: (e) => `CE - ${e}`,
  config: "GA4 Configuration",
  eventTag: (e) => `GA4 Event - ${e}`,
};

// Built-in "All Pages" trigger id (GTM constant) — for the GA4 config tag.
export const ALL_PAGES_TRIGGER_ID = "2147479553";
