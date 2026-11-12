import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { Address, Hex } from "viem";
import type { Product } from "@/lib/product";

/**
 * The relayer's memory (task_249, stage 2): one JSON file on the /data volume. Quotes, operations, the
 * EIP-3009 authorizations already spent here, the per-chain circuit breaker and — the part that must
 * survive a crash — the transaction in flight on each chain. Saved with tmp + fsync + rename on every
 * change that matters, and always BEFORE a signed transaction is broadcast, so a restart finds what it
 * may have sent.
 */

export type Quote = {
  id: string;
  chainId: number;
  owner: Address;
  product: Product;
  implementation: Address;
  factory: Address;
  initData: Hex;
  /** The exact calldata the quote was priced on — the create sends these bytes or nothing. */
  data: Hex;
  pools: number;
  strategy?: string;
  name: string;
  /** USDC base units. Raised (never lowered) when a re-simulation before settle comes out dearer. */
  amount: string;
  costWei: string;
  gas: string;
  ethUsd: number;
  createdAt: number;
  expiresAt: number;
};

export type OpStatus = "paid" | "sent" | "done" | "failed";

export type Operation = {
  quoteId: string;
  chainId: number;
  owner: Address;
  status: OpStatus;
  payer: Address;
  payment: { amount: string; network: string; ref: string; authorization: string };
  createdAt: number;
  updatedAt: number;
  txHash?: Hex;
  /** Every hash sent for this operation's nonce (replacements included). */
  hashes?: Hex[];
  nonce?: number;
  manager?: Address;
  blockNumber?: string;
  gasUsed?: string;
  /** What the creation cost in wei (gas × price + L1 fee). */
  feeWei?: string;
  error?: string;
  /** A paid operation that did not create: refunded by hand (see DEPLOY.md). */
  refund?: "manual";
};

export type InFlight = {
  quoteId: string;
  nonce: number;
  to: Address;
  gas: string;
  data: Hex;
  txs: { hash: Hex; raw: Hex; maxFeePerGas: string; maxPriorityFeePerGas: string; sentAt: number }[];
};

export type Breaker = { reverts: number; pausedUntil?: number; reason?: string };

export type RelayerState = {
  version: 1;
  quotes: Record<string, Quote>;
  ops: Record<string, Operation>;
  /** authorizationKey(network, from, nonce) → quoteId: one EIP-3009 authorization buys one creation. */
  used: Record<string, string>;
  breaker: Record<string, Breaker>;
  inflight: Record<string, InFlight>;
};

export const emptyState = (): RelayerState => ({ version: 1, quotes: {}, ops: {}, used: {}, breaker: {}, inflight: {} });

export function loadState(file: string): RelayerState {
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as RelayerState;
    if (s.version === 1) return { ...emptyState(), ...s };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${file}: unreadable relayer state (${(e as Error).message}); refusing to start over it`);
  }
  return emptyState();
}

export function saveState(file: string, s: RelayerState) {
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

/** Forget quotes past their expiry by a day that no operation refers to, and operations older than 180 days. */
export function prune(s: RelayerState, nowSec: number) {
  for (const [id, q] of Object.entries(s.quotes)) if (!s.ops[id] && q.expiresAt < nowSec - 86_400) delete s.quotes[id];
  for (const [id, o] of Object.entries(s.ops)) {
    if (o.updatedAt < nowSec - 180 * 86_400 && (o.status === "done" || o.status === "failed")) {
      delete s.ops[id];
      delete s.quotes[id];
    }
  }
}
