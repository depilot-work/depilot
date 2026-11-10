import type { Address, Hex } from "viem";
import type { ManagerWatchView, WatchMode, WatchStrategyInfo, WatchTerms, WatchView } from "@/lib/watch";

// The app's side of the Watcher's API (task_232). Same origin in production — Traefik sends /v2/watch to
// the lp-monitor process; `NEXT_PUBLIC_WATCH_ORIGIN` points a dev build at a running one.

const ORIGIN = process.env.NEXT_PUBLIC_WATCH_ORIGIN ?? "";

export class WatchApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new WatchApiError(body.error ?? `HTTP ${res.status}`, res.status);
  return body;
}

export async function fetchWatchTerms(): Promise<WatchTerms> {
  return json(await fetch(`${ORIGIN}/v2/watch/terms`, { cache: "no-store" }));
}

/** Whether the Watcher can follow this strategy, and whether it would call for a recenter or only tell. */
export async function fetchWatchStrategy(id: string): Promise<WatchStrategyInfo> {
  return json(await fetch(`${ORIGIN}/v2/watch/strategy?id=${encodeURIComponent(id)}`, { cache: "no-store" }));
}

/** The manager's watches and the bindings every browser sees (task_234; an older service sends none). */
export async function fetchManagerWatch(chainId: number, manager: Address): Promise<ManagerWatchView> {
  const r = await json<Partial<ManagerWatchView>>(await fetch(`${ORIGIN}/v2/watch/${chainId}/${manager}`, { cache: "no-store" }));
  return { watches: r.watches ?? [], bindings: r.bindings ?? [] };
}

export type SignedWatch = {
  chainId: number;
  message: { manager: Address; strategy: string; positions: Hex[]; mode: WatchMode; issuedAt: string };
  signature: Hex;
  extend?: boolean;
};

export type Subscribed = { watch: WatchView; telegram: string | null };

/** The 402 the server answered with, kept so the payment can be made against exactly it. */
export type PaymentDue = { required: unknown; header: string | null };

/**
 * POST the signed watch. A 402 comes back as `{ due }` — the caller pays (one more signature) and calls
 * again with the payment header; anything else non-2xx throws.
 */
export async function postWatch(body: SignedWatch, paymentHeaders: Record<string, string> = {}): Promise<{ ok: Subscribed } | { due: PaymentDue }> {
  const res = await fetch(`${ORIGIN}/v2/watch`, {
    method: "POST",
    headers: { "content-type": "application/json", ...paymentHeaders },
    body: JSON.stringify(body),
  });
  if (res.status === 402) return { due: { required: await res.json().catch(() => ({})), header: res.headers.get("PAYMENT-REQUIRED") } };
  return { ok: await json<Subscribed>(res) };
}

