import type { Address, Hex } from "viem";
import type { PaymentDue } from "@/lib/watchApi";

// The app's side of the cloud executor (task_273): same origin in production — Traefik sends /v2 to
// lp-insight, which proxies /v2/agent/executor/* to the relayer. `NEXT_PUBLIC_WATCH_ORIGIN` points a dev
// build at a running one, as for the Watcher.

const ORIGIN = process.env.NEXT_PUBLIC_WATCH_ORIGIN ?? "";
const BASE = `${ORIGIN}/v2/agent/executor`;

export class ExecutorApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ExecutorApiError(body.error ?? `HTTP ${res.status}`, res.status);
  return body;
}

export type ExecutorTerms = {
  operator: Address;
  chains: number[];
  pricing: { perOperation: string; markup: number; minOperationUsdc: Record<string, number> };
  topup: { minUsdc: number; maxUsdc: number; networks: string[] };
  mandateDefaults: { maxOpsPerDay: number; maxUsdcPerDay: number; days: number; maxOpsPerDayCap: number };
  intervalMin: number;
  conditions: string[];
};

export type ExecutorStatus = {
  chainId: number;
  manager: Address;
  operator: Address;
  running: boolean;
  why?: string;
  mandate: null | {
    owner: Address;
    type: "stable" | "volatile";
    strategy: string;
    strategySha256: Hex;
    maxOpsPerDay: number;
    maxUsdcPerDay: number;
    expiresAt: number;
    revokedAt?: number;
    stopped?: { at: number; reason: string };
  };
  telegramConnected?: boolean;
  creditUsdc: number;
  today: { operations: number; chargedUsdc: number };
  ledger: { t: number; kind: "topup" | "charge" | "release"; usdc: number; tx?: Hex; note?: string }[];
  notes: { t: number; text: string }[];
};

type TypedData = { domain: { name: string; version: string; chainId: number }; types: Record<string, readonly { name: string; type: string }[]>; primaryType: string; message: Record<string, string> };

export type Prepared = {
  typedData: TypedData;
  managerType: "stable" | "volatile";
  strategy: { id: string; title: string; version: string; sha256: string; opsPerDay: number };
  operator: { address: Address; authorized: boolean };
};

export async function fetchExecutorTerms(): Promise<ExecutorTerms> {
  return json(await fetch(`${BASE}/terms`, { cache: "no-store" }));
}

export async function fetchExecutorStatus(chainId: number, manager: Address): Promise<ExecutorStatus> {
  return json(await fetch(`${BASE}/${chainId}/${manager.toLowerCase()}`, { cache: "no-store" }));
}

const post = async <T>(path: string, body: unknown): Promise<T> =>
  json(await fetch(`${BASE}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

export function prepareMandate(a: { chainId: number; manager: Address; strategy: string; maxOpsPerDay?: number; maxUsdcPerDay?: number; days?: number }) {
  return post<Prepared>("prepare", a);
}

export function revokeData(chainId: number, manager: Address) {
  return post<TypedData>("revoke-data", { chainId, manager });
}

/** The new mandate's status, plus the Telegram link for this owner (null when the bot is not configured). */
export function subscribeMandate(chainId: number, message: Record<string, string>, signature: Hex) {
  return post<ExecutorStatus & { telegram?: string | null }>("subscribe", { chainId, message, signature });
}

export function cancelMandate(chainId: number, message: Record<string, string>, signature: Hex) {
  return post<ExecutorStatus>("cancel", { chainId, message, signature });
}

/** POST a top-up; a 402 comes back as `{ due }`, to be paid and posted again with the payment headers. */
export async function postTopup(chainId: number, manager: Address, amountUsdc: number, paymentHeaders: Record<string, string> = {}): Promise<{ ok: ExecutorStatus } | { due: PaymentDue }> {
  const res = await fetch(`${BASE}/${chainId}/${manager.toLowerCase()}/topup?amount=${amountUsdc}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...paymentHeaders },
    body: "{}",
  });
  if (res.status === 402) return { due: { required: await res.json().catch(() => ({})), header: res.headers.get("PAYMENT-REQUIRED") } };
  return { ok: await json<ExecutorStatus>(res) };
}

/**
 * The typed data's string-encoded message as the wallet signs it: integer fields as bigint. The server
 * sends uint fields as decimal strings (JSON has no bigint); signing must use the exact same values it
 * will verify, and the strings go back to it unchanged.
 */
export function signable(t: TypedData) {
  const fields = Object.values(t.types)[0] ?? [];
  const message: Record<string, unknown> = { ...t.message };
  for (const f of fields) if (/^u?int/.test(f.type) && typeof message[f.name] === "string") message[f.name] = BigInt(message[f.name] as string);
  return { domain: t.domain, types: t.types, primaryType: t.primaryType, message };
}
