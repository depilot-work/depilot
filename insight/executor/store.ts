import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { Address, Hex } from "viem";

/**
 * The cloud executor's own state (task_273): mandates and prepaid credit. Next to relayer-state.json, in the
 * same volume, written the same way (tmp + fsync + rename, 0600). The engine's journal, budget windows and
 * tick samples live apart, in the EngineStore directory (`/data/executor/engine`).
 *
 * Money is USDC atomic units (6 decimals) as decimal strings.
 */

export type MandateRec = {
  chainId: number;
  manager: Address;
  owner: Address;
  type: "stable" | "volatile";
  strategy: string;
  strategySha256: Hex;
  maxOpsPerDay: number;
  maxUsdcPerDay: string;
  expiresAt: number;
  issuedAt: number;
  createdAt: number;
  /** Set once: revoked by the owner's signature. */
  revokedAt?: number;
  /** Why the executor stopped running it (owner changed, operator revoked, strategy gone…); cleared by a new mandate. */
  stopped?: { at: number; reason: string };
  /** The Watcher bot's chat the owner linked with /start x_<linkToken> (task_273): where notes go. */
  telegram?: { chat: number; linkedAt: number };
  /** One-time-ish token in the Telegram link handed out with a new mandate. */
  linkToken?: string;
};

/** A note waiting for lp-monitor to deliver it through the Watcher bot. */
export type OutboxItem = { id: string; chat: number; text: string; t: number };

export type LedgerEntry = {
  t: number;
  key: string;
  kind: "topup" | "charge" | "release";
  /** Positive: credit added (topup, release of an unused reserve). Negative: charged. */
  usdc: string;
  hash?: Hex;
  payer?: Address;
  ref?: string;
  note?: string;
};

/** A reserve taken at signing, settled against the receipt. */
export type Pending = {
  id: string;
  key: string;
  chainId: number;
  reserved: string;
  t: number;
  hash?: Hex;
};

export type ExecutorState = {
  version: 1;
  mandates: Record<string, MandateRec>;
  credit: Record<string, string>;
  ledger: LedgerEntry[];
  /** x402 authorization key (`network:from:nonce`) → the manager key it topped up. */
  topups: Record<string, string>;
  /** Last accepted `issuedAt` per manager key (Mandate and Revoke share it). */
  lastIssued: Record<string, number>;
  pending: Record<string, Pending>;
  outbox: OutboxItem[];
};

export const emptyExecutorState = (): ExecutorState => ({ version: 1, mandates: {}, credit: {}, ledger: [], topups: {}, lastIssued: {}, pending: {}, outbox: [] });

export const execKey = (chainId: number, manager: string) => `${chainId}:${manager.toLowerCase()}`;

export function loadExecutorState(file: string): ExecutorState {
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as ExecutorState;
    if (s.version === 1) return { ...emptyExecutorState(), ...s };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${file}: unreadable executor state (${(e as Error).message}); refusing to start over it`);
  }
  return emptyExecutorState();
}

export function saveExecutorState(file: string, s: ExecutorState) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(s));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

const LEDGER_KEEP = 20_000;
const DAY = 86_400;
const OUTBOX_KEEP = 500;

/** Keep the ledger bounded: the newest LEDGER_KEEP entries; credit balances are kept apart and never pruned. */
export function pruneExecutor(s: ExecutorState) {
  if (s.ledger.length > LEDGER_KEEP) s.ledger.splice(0, s.ledger.length - LEDGER_KEEP);
  if (s.outbox.length > OUTBOX_KEEP) s.outbox.splice(0, s.outbox.length - OUTBOX_KEEP);
}

export function creditOf(s: ExecutorState, key: string): bigint {
  return BigInt(s.credit[key] ?? "0");
}

export function addCredit(s: ExecutorState, key: string, delta: bigint) {
  s.credit[key] = (creditOf(s, key) + delta).toString();
}

/** What a manager was charged in the rolling day, and how many operations. Reserves in flight count as charged. */
export function spentToday(s: ExecutorState, key: string, nowSec: number): { usdc: bigint; ops: number } {
  let usdc = 0n;
  let ops = 0;
  for (const e of s.ledger) {
    if (e.key !== key || e.t < nowSec - DAY) continue;
    if (e.kind === "charge") {
      usdc += -BigInt(e.usdc);
      ops++;
    }
  }
  for (const p of Object.values(s.pending)) {
    if (p.key === key) {
      usdc += BigInt(p.reserved);
      ops++;
    }
  }
  return { usdc, ops };
}