export async function postUnwatch(body: { chainId: number; message: { manager: Address; strategy: string; issuedAt: string }; signature: Hex }) {
  return json<{ watch: WatchView }>(
    await fetch(`${ORIGIN}/v2/watch/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
}

/** Share (or, with no positions, forget) a binding of positions to a strategy, signed by the owner (task_234). */
export async function postBind(body: { chainId: number; message: { manager: Address; strategy: string; positions: Hex[]; issuedAt: string }; signature: Hex }) {
  return json<{ bindings: ManagerWatchView["bindings"] }>(
    await fetch(`${ORIGIN}/v2/watch/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
}

/**
 * The managers the Watcher's monitor last saw this wallet own, on every chain it reads (task_235) — the
 * app's fallback when the Envelop oracle does not answer. null when it cannot say (no service, index not
 * built yet), so the caller moves on.
 */
export async function fetchOwnedFromMonitor(owner: Address): Promise<{ chainId: number; manager: Address; product?: "stable" | "volatile" }[] | null> {
  try {
    const res = await fetch(`${ORIGIN}/v2/watch/owned/${owner}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { source?: string; managers?: { chainId: number; manager: Address; product?: "stable" | "volatile" }[] };
    return j.source === "monitor" && Array.isArray(j.managers) ? j.managers : null;
  } catch {
    return null;
  }
}

export type PaySigner = {
  address: Address;
  signTypedData(m: { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }): Promise<Hex>;
};

/** Networks the Watcher takes payment on (CDP facilitator: Base, Arbitrum; Base Sepolia for staging). */
export const PAY_NETWORKS = ["eip155:8453", "eip155:42161", "eip155:84532"] as const;

/**
 * The payment headers for a 402: an EIP-3009 USDC authorization signed by the wallet — no gas. The
 * wallet must be on the payment network (`chainId`), whose requirement is picked; the amount is the
 * server's, shown to the person before they sign, so the client's own spend cap is off.
 */
export async function payHeaders(due: PaymentDue, signer: PaySigner, chainId: number): Promise<Record<string, string>> {
  // Loaded here, not at the top: x402 brings zod with it (~100 KiB br), and every page that lists
  // managers imports this module (task_237). Only the one who presses "Pay" needs it.
  const [{ x402Client, x402HTTPClient }, { ExactEvmScheme }] = await Promise.all([import("@x402/core/client"), import("@x402/evm/exact/client")]);
  const network = `eip155:${chainId}`;
  const client = x402Client.fromConfig({
    schemes: PAY_NETWORKS.map((n) => ({ network: n, client: new ExactEvmScheme(signer) })),
    spendControls: false,
    paymentRequirementsSelector: (_v, reqs) => reqs.find((r) => r.network === network) ?? reqs[0],
  });
  const http = new x402HTTPClient(client);
  const required = http.getPaymentRequiredResponse((name) => (name.toLowerCase() === "payment-required" ? due.header : null), due.required);
  return http.encodePaymentSignatureHeader(await client.createPaymentPayload(required));
}

/** One way to pay a 402: the network, its USDC and the amount in base units (6 decimals). */
export type PayOption = { chainId: number; asset: Address; amount: bigint };

export function payOptions(due: PaymentDue): PayOption[] {
  const accepts = (due.required as { accepts?: { network?: string; asset?: string; amount?: string }[] }).accepts ?? [];
  return accepts.flatMap((a) => {
    const chainId = Number(String(a.network).split(":")[1]);
    if (!Number.isFinite(chainId) || !a.asset || !a.amount) return [];
    return [{ chainId, asset: a.asset as Address, amount: BigInt(a.amount) }];
  });
}

/**
 * The network to pay on (task_241): the first of `prefer` (the manager's chain, then the wallet's), then
 * the rest, whose USDC covers the price. A balance that could not be read (`undefined`) neither qualifies
 * nor rules out: only when no balance is known at all is the first option taken, as before. Null when every
 * known balance is short — the person is told, not sent to a payment that cannot settle.
 */
export function pickPayChain(options: PayOption[], balances: (bigint | undefined)[], prefer: (number | undefined)[]): number | null {
  if (!options.length) return null;
  const order = [...options.keys()].sort((a, b) => rank(options[a].chainId) - rank(options[b].chainId));
  function rank(id: number) {
    const i = prefer.indexOf(id);
    return i === -1 ? prefer.length : i;
  }
  const enough = order.find((i) => balances[i] !== undefined && balances[i]! >= options[i].amount);
  if (enough !== undefined) return options[enough].chainId;
  return balances.every((b) => b === undefined) ? options[order[0]].chainId : null;
}

/** What the 402 asks for, for the button: amount in USDC and the networks it can be paid on. */
export function dueSummary(due: PaymentDue): { usdc: number; chainIds: number[] } | null {
  const accepts = (due.required as { accepts?: { network?: string; amount?: string }[] }).accepts ?? [];
  if (!accepts.length) return null;
  const chainIds = accepts.map((a) => Number(String(a.network).split(":")[1])).filter((n) => Number.isFinite(n));
  return { usdc: Number(accepts[0].amount ?? 0) / 1e6, chainIds };
}
