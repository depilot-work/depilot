import type { Address, Hex } from "viem";

// Сторож — the Watcher (task_232, stage 5 of the Think Tank integration). The cloud watches a
// manager's positions against the strategy the owner adopted and says when the strategy calls for an
// action; the owner acts in the app, with their own wallet. It holds no key and builds no calldata:
// what it sends is an intent ("recenter this position"), and the app turns that into a transaction at
// the moment of signing, against the price of that moment.
//
// Shared by the service (insight/watch/) and the app, so both sign and verify the same bytes.

/** EIP-712 domain. `chainId` is the manager's chain: the wallet signs while on it, as for any action. */
export const watchDomain = (chainId: number) => ({ name: "Envelop Watch", version: "1", chainId }) as const;

/**
 * "Watch these positions of my manager against this strategy." Signed by the manager's owner
 * (`ownerOf(1)`; a contract owner signs through ERC-1271). `mode`:
 * - `owner` — nobody acts automatically; the Watcher tells the owner when the strategy calls for an action;
 * - `agent` — the owner's own agent acts; the Watcher audits it and speaks up when the agent did not,
 *   a grace period after the strategy's own wait.
 */
export const WATCH_TYPES = {
  Watch: [
    { name: "manager", type: "address" },
    { name: "strategy", type: "string" },
    { name: "positions", type: "bytes32[]" },
    { name: "mode", type: "string" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

/** "Stop watching this manager for this strategy." Same signer. */
export const UNWATCH_TYPES = {
  Unwatch: [
    { name: "manager", type: "address" },
    { name: "strategy", type: "string" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

/**
 * "These positions of my manager follow this strategy" (task_234) — the binding the app keeps in
 * localStorage, signed so any browser can show it. No watching, no payment. An empty `positions` forgets
 * the binding.
 */
export const BIND_TYPES = {
  Bind: [
    { name: "manager", type: "address" },
    { name: "strategy", type: "string" },
    { name: "positions", type: "bytes32[]" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export type WatchMode = "owner" | "agent";
export const WATCH_MODES: readonly WatchMode[] = ["owner", "agent"];

export type WatchMessage = { manager: Address; strategy: string; positions: Hex[]; mode: WatchMode; issuedAt: bigint };
export type UnwatchMessage = { manager: Address; strategy: string; issuedAt: bigint };
export type BindMessage = { manager: Address; strategy: string; positions: Hex[]; issuedAt: bigint };

/**
 * A binding every browser sees (task_234): from a signed `Bind`, or from an active watch (which names its
 * positions the same way). Only the current owner's — a sold manager's bindings are not served.
 */
export type SharedBinding = {
  /** `think-tank/<slug>`. */
  strategy: string;
  title: string;
  version: string;
  salt: Hex;
  poolId: Hex;
  source: "bind" | "watch";
  /** Unix seconds it was signed. */
  at: number;
};

/** A signature older (or further in the future) than this is refused: it proves presence, not history. */
export const WATCH_SIGNATURE_MAX_AGE_SEC = 600;

/** Where an intent sends the owner: the manager page with that position's action already open. */
export function intentPath(chainId: number, manager: string, action: WatchAction, salt: string): string {
  return `/manager/${chainId}/${manager}?${action}=${salt}`;
}

export type WatchAction = "recenter";

/**
 * What a strategy does when a position leaves its range, as far as the Watcher follows it:
 * - `recenter` — after its wait it recenters; the Watcher says "recenter now" (or that the agent did not);
 * - `notify` — it never moves the range (a static strategy); the Watcher only tells the owner the position
 *   is out of range and earning nothing, and there is no action to sign.
 */
export type WatchStrategyAction = "recenter" | "notify";

/** Where advice sends the owner: the action already open, or just the manager page when there is none. */
export function advicePath(chainId: number, manager: string, action: WatchStrategyAction, salt: string): string {
  return action === "recenter" ? intentPath(chainId, manager, "recenter", salt) : `/manager/${chainId}/${manager}`;
}

/** `GET /v2/watch/strategy?id=…`: whether the Watcher can follow a strategy, and how — asked before anyone signs. */
export type WatchStrategyInfo = { ok: true; id: string; title: string; action: WatchStrategyAction; waitSec: number } | { ok: false; id: string; reason: string };

/** One thing the Watcher says about a position right now. */
export type WatchAdvice = {
  salt: Hex;
  poolLabel: string;
  action: WatchStrategyAction;
  /**
   * `due` — the strategy's wait has passed: act now. `waiting` — out of range, still inside the wait.
   * In `agent` mode `due` means the agent missed it. For a `notify` strategy `due` means "out of range
   * long enough to tell you", nothing to sign.
   */
  state: "due" | "waiting";
  /** Seconds the position has been out of range, as far as the Watcher has seen it. */
  outForSec: number;
  /** The strategy's wait before acting (plus the agent grace, in `agent` mode). */
  waitSec: number;
  text: string;
  path: string;
};

/** What `GET /v2/watch/<chain>/<manager>` says about one watch. Never the Telegram link token. */
export type WatchView = {
  id: string;
  chainId: number;
  manager: Address;
  strategy: { id: string; title: string; version: string; slug: string; action: WatchStrategyAction };
  positions: Hex[];
  mode: WatchMode;
  status: "active" | "expired" | "cancelled" | "owner-changed";
  createdAt: number;
  until: number;
  telegram: boolean;
  advice: WatchAdvice[];
};

/** `GET /v2/watch/<chain>/<manager>`. */
export type ManagerWatchView = { watches: WatchView[]; bindings: SharedBinding[] };

/** `GET /v2/watch/terms`. */
export type WatchTerms = {
  /**
   * USDC per period per manager (task_234): one paid period covers every strategy and position the owner
   * watches on that manager. 0 ⇒ free while in beta.
   */
  priceUsdc: number;
  periodDays: number;
  /** null ⇒ no payment taken (beta). */
  payment: { scheme: "x402"; network: string; asset: Address; payTo: Address } | null;
  telegramBot: string | null;
  agentGraceSec: number;
};

/** The watch id: one per manager and strategy. */
export const watchId = (chainId: number, manager: string, strategy: string) => `${chainId}:${manager.toLowerCase()}:${strategy}`;
