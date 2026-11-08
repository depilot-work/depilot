import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
  payments: { at: number; amount: string; ref: string; network: string }[];
};

export type WatchState = {
  version: 1;
  watches: Record<string, Watch>;
  /** Alert state of every watch, keys prefixed with the watch id (see rules.ts). */
  open: Open;
  /** Telegram getUpdates offset. */
  tgOffset: number;
};

export const emptyWatchState = (): WatchState => ({ version: 1, watches: {}, open: {}, tgOffset: 0 });

export function loadWatchState(file: string): WatchState {
  for (const f of [file, `${file}.prev`]) {
    try {
      const s = JSON.parse(readFileSync(f, "utf8")) as WatchState;
      if (s.version === 1 && s.watches) return { ...emptyWatchState(), ...s };
    } catch {
      // Missing or torn: try the previous copy, then start clean.
    }
  }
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
