import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Address, Hex } from "viem";
import type { WatchMode } from "@/lib/watch";
import type { Open } from "../monitor/alerts.js";

/**
 * The Watcher's memory (task_232): the watches owners signed for, the alert state of each, and the
 * Telegram update offset. One JSON file on the monitor's volume, written tmp + rename like the
 * monitor's own. Losing it loses the subscriptions — which is why it is a separate file from the
 * monitor state (that one may be deleted to reset alerts; this one must not be) and why every write
 * keeps the previous copy as `<file>.prev`.
 */
export type Watch = {
  id: string;
  chainId: number;
  manager: Address;
  /** The owner who signed, lowercase. Re-checked every cycle: a sold manager ends the watch. */
  owner: Address;
  strategy: string;
  positions: Hex[];
  mode: WatchMode;
  status: "active" | "expired" | "cancelled" | "owner-changed";
  createdAt: number;
  /** Paid (or granted) through this unix second. */
  until: number;
  /** Last signature's issuedAt — a signature not newer than this is a replay. */
  issuedAt: number;
  /** Telegram deep-link token (`/start <token>`); never served by GET. */
  linkToken: string;
  telegram?: { chat: number; linkedAt: number };
  /** Set once the "ends in 3 days" note went out for the current `until`. */
  warnedFor?: number;
  /** `nonce`: `network:from:nonce` of the authorization that paid (task_247; absent on older records). */
  payments: { at: number; amount: string; ref: string; network: string; nonce?: string }[];
  /** task_266: set once the owner was told the factory archived the strategy. */
  archivedNoticeAt?: number;
  /** Pool of each position, by salt (task_234: served as a shared binding). Filled at subscribe, backfilled by the cycle. */
  pools?: Record<string, Hex>;
};

/** A signed `Bind` (task_234): the owner's statement that these positions follow this strategy. */
export type Binding = {
  id: string;
  chainId: number;
  manager: Address;
  owner: Address;
  strategy: string;
  positions: { salt: Hex; poolId: Hex }[];
  issuedAt: number;
};

export type WatchState = {
  version: 1;
  watches: Record<string, Watch>;
  /** Alert state of every watch, keys prefixed with the watch id (see rules.ts). */
  open: Open;
  /** Telegram getUpdates offset. */
  tgOffset: number;
  /** Signed bindings, by `watchId` (chain:manager:strategy). */
  bindings: Record<string, Binding>;
};

export const emptyWatchState = (): WatchState => ({ version: 1, watches: {}, open: {}, tgOffset: 0, bindings: {} });

export function loadWatchState(file: string): WatchState {
  const unreadable: string[] = [];
  for (const f of [file, `${file}.prev`]) {
    try {
      const s = JSON.parse(readFileSync(f, "utf8")) as WatchState;
      if (s.version === 1 && s.watches) return { ...emptyWatchState(), ...s };
      unreadable.push(f);
    } catch {
      // Missing or torn: try the previous copy, then start clean.
      if (existsSync(f)) unreadable.push(f);
    }
  }
  // Both copies exist and neither reads: keep them aside before the next save renames over them — they
  // hold the paid subscriptions (task_247).
  const at = Date.now();
  for (const f of unreadable) {
    try {
      copyFileSync(f, `${file}.corrupt-${at}${f.endsWith(".prev") ? "-prev" : ""}`);
    } catch {
      // nothing more to do
    }
  }
  if (unreadable.length) console.error(`[watch] state ${file} unreadable (${unreadable.join(", ")}): starting empty, copies kept as ${file}.corrupt-${at}*`);
  return emptyWatchState();
}

export function saveWatchState(file: string, s: WatchState) {
  mkdirSync(dirname(file), { recursive: true });
  try {
    renameSync(file, `${file}.prev`);
  } catch {
    // First write.
  }
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  renameSync(tmp, file);
}
